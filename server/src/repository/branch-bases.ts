// Where a branch of Kestrel's started: its base commit, and the branch that base lies on. Kept in a file of its own per
// branch in the repository's git folder (`<git folder>/kestrel/bases/`), which every worktree shares, moves with the
// repository and git leaves alone. Not in the shared config, where it used to be: whoever holds the config's lock stops
// every writer, and an agent's command sandbox holds it for as long as a command runs (git-config.ts). Starting a session
// must not wait for another session's command.
//
// It is still copied to the config (`branch.<name>.kestrelbase`, `.kestrelbaseref`) when that is free at that moment: an
// older Kestrel reads it there, and git takes it along when an agent renames the branch. Reading takes the file, else
// the config, so every base recorded before counts.
//
// Each worktree also keeps the record of the branch it was made with, in its own git folder: an agent that renames the
// branch leaves the file above under the old name, and this says where it started.
//
// A name is not a branch: git renames and deletes without telling these files, and the name can be another branch's next. So
// a record also says which branch it is of, by the entry git's log of the branch begins with (`bornOf`). The log goes
// along with a rename and is gone with a delete.
//
// An agent's command can write in these folders, so nothing in them is trusted: only small regular files are read, never
// through a link, a few at a time, and what they hold is checked before git is given it.
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, opendir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Refused } from '@kestrel/agent-contract/core';
import { writeConfig } from './git-config.ts';
import { git, runGit } from './git-run.ts';

export interface BranchBase {
  base: string;
  /** The branch the base lies on; null when none is known. */
  baseRef: string | null;
}

export interface RecordedBase extends BranchBase {
  branch: string;
  /** Which branch of that name (`bornOf`); absent when git's log did not say. */
  born?: string;
}

