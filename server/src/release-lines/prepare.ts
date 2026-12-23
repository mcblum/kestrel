// A version written and checked in a scratch copy before anything else happens (release-lines-plan.md, B.13): a cut, a
// backport's patch bump and the settings' version check all go through here. The version is read at the exact commit,
// set, and read back; one that comes back different, or a change outside the files the setup lists, is refused with what
// was found. What it leaves in the project's repository is a Git tree of the commit with those files changed, on no
// branch, which a cut then commits.
import { readFile, writeFile } from 'node:fs/promises';
import { posix } from 'node:path';
import { Refused } from '@kestrel/agent-contract/core';
import type { ReleaseLineConfig } from '@kestrel/agent-contract/projects';
import type { CommandSource, FileSource } from '@kestrel/release-lines';
import type { VersionCommands } from './commands.ts';
import { fileAt, type RepoGit } from './git.ts';
import { filesAt, lockFilesOf, lockTexts, type LockFile, type RepoFiles } from './lock-files/index.ts';
import { notesStub } from './notes-stub.ts';
import { regularFileIn } from './safe-path.ts';
import type { ScratchTree, ScratchTrees } from './scratch.ts';
import { versionRefused } from './version-refusal.ts';
import { notUtf8, readFileVersion, textOfBytes, writeFileVersion } from './version-files/index.ts';

export interface PreparedVersion {
  current: string;
  version: string;
  /** Every file the commit changes, repository paths: what the write changed, and the notes a cut starts. */
  files: string[];
  /** The Git tree of the commit with those files changed. */
  tree: string;
}

export type WrittenSource = FileSource | CommandSource;

/** What a refusal names: the branch `sha` is on, and what was not done ("No request opened."). */
export interface PrepareWords {
  branch: string;
  outcome: string;
}

export interface PrepareDeps {
  scratch: ScratchTrees;
  commands: VersionCommands;
}

export const readBack = (got: string, wanted: string, source: WrittenSource, outcome: string): string => `Read back ${got} instead of ${wanted}. ${outcome} ${source.from === 'commands' ? 'Check the set command in project settings.' : 'Check the version file in project settings.'}`;
export const unlisted = (files: readonly string[], outcome: string): string => `The set command changed ${files.slice(0, 5).join(', ')}${files.length > 5 ? ` and ${files.length - 5} more` : ''}, which ${files.length === 1 ? 'is' : 'are'} not in the project's version files. ${outcome} Add ${files.length === 1 ? 'it' : 'them'} in project settings, or change the set command.`;

/** The version file's text in a checkout, through no link, as text that can be written back byte for byte. */
export async function versionFileIn(worktree: string, source: FileSource, branch: string): Promise<{ at: string; text: string }> {
  const at = await regularFileIn(worktree, source.path, branch);
  const text = textOfBytes(await readFile(at));
  if (text === null) throw new Refused(notUtf8(source.path));
  return { at, text };
}

async function readIn(deps: PrepareDeps, tree: ScratchTree, source: WrittenSource, branch: string): Promise<string> {
  if (source.from === 'commands') return deps.commands.read(source, tree.path);
  const read = readFileVersion((await versionFileIn(tree.path, source, branch)).text, source);
  if (!read.ok) throw new Refused(read.reason);
  return read.value;
}

/** The files of a scratch copy as they are on disk, of those Git tracks. */
const filesIn = (copy: ScratchTree, branch: string): RepoFiles => {
  const listed = async (specs: readonly string[]) => (await copy.host(['ls-files', '-z', '--', ...specs])).split('\0').filter(Boolean);
  return {
    tracked: async (paths) => new Set(await listed(paths.map((p) => `:(top,literal)${p}`))),
    named: (name) => listed([`:(top,glob)**/${name}`]),
    text: async (path) => textOfBytes(await readFile(await regularFileIn(copy.path, path, branch))),
  };
};

/** What was set, and how to see that a Git tree holds it. */
interface WasSet {
  /** The files that may change. */
  readonly listed: readonly string[];
  readonly locks: readonly LockFile[];
}

/** Sets the version, in a file's own lock files too. Every text is made before the first is written. */
async function setIn(deps: PrepareDeps, tree: ScratchTree, source: WrittenSource, version: string, branch: string): Promise<WasSet> {
  if (source.from === 'commands') {
    await deps.commands.set(source, tree.path, version);
    return { listed: source.files, locks: [] };
  }
  const { at, text } = await versionFileIn(tree.path, source, branch);
  // The version was just read from this text, so what stops the write is the one to write.
  const written = writeFileVersion(text, source, version);
  if (!written.ok) throw versionRefused(written.reason);
  const files = filesIn(tree, branch);
  const locks = await lockFilesOf(files, source, text, written.value);
  const texts = await lockTexts(files, locks, version);
  await writeFile(at, written.value);
  for (const lock of texts) await writeFile(await regularFileIn(tree.path, lock.path, branch), lock.text);
  return { listed: [source.path, ...locks.map((l) => l.path)], locks };
}

