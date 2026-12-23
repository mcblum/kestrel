// The project's own version in its lock file (release-lines-plan.md, B.13): when a release sets the version in
// package.json, Cargo.toml or pyproject.toml, the package manager's lock file records the same version once more, and a
// locked install fails or rewrites it when the two differ. No package manager is run and no dependency is touched. pnpm,
// Yarn, Poetry, Go and Dart do not record a project's own version, so their lock files are never looked for.
import { posix } from 'node:path';
import type { FileSource } from '@kestrel/release-lines';
import { fileAt, type RepoGit } from '../git.ts';
import { readFileVersion, writeFileVersion } from '../version-files/index.ts';
import { cargoLock, cargoLockText } from './cargo.ts';
import { npmLocks, npmLockText } from './npm.ts';
import { unreadable, type RepoFiles } from './shared.ts';
import { uvLock, uvLockText } from './uv.ts';

export type { RepoFiles } from './shared.ts';

/** The places in a manifest that its lock file repeats, by the manifest's name. */
const REPEATED: Readonly<Record<string, readonly Omit<FileSource, 'from' | 'path'>[]>> = {
  'package.json': [{ field: 'version' }],
  'Cargo.toml': [{ field: 'package.version', format: 'toml' }, { field: 'workspace.package.version', format: 'toml' }],
  'pyproject.toml': [{ field: 'project.version', format: 'toml' }],
};

/** What a write from `before` to `after` changed that a lock file repeats: the manifest's own field, or null for none. */
function repeatedField(path: string, before: string, after: string): string | null {
  const says = (text: string, place: Omit<FileSource, 'from' | 'path'>): string | null => {
    const read = readFileVersion(text, { from: 'file', path, ...place });
    return read.ok ? read.value : null;
  };
  return REPEATED[posix.basename(path)]?.find((place) => says(before, place) !== says(after, place))?.field ?? null;
}

export interface LockFile {
  readonly path: string;
  /** The lock file's `text` with the project's own version set to `version`. Refuses when it has no one entry for it. */
  write(text: string, version: string): Promise<string>;
}

/** The tracked lock files that repeat the version a write of `source` from `before` to `after` changed. */
export async function lockFilesOf(files: RepoFiles, source: FileSource, before: string, after: string): Promise<LockFile[]> {
  const path = posix.normalize(source.path);
  const field = repeatedField(path, before, after);
  if (field === null) return [];
  if (posix.basename(path) === 'package.json') {
    const { locks, member } = await npmLocks(files, path);
    return locks.map((lock) => ({ path: lock, write: async (text, version) => npmLockText(lock, text, member, version) }));
  }
  if (posix.basename(path) === 'pyproject.toml') {
    const { lock, member } = await uvLock(files, path);
    return lock === null ? [] : [{ path: lock, write: async (text, version) => uvLockText(lock, text, member, version) }];
  }
  const { lock, names } = await cargoLock(files, path, field.startsWith('workspace.'));
  return lock === null ? [] : [{ path: lock, write: async (text, version) => cargoLockText(lock, text, await names(), version) }];
}

/** Every lock file's text as it must be for `version`, by path. */
export async function lockTexts(files: RepoFiles, locks: readonly LockFile[], version: string): Promise<{ path: string; was: string; text: string }[]> {
  return Promise.all(locks.map(async (lock) => {
    const was = await files.text(lock.path);
    if (was === null) throw unreadable(lock.path);
    return { path: lock.path, was, text: await lock.write(was, version) };
  }));
}

const paths = (out: string): string[] => out.split('\0').filter(Boolean);

/** The files of the commit or tree `at`, as Git keeps them. */
export const filesAt = (git: RepoGit, at: string): RepoFiles => ({
  tracked: async (wanted) => new Set(paths(await git(['ls-tree', '--full-tree', '--name-only', '-z', at, '--', ...wanted]))),
  named: async (name) => paths(await git(['ls-tree', '--full-tree', '-r', '--name-only', '-z', at])).filter((p) => posix.basename(p) === name),
  text: (path) => fileAt(git, at, path),
});

const KNOWN_MAX = 500;
const known = new Map<string, readonly string[]>();

/**
 * The files a release of the line at commit `sha` changes, before its notes: the version file and its lock files. Only
 * looked up, never checked: a lock file a release cannot write is refused when it is cut. Kept by commit.
 */
export async function releaseFilesAt(git: RepoGit, sha: string, source: FileSource): Promise<readonly string[]> {
  const key = JSON.stringify([sha, source]);
  const kept = known.get(key);
  if (kept) return kept;
  if (!REPEATED[posix.basename(source.path)]) return [source.path];
  const text = await fileAt(git, sha, source.path);
  const now = text === null ? null : readFileVersion(text, source);
  const probe = text !== null && now?.ok ? writeFileVersion(text, source, now.value === '0.0.1' ? '0.0.2' : '0.0.1') : null;
  const locks = text !== null && probe?.ok ? await lockFilesOf(filesAt(git, sha), source, text, probe.value) : [];
  const files = [source.path, ...locks.map((l) => l.path)];
  if (known.size >= KNOWN_MAX) known.delete(known.keys().next().value!);
  known.set(key, files);
  return files;
}