const SHA = /^[0-9a-f]{7,64}$/i;
/** What may be given to git as a branch. */
// eslint-disable-next-line no-control-regex
const REF = /^(?!-)[^\s\u0000-\u001f\u007f~^:?*[\\]+$/;

const BORN = /^[0-9a-f]{40}$/;

/** Larger than any record: a path or a branch's name is at most a few thousand bytes. */
const MAX_FILE_BYTES = 64 * 1024;
const READ_AT_ONCE = 16;
/** More records than a repository has: somebody else put them there. */
const MAX_RECORDS = 10_000;

/**
 * The text of a small regular file; null for anything else, without reading it. A link could lead to a file that never
 * ends, and opening a pipe waits for a writer that never comes. `startOnly`: of a larger file, what it begins with.
 */
async function smallFile(path: string, { startOnly = false } = {}): Promise<string | null> {
  try {
    const seen = await lstat(path);
    if (!seen.isFile() || (!startOnly && seen.size > MAX_FILE_BYTES)) return null;
    // Asked again of what was opened: something else may have been put there since. Windows has neither flag.
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      if (!(await file.stat()).isFile()) return null;
      const bytes = Buffer.alloc(MAX_FILE_BYTES + 1);
      let length = 0;
      while (length < bytes.length) {
        const { bytesRead } = await file.read(bytes, length, bytes.length - length, length);
        if (bytesRead === 0) return bytes.toString('utf8', 0, length);
        length += bytesRead;
      }
      return startOnly ? bytes.toString('utf8', 0, length) : null;
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}

/** The git folders of the worktree at `cwd`, its own and the one all worktrees share, from the files git keeps; null when they do not say. */
async function gitFolders(cwd: string): Promise<{ own: string; common: string } | null> {
  const dot = join(cwd, '.git');
  if ((await stat(dot).catch(() => null))?.isDirectory()) return { own: dot, common: dot };
  const named = /^gitdir: (.+?)\r?\n?$/.exec((await smallFile(dot)) ?? '')?.[1];
  if (!named) return null;
  const own = resolve(cwd, named);
  const common = await smallFile(join(own, 'commondir'));
  return { own, common: common === null ? own : resolve(own, common.trim()) };
}

/** The git folder all worktrees of `cwd`'s repository share, without starting git where it can be. */
async function commonGitFolder(cwd: string): Promise<string | null> {
  const found = await gitFolders(cwd);
  if (found) return found.common;
  return (await git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'], { allowFail: true })).trim() || null;
}

/**
 * Whether what is at `path` is a linked worktree of `repo`'s repository, and the one git has registered there: a checkout of
 * its own, one of another repository, or a copy of a worktree's folder may have taken the place.
 */
export async function isWorktreeOf(repo: string, path: string): Promise<boolean> {
  const [at, common] = [await gitFolders(path), await commonGitFolder(repo)];
  const registered = at && at.own !== at.common ? (await smallFile(join(at.own, 'gitdir')))?.trim() : null;
  if (!at || !common || !registered) return false;
  const same = async (a: string, b: string) => {
    const [x, y] = await Promise.all([a, b].map((p) => realpath(p).catch(() => null)));
    return x !== null && x === y;
  };
  return (await same(at.common, common)) && (await same(resolve(at.own, registered), join(path, '.git')));
}

const folderIn = (common: string): string => join(common, 'kestrel', 'bases');
/** Named by a digest: a branch's name can be longer than a file's may be, and differ from another only in case. */
const fileOf = (folder: string, branch: string): string => join(folder, `${createHash('sha256').update(branch).digest('hex').slice(0, 40)}.json`);

function read(text: string | null): RecordedBase | null {
  if (text === null) return null;
  try {
    const { branch, base, baseRef, born } = JSON.parse(text) as Record<string, unknown>;
    if (typeof branch !== 'string' || typeof base !== 'string' || !SHA.test(base)) return null;
    return { branch, base, baseRef: typeof baseRef === 'string' && REF.test(baseRef) ? baseRef : null, ...(typeof born === 'string' && BORN.test(born) ? { born } : {}) };
  } catch {
    return null;
  }
}

/** The folder the records are in, made when it is not there. Refused when a link stands in its place: it would lead a write elsewhere. */
async function madeFolder(common: string): Promise<string> {
  for (const folder of [join(common, 'kestrel'), folderIn(common)]) {
    await mkdir(folder).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error; });
    if (!(await lstat(folder)).isDirectory()) throw new Refused(`${folder} is not a folder, so Kestrel cannot record where this branch starts. Move it away, then try again.`);
  }
  return folderIn(common);
}

/** Writes a record whole or not at all. A link in the file's place is replaced, not followed. */
async function put(folder: string, file: string, record: RecordedBase): Promise<void> {
  const scratch = join(folder, `${randomUUID()}.tmp`);
  try {
    await writeFile(scratch, `${JSON.stringify(record)}\n`, { flag: 'wx' });
    await rename(scratch, file);
  } finally {
    await rm(scratch, { force: true });
  }
}

async function store(cwd: string, record: RecordedBase): Promise<void> {
  const common = await commonGitFolder(cwd);
  if (!common) throw new Refused(`${cwd} is not in a git repository.`);
  const folder = await madeFolder(common);
  await put(folder, fileOf(folder, record.branch), record);
}

/** The folder a shared record is read or removed from; null when there is none, or a link stands in its place. */
async function readFolder(cwd: string): Promise<string | null> {
  const common = await commonGitFolder(cwd);
  if (!common) return null;
  for (const folder of [join(common, 'kestrel'), folderIn(common)]) if (!(await lstat(folder).catch(() => null))?.isDirectory()) return null;
  return folderIn(common);
}

/**
 * Which branch `branch` is now, whatever it was called before: a digest of the entry git logged when it was made (when,
 * at which commit). Null when that is not known: no log is kept, or its oldest entries have expired, so it no longer begins there.
 */
async function bornOf(cwd: string, branch: string): Promise<string | null> {
  const common = REF.test(branch) && !branch.split('/').includes('..') ? await commonGitFolder(cwd) : null;
  const first = common && /^0+ [^\n]+(?=\n)/.exec((await smallFile(join(common, 'logs', 'refs', 'heads', branch), { startOnly: true })) ?? '')?.[0];
  return first ? createHash('sha256').update(first).digest('hex').slice(0, 40) : null;
}

/** The shared record under a branch's name, unless it is known to be of another branch that had the name. */
async function sharedRecord(cwd: string, branch: string, born: string | null): Promise<RecordedBase | null> {
  const folder = await readFolder(cwd);
  const record = folder && read(await smallFile(fileOf(folder, branch)));
  return record && record.branch === branch && !(born && record.born && record.born !== born) ? record : null;
}

/**
 * The record in Kestrel's own files alone. The one of the worktree at `cwd` when that was made with this very branch, which
 * was renamed since; else the shared one. Where git's log does not settle which of the two is the branch's (none was kept, its
 * oldest entries expired, or two branches begin alike), the one that starts earlier: the session may then show somebody
 * else's changes among its own, but never hides its own.
 */
export async function ownRecord(cwd: string, branch: string): Promise<RecordedBase | null> {
  const born = await bornOf(cwd, branch);
  const at = await worktreeFile(cwd);
  const [first, shared] = [at && read(await smallFile(at.file)), await sharedRecord(cwd, branch, born)];
  if (!first) return shared;
  if (shared && shared.base === first.base) return shared;
  // A branch that is still there under its first name was not renamed: this one is another that begins alike.
  const renamed = born !== null && first.born === born && (first.branch === branch || (await bornOf(cwd, first.branch)) !== born);
  const shareds = born !== null && shared?.born === born;
  if (renamed !== shareds || !shared) return renamed ? { ...first, branch } : shared;
  if ((await headBranch(cwd)) !== branch) return shared;
  const [ofFirst, ofShared] = [await commitsSince(cwd, first.base), await commitsSince(cwd, shared.base)];
  return ofFirst !== null && (ofShared === null || ofFirst > ofShared) ? { ...first, branch } : shared;
}

/** Records where `branch` starts. Needs nobody's lock. */
export async function recordBase(cwd: string, branch: string, { base, baseRef }: BranchBase): Promise<void> {
  const born = await bornOf(cwd, branch);
  await store(cwd, { branch, base, baseRef, ...(born ? { born } : {}) });
  // The copy: tried once, never waited for, and nothing depends on it.
  try {
    await writeConfig(cwd, `branch.${branch}.kestrelbase`, base, { waitMs: 0 });
    if (baseRef) await writeConfig(cwd, `branch.${branch}.kestrelbaseref`, baseRef, { waitMs: 0 });
  } catch {
    // The file has it.
  }
}

/** Where `branch` starts, as recorded; null when it is not. */
export async function recordedBase(cwd: string, branch: string): Promise<BranchBase | null> {
  const own = await ownRecord(cwd, branch).catch(() => null);
  if (own) return own;
  const ask = async (key: string) => (await git(cwd, ['config', '--get', `branch.${branch}.${key}`], { allowFail: true })).trim();
  const [base, baseRef] = await Promise.all([ask('kestrelbase'), ask('kestrelbaseref')]);
  return SHA.test(base) ? { base, baseRef: REF.test(baseRef) ? baseRef : null } : null;
}

/** Where a linked worktree keeps the record of the branch it was made with: git removes it with the worktree. Null for the main checkout. */
async function worktreeFile(worktree: string): Promise<{ folder: string; file: string } | null> {
  const found = await gitFolders(worktree);
  return found && found.own !== found.common ? { folder: found.own, file: join(found.own, 'kestrel-base.json') } : null;
}

const isIn = (cwd: string, commit: string, history: string): Promise<boolean> => runGit(cwd, ['merge-base', '--is-ancestor', commit, history]).then(() => true, () => false);
/** How many commits HEAD has beyond `base`; null when `base` is not in its history. */
const commitsSince = async (cwd: string, base: string): Promise<number | null> => {
  if (!(await isIn(cwd, base, 'HEAD'))) return null;
  const count = Number((await git(cwd, ['rev-list', '--count', `${base}..HEAD`], { allowFail: true })).trim() || NaN);
  return Number.isInteger(count) ? count : null;
};
const headBranch = async (worktree: string): Promise<string> => (await git(worktree, ['symbolic-ref', '--quiet', '--short', 'HEAD'], { allowFail: true })).trim();

/**
 * Keeps the record of the branch a worktree is on as the one it was made with, unless it has one: that is the first, and
 * stays. Where that one is taken for the branch (`ownRecord`), the shared record under the name it has now is put right:
 * the worktree's own goes with the worktree, and a session is given its worktree back.
 */
export async function rememberStart(worktree: string, branch: string): Promise<void> {
  const at = await worktreeFile(worktree);
  if (!at) return;
  const born = await bornOf(worktree, branch);
  const first = read(await smallFile(at.file));
  if (first) {
    const [own, shared] = [await ownRecord(worktree, branch), await sharedRecord(worktree, branch, born)];
    if (own && own.base !== shared?.base) await recordBase(worktree, branch, own);
    return;
  }
  if ((await headBranch(worktree)) !== branch) return;
  const record = await recordedBase(worktree, branch);
  if (record) await put(at.folder, at.file, { branch, base: record.base, baseRef: record.baseRef, ...(born ? { born } : {}) });
}

/**
 * The base of a branch with no record that a worktree is on, when it was cut from the worktree's first branch, or may be that
 * one under another name (git's log did not say): the first branch is gone, or all of it is in this one, and so is the commit it started at. Null when
 * that is not so: the worktree was moved to a branch from elsewhere.
 */
export async function worktreeBase(worktree: string, branch: string): Promise<BranchBase | null> {
  const at = await worktreeFile(worktree);
  const first = at && read(await smallFile(at.file));
  if (!first || (await headBranch(worktree)) !== branch) return null;
  if (!(await isIn(worktree, first.base, 'HEAD'))) return null;
  const tip = first.branch === branch ? '' : (await git(worktree, ['rev-parse', '--verify', '--quiet', `refs/heads/${first.branch}^{commit}`], { allowFail: true })).trim();
  return tip && !(await isIn(worktree, tip, 'HEAD')) ? null : { base: first.base, baseRef: first.baseRef };
}

/**
 * Whether a worktree has `branch` checked out, under that name or one it was given since: then the worktree was made with it,
 * and git's log of the branch it is on begins as that one's did. False when that cannot be shown.
 */
export async function hasCheckedOut(worktree: string, branch: string): Promise<boolean> {
  const head = await headBranch(worktree);
  if (!head || head === branch) return head !== '';
  const at = await worktreeFile(worktree);
  const [first, born] = [at && read(await smallFile(at.file)), await bornOf(worktree, head)];
  // Still there under its own name, it was not renamed.
  return first?.branch === branch && born !== null && first.born === born && (await bornOf(worktree, branch)) !== born;
}

/** The records in the shared folder. A file whose name is not its branch's is not one of them. */
async function ownRecords(cwd: string): Promise<RecordedBase[]> {
  const folder = await readFolder(cwd);
  const entries = folder && (await opendir(folder).catch(() => null));
  if (!folder || !entries) return [];
  const names: string[] = [];
  for await (const { name } of entries) {
    if (!/^[0-9a-f]{40}\.json$/.test(name)) continue;
    if (names.length === MAX_RECORDS) {
      console.error(`[kestrel] ${folder} holds more than ${MAX_RECORDS} records: the rest are not read`);
      break;
    }
    names.push(name);
  }
  const records: RecordedBase[] = [];
  for (let i = 0; i < names.length; i += READ_AT_ONCE) {
    const some = await Promise.all(names.slice(i, i + READ_AT_ONCE).map(async (name) => {
      const record = read(await smallFile(join(folder, name)));
      return record && fileOf(folder, record.branch) === join(folder, name) ? record : null;
    }));
    records.push(...some.filter((r) => r !== null));
  }
  return records;
}

/** Every base recorded in the repository, whether its branch is still there or not: a branch with none is measured against them. */
export async function recordedBases(cwd: string): Promise<RecordedBase[]> {
  const known = new Map((await ownRecords(cwd)).map((r) => [r.branch, r]));
  const listed = await git(cwd, ['config', '-z', '--get-regexp', '^branch\\..*\\.kestrelbase(ref)?$'], { allowFail: true });
  const config = new Map<string, { base?: string; ref?: string }>();
  for (const entry of listed.split('\0')) {
    const [, branch, ref, value] = /^branch\.([^\n]*)\.kestrelbase(ref)?\n(.*)$/s.exec(entry) ?? [];
    if (branch !== undefined && value !== undefined) config.set(branch, { ...config.get(branch), [ref ? 'ref' : 'base']: value.trim() });
  }
  for (const [branch, { base, ref }] of config) if (!known.has(branch) && base && SHA.test(base)) known.set(branch, { branch, base, baseRef: ref && REF.test(ref) ? ref : null });
  return [...known.values()];
}

/** Which branches are recorded as cut from `branch`. Asked of the config on its own too: one may name it with no base beside it. */
export async function cutFrom(cwd: string, branch: string): Promise<boolean> {
  if ((await recordedBases(cwd)).some((r) => r.baseRef === branch)) return true;
  const refs = await git(cwd, ['config', '--get-regexp', '^branch\\..*\\.kestrelbaseref$'], { allowFail: true });
  return refs.split('\n').some((line) => line.split(/\s+/).pop() === branch);
}

/** The record of a branch that was deleted goes with it. */
export async function forgetBase(cwd: string, branch: string): Promise<void> {
  const folder = await readFolder(cwd);
  if (folder) await rm(fileOf(folder, branch), { force: true });
}

/** The record of a branch that was renamed, under its new name before it leaves the old one. */
export async function moveBase(cwd: string, from: string, to: string): Promise<void> {
  const record = await sharedRecord(cwd, from, await bornOf(cwd, to));
  if (!record) return;
  await store(cwd, { ...record, branch: to });
  await forgetBase(cwd, from);
}