/** The subject of the commit that sets a version: the one a cut makes, and the one its read command is checked on. */
export const releaseSubject = (version: string): string => `chore(release): ${version}`;

/** The version a commit of `tree` would say, `version` being the one set. A file is read as Git keeps it, as a line's version always is. */
async function readTree(deps: PrepareDeps, copy: ScratchTree, source: WrittenSource, tree: string, version: string, branch: string): Promise<string> {
  if (source.from === 'commands') return readIn(deps, await copy.withCommit(tree, releaseSubject(version)), source, branch);
  const read = readFileVersion((await fileAt(copy.host, tree, posix.normalize(source.path))) ?? '', source);
  if (!read.ok) throw new Refused(read.reason);
  return read.value;
}

async function refuseOtherLocks(copy: ScratchTree, tree: string, locks: readonly LockFile[], version: string, outcome: string): Promise<void> {
  const stale = (await lockTexts(filesAt(copy.host, tree), locks, version)).find((l) => l.was !== l.text);
  if (stale) throw new Refused(`${stale.path} does not say ${version} once Git keeps it, by a clean filter for example. ${outcome}`);
}

/** A set command that commits did Kestrel's part, and says it works in a way Kestrel does not take over: refused. */
async function refuseCommits(git: RepoGit, sha: string): Promise<void> {
  if ((await git(['rev-parse', 'HEAD'])).trim() === sha) return;
  throw new Refused('The set command made a commit. Kestrel commits the change itself: have the command only change files (npm version takes --no-git-tag-version).');
}

/** Every path of a scratch copy that looks different from its commit: changed, deleted or new, ignored files apart. */
async function changedFiles(host: RepoGit): Promise<string[]> {
  await host(['update-index', '-q', '--refresh'], { allowFail: true });
  const [changed, added] = await Promise.all([host(['diff-files', '--name-only', '--ignore-submodules=none', '-z']), host(['ls-files', '--others', '--exclude-standard', '-z'])]);
  return [...new Set(`${changed}${added}`.split('\0').filter(Boolean))].sort();
}

/** Every path whose content or mode differs between two commits or trees. */
export const filesBetween = async (git: RepoGit, from: string, to: string): Promise<string[]> =>
  (await git(['diff-tree', '-r', '--no-renames', '--name-only', '-z', from, to])).split('\0').filter(Boolean);

/** The version the project says at `sha`, read in a scratch copy. */
export const readVersionAt = (deps: PrepareDeps, repo: string, sha: string, source: CommandSource): Promise<string> => deps.scratch.at(repo, sha, (tree) => deps.commands.read(source, tree.path));

/**
 * Reads the version at `sha`, asks `choose` for the one to write (it refuses by throwing; null writes nothing), writes
 * it, starts the notes file a cut of it starts, and reads it back, all in scratch copies. The reading back is of what a commit would hold, committed and checked out afresh: Git
 * can store other text than the command wrote (a clean filter, line endings) and leaves ignored files out. `says`
 * is what a refusal names.
 */
export function prepareVersion(deps: PrepareDeps, repo: string, sha: string, source: WrittenSource, notes: ReleaseLineConfig['notes'], choose: (current: string) => string | null, { branch, outcome }: PrepareWords): Promise<PreparedVersion | { current: string; version: null }> {
  return deps.scratch.at(repo, sha, async (copy) => {
    const current = await readIn(deps, copy, source, branch);
    const version = choose(current);
    if (version === null) return { current, version };
    const { listed, locks } = await setIn(deps, copy, source, version, branch).catch((error: unknown) => Promise.reject(error instanceof Refused ? new Refused(`${error.message} ${outcome}`, error.field) : error));
    await refuseCommits(copy.git, sha);
    const touched = await changedFiles(copy.host);
    const known = listed.map((f) => posix.normalize(f));
    const extra = touched.filter((f) => !known.includes(f));
    if (extra.length) throw new Refused(unlisted(extra, outcome));
    // The notes a cut starts are part of its commit, and a read command may look at them: checked with the rest.
    const stub = touched.length ? await notesStub(copy.path, notes, version) : null;
    const written = [...touched, ...(stub ? [await stub.write()] : [])];
    if (written.length) await copy.host(['add', '--all', '--', ...written.map((f) => `:(top,literal)${f}`)]);
    const tree = (await copy.host(['write-tree'])).trim();
    const files = await filesBetween(copy.host, sha, tree);
    const got = files.length ? await readTree(deps, copy, source, tree, version, branch) : await readIn(deps, copy, source, branch);
    if (got !== version) throw new Refused(readBack(got, version, source, outcome));
    if (!files.length) throw new Refused(`Setting ${version} changed no file Git keeps, so there is nothing to release. Check that the version files are not ignored by Git.`);
    await refuseOtherLocks(copy, tree, locks, version, outcome);
    return { current, version, files, tree };
  });
}
