// Clean-up never counts a saved artifact against a worktree (docs/designs/kestrel-artifacts.md, section 9): once a file
// is kept as an artifact, the copy left in the worktree loses nothing when the worktree goes. A file git does not track
// whose bytes are a kept version of an artifact here (same size, same SHA-256) is such a copy; everything else that is
// not committed (a changed tracked file, a deleted one, a file that matches nothing) still counts. Read only: the caller
// decides, and a safe removal deletes only the copies it was told of, inside the worktree.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { link, lstat, mkdtemp, rename, rm, rmdir, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { git } from '../repository/git-run.ts';
import { splitPaths } from '../git.ts';
import { Refused } from '@kestrel/agent-contract/core';
import { ARTIFACT_VERSION_MAX_BYTES, isRemoved, keptVersions, type ArtifactRecord } from '@kestrel/agent-contract/artifacts';

/** The kept versions of the artifacts not removed, by size then SHA-256: what a copy is checked against. */
export type SavedCopies = ReadonlyMap<number, ReadonlySet<string>>;

/** Every kept version of every artifact not removed. A removed one is purged after 30 days, so its copy is not safe. */
export function savedCopiesOf(records: readonly ArtifactRecord[]): SavedCopies {
  const out = new Map<number, Set<string>>();
  for (const record of records) {
    if (isRemoved(record)) continue;
    for (const v of keptVersions(record)) {
      const set = out.get(v.size) ?? new Set<string>();
      set.add(v.sha256);
      out.set(v.size, set);
    }
  }
  return out;
}

function sha256Of(path: string): Promise<string> {
  return new Promise((done, fail) => {
    const hash = createHash('sha256');
    createReadStream(path).on('data', (chunk) => hash.update(chunk)).on('end', () => done(hash.digest('hex'))).on('error', fail);
  });
}

/** Whether `path` (inside `root`) is an ordinary file whose bytes are a kept version. Never follows a link. */
async function isCopy(root: string, path: string, saved: SavedCopies): Promise<boolean> {
  const full = resolve(root, path);
  const inside = relative(root, full);
  if (!inside || inside.startsWith('..') || isAbsolute(inside)) return false;
  try {
    const info = await lstat(full);
    if (!info.isFile() || info.size > ARTIFACT_VERSION_MAX_BYTES) return false;
    const hashes = saved.get(info.size);
    return !!hashes && hashes.has(await sha256Of(full));
  } catch {
    return false;
  }
}

/** What is not committed in a worktree, apart from copies of saved artifacts: how many other files, and the copies. */
export interface Uncommitted {
  others: number;
  copies: string[];
}

/** The status lines as `XY path` (porcelain v1, renames off, every untracked file listed): pure. */
export async function uncommittedApart(entries: readonly string[], root: string, saved: SavedCopies): Promise<Uncommitted> {
  let others = 0;
  const copies: string[] = [];
  for (const entry of entries) {
    const status = entry.slice(0, 2);
    const path = entry.slice(3);
    if (!path) continue;
    if (status === '??' && saved.size && (await isCopy(root, path, saved))) copies.push(path);
    else others += 1;
  }
  return { others, copies };
}

/** Asks git what is not committed in `worktree` and sets the artifact copies apart. Throws when git cannot say. */
export async function uncommittedInWorktree(worktree: string, saved: SavedCopies): Promise<Uncommitted> {
  const status = await git(worktree, ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all']);
  return uncommittedApart(splitPaths(status), worktree, saved);
}

/** One folder on the way to a copy, as it was looked at: its path and its identity on disk. */
interface Folder {
  path: string;
  dev: number;
  ino: number;
}

/** The folders from `root` down to `path`'s own, each a real folder (no link on the way), with their identities; null otherwise. */
async function foldersTo(root: string, path: string): Promise<Folder[] | null> {
  const chain: Folder[] = [];
  let at = root;
  for (const part of ['', ...path.split(sep).slice(0, -1)]) {
    at = part ? join(at, part) : at;
    const info = await lstat(at).catch(() => null);
    if (!info || info.isSymbolicLink() || !info.isDirectory()) return null;
    chain.push({ path: at, dev: info.dev, ino: info.ino });
  }
  return chain;
}

/** Whether every folder on the way is still the one looked at: the same folder on disk, still no link. */
async function sameFolders(chain: readonly Folder[]): Promise<boolean> {
  for (const folder of chain) {
    const info = await lstat(folder.path).catch(() => null);
    if (!info || info.isSymbolicLink() || !info.isDirectory() || info.dev !== folder.dev || info.ino !== folder.ino) return false;
  }
  return true;
}

/** Whether the file at `full` (never followed) is an ordinary file whose bytes are still a kept version. */
async function stillACopy(full: string, saved: SavedCopies): Promise<boolean> {
  const info = await lstat(full).catch(() => null);
  if (!info || !info.isFile() || info.size > ARTIFACT_VERSION_MAX_BYTES) return false;
  const hashes = saved.get(info.size);
  return !!hashes && hashes.has(await sha256Of(full).catch(() => ''));
}

/** Points in `dropCopies` where a test makes the world change under it. */
export interface DropCopiesHooks {
  /** After the folders and the file were looked at, before the file is moved. */
  beforeMove?(inside: string): Promise<void> | void;
  /** After the file was moved aside, before it is looked at again (and, failing that, put back). */
  afterMove?(inside: string): Promise<void> | void;
  /** After a changed file was linked back at its name, before the folders on the way are looked at again. */
  afterLink?(inside: string): Promise<void> | void;
}

/**
 * Deletes the copies a safe removal was told of, so git's unforced remove finds the worktree clean, and loses nothing
 * if one changed since it was looked at. Node has no folder-anchored rename, so each move is held to identities instead:
 * the folders on the way are looked at (no link, each one's device and inode kept) and the file too, then it is renamed
 * into a folder beside the worktree (the same disk). It is deleted only when what arrived there is that very file (the
 * same device and inode), its bytes are still a kept version, and every folder on the way is still the one looked at.
 * Anything else is put back with a link, which never replaces a file that appeared there meanwhile, and only while those
 * folders are still the ones looked at; when it cannot be put back safely it stays beside the worktree and the refusal
 * says where. Nothing that was put back is ever unlinked by path again: when a folder changed during the link, the copy
 * aside is kept too and the refusal says so. Either way the removal is refused, naming it, so the worktree is kept. `saved` is what the artifacts are now.
 */
export async function dropCopies(worktree: string, copies: readonly string[], saved: SavedCopies, hooks: DropCopiesHooks = {}): Promise<void> {
  const inWorktree = copies.flatMap((path) => {
    const inside = relative(worktree, resolve(worktree, path));
    return !inside || inside.startsWith('..') || isAbsolute(inside) ? [] : [inside];
  });
  if (!inWorktree.length) return;
  const aside = await mkdtemp(join(dirname(worktree), `.${basename(worktree)}-copies-`));
  const changed: string[] = [];
  const stranded: string[] = [];
  try {
    for (const [n, inside] of inWorktree.entries()) {
      const from = join(worktree, inside);
      const chain = await foldersTo(worktree, inside);
      const looked = chain ? await lstat(from).catch(() => null) : null;
      if (!chain || !looked) {
        // Gone already loses nothing; a folder that became a link keeps the worktree.
        if (!chain || (await lstat(from).catch(() => null))) changed.push(inside);
        continue;
      }
      if (!looked.isFile()) {
        changed.push(inside);
        continue;
      }
      await hooks.beforeMove?.(inside);
      const to = join(aside, String(n));
      try {
        await rename(from, to);
      } catch {
        if (await lstat(from).catch(() => null)) changed.push(inside);
        continue;
      }
      await hooks.afterMove?.(inside);
      const moved = await lstat(to).catch(() => null);
      const same = !!moved && moved.dev === looked.dev && moved.ino === looked.ino;
      if (same && (await sameFolders(chain)) && (await stillACopy(to, saved))) {
        await rm(to, { force: true });
        continue;
      }
      changed.push(inside);
      const back = await putBack(to, from, chain, () => hooks.afterLink?.(inside));
      if (back === 'aside') stranded.push(`${inside} is at ${to}`);
      else if (back === 'uncertain') stranded.push(`${inside} is at ${to}, and was also linked back at a folder that changed meanwhile, so that name was left as it is`);
    }
  } finally {
    await rmdir(aside).catch(() => undefined);
  }
  if (!changed.length) return;
  const what = changed.length === 1 ? `${changed[0]} changed` : `${changed.length} files changed`;
  const where = stranded.length ? ` It could not be put back safely, so nothing was overwritten: ${stranded.join('; ')}.` : '';
  throw new Refused(`Kept the worktree: ${what} after ${changed.length === 1 ? 'it was' : 'they were'} found to be a copy of a saved artifact.${where}`);
}

/**
 * Puts a moved file back where it was, never replacing what is there now (a link fails when the name is taken) and only
 * while every folder on the way is still the one looked at. 'back' when it is in place under its own name; 'aside' when
 * it stays where it is; 'uncertain' when a folder on the way changed while it was linked back: then nothing is unlinked
 * by path (whatever is at that name now may not be the file linked), and the copy aside is kept as well.
 */
async function putBack(at: string, home: string, chain: readonly Folder[], afterLink: () => Promise<void> | void): Promise<'back' | 'aside' | 'uncertain'> {
  if (!(await sameFolders(chain))) return 'aside';
  if (!(await lstat(at).catch(() => null))) return 'aside';
  try {
    await link(at, home);
  } catch {
    return 'aside';
  }
  await afterLink();
  if (!(await sameFolders(chain))) return 'uncertain';
  // Back in place under its own name: the copy aside is the same file, so dropping that name loses nothing.
  await unlink(at).catch(() => undefined);
  return 'back';
}
