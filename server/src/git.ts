// Git through the git CLI ("borrow, do not build"): repository checks, per-session worktrees,
// and the changed-file list with unified diffs. Worktrees live under Kestrel's data directory,
// never inside the project.
import { runCommand } from '@kestrel/agent-host/commands';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { ChangedFile, ProjectChanges, ProjectFolder } from '@kestrel/agent-contract/core';
import { branchName, branchSlug, shortId } from '@kestrel/settings';
import { NO_FOLDER_YET } from '@kestrel/agent-contract/projects';
import { isWorktreeOf, recordBase, recordedBase, recordedBases, rememberStart, worktreeBase, type BranchBase } from './repository/branch-bases.ts';
import { addNewBranchWorktree } from './repository/git-branches.ts';
import { git, gitEnv } from './repository/git-run.ts';
import { Refused } from './workspace.ts';

const MAX_DIFF_BYTES = 200_000;

export { git, gitEnv };

/** The repository root when `path` is inside a work tree, else null. */
export async function repoRoot(path: string): Promise<string | null> {
  const out = (await git(path, ['rev-parse', '--show-toplevel'], { allowFail: true })).trim();
  return out ? realpathSync(out) : null;
}

/**
 * For the root of a linked worktree (`git worktree add`), the repository it belongs to: the main
 * checkout's folder, or the bare repository itself. Null when `root` is the main checkout. A
 * worktree shares its repository's git directory, so `--git-common-dir` differs from `--git-dir`.
 */
export async function mainCheckoutOf(root: string): Promise<string | null> {
  const ask = async (flag: string) => (await git(root, ['rev-parse', '--path-format=absolute', flag], { allowFail: true })).trim();
  const [own, common] = await Promise.all([ask('--git-dir'), ask('--git-common-dir')]);
  if (!own || !common) return null;
  const real = (p: string) => (existsSync(p) ? realpathSync(p) : p);
  const commonDir = real(common);
  if (real(own) === commonDir) return null;
  return basename(commonDir) === '.git' ? dirname(commonDir) : commonDir;
}

export interface Worktree {
  path: string;
  branch: string;
  base: string;
}

/**
 * Where a worktree starts when it is not the project's HEAD: a fork starts at the old session's
 * commit, with that session's base and the branch its base lies on, so its changes read the same.
 */
export interface WorktreeStart {
  head: string;
  base: string;
  baseRef: string | null;
  /** What its branch is named under, in place of the user's own prefix: a review's branch is Kestrel's, not a branch of the user's work. */
  prefix?: string;
  copyEdits?: Buffer;
}

/**
 * A new worktree on a new branch cut from the project's current HEAD (or from `start`), named
 * `<prefix>/<title>-<id>` (shared/branch-prefix.ts; '' for no prefix). The caller resolves the
 * prefix from the settings. The base commit is recorded (repository/branch-bases.ts) so the diff can
 * always be taken against it.
 */
export function createWorktree(repoPath: string, worktreesDir: string, sessionId: string, title: string, prefix: string, start?: WorktreeStart): Promise<Worktree> {
  return oneAtATime(repoPath, () => addWorktree(repoPath, worktreesDir, sessionId, title, prefix, start));
}

/** Where a session's worktree stands now, for a fork to start from: its commit, its base, and the branch that base lies on. */
export async function worktreeStart(worktreePath: string, branch: string): Promise<WorktreeStart> {
  const head = await headCommit(worktreePath);
  const base = (await baseOf(worktreePath, branch)) ?? head;
  return { head, base, baseRef: (await recordedBase(worktreePath, branch))?.baseRef ?? null };
}

const repoQueues = new Map<string, Promise<unknown>>();

/**
 * Worktree changes run one at a time per repository: two at once (sessions started together, a
 * delegate's children) fight over `.git/config.lock`. Git run by anyone else is not in this queue (repository/git-config.ts).
 */
export function oneAtATime<T>(repoPath: string, work: () => Promise<T>): Promise<T> {
  const next = (repoQueues.get(repoPath) ?? Promise.resolve()).then(work);
  const tail = next.catch(() => undefined);
  repoQueues.set(repoPath, tail);
  void tail.then(() => repoQueues.get(repoPath) === tail && repoQueues.delete(repoPath));
  return next;
}

async function addWorktree(repoPath: string, worktreesDir: string, sessionId: string, title: string, prefix: string, start?: WorktreeStart): Promise<Worktree> {
  const head = start?.head ?? (await git(repoPath, ['rev-parse', '--verify', 'HEAD'], { allowFail: true })).trim();
  if (!head) throw new Refused('This repository has no commits yet. Make a first commit, then start the session.');
  const branch = branchName(start?.prefix ?? prefix, title, sessionId);
  const path = join(worktreesDir, `${branchSlug(repoPath.split('/').pop() ?? 'repo')}-${shortId(sessionId)}`);
  mkdirSync(worktreesDir, { recursive: true });
  // Tools that walk up for config (pnpm, tsconfig, eslint) must not find another repo's files.
  const enclosing = await repoRoot(worktreesDir);
  if (enclosing) throw new Refused(`The worktrees folder ${worktreesDir} is inside the git work tree ${enclosing}. Set KESTREL_DATA_DIR to a folder outside any repository.`);
  if (existsSync(path)) throw new Refused(`A worktree already exists at ${path}.`);
  const base = start?.base ?? head;
  // The branch the worktree was cut from: the line its base moves along when it is rebased (`movedBase`).
  const from = start ? start.baseRef : await currentBranch(repoPath);
  await addNewBranchWorktree(repoPath, { path, branch, start: head }, () => recordBase(repoPath, branch, { base, baseRef: from }));
  await keepStart(path, branch);
  return { path: realpathSync(path), branch, base };
}

/** `rememberStart`, for a caller that goes on without it: it is made up when the base is next read. */
export const keepStart = (worktreePath: string, branch: string): Promise<void> =>
  rememberStart(worktreePath, branch).catch((error: unknown) => console.error('[kestrel] could not keep in', worktreePath, 'where', branch, 'started:', error instanceof Error ? error.message : error));

/**
 * The base commit of a session's branch: the one recorded when its worktree was made. A branch the
 * agent (or the user) made inside the worktree afterwards has none recorded: a renamed one has the
 * base of the branch the worktree was made with (`worktreeBase`), any other is recovered
 * (`recoveredBase`). That is recorded under the new name; without it the session would show no
 * changes at all. Null only when nothing can be recovered.
 */
export async function baseOf(worktreePath: string, branch: string): Promise<string | null> {
  const start = await startOf(worktreePath, branch);
  return start && movedBase(worktreePath, branch, start);
}

/** Where a session's branch started, and kept under the name it has now. */
async function startOf(worktreePath: string, branch: string): Promise<BranchBase | null> {
  const recorded = await recordedBase(worktreePath, branch);
  if (recorded) {
    await keepStart(worktreePath, branch);
    return recorded;
  }
  // The worktree's own first: the nearest of the others may be one cut from this session's latest commit.
  const recovered = (await worktreeBase(worktreePath, branch)) ?? (await recoveredBase(worktreePath));
  // The answer is known: not kept, the next reader recovers it again.
  if (recovered) await recordBase(worktreePath, branch, recovered).catch((error: unknown) => console.error('[kestrel] could not record the base of', branch, 'again:', error instanceof Error ? error.message : error));
  return recovered;
}

/** The branches a session's base lies on: the one its worktree was cut from, and the remote's default. Never the session's own. */
async function baseLines(worktreePath: string, branch: string, from: string | null): Promise<string[]> {
  const remoteHead = (await git(worktreePath, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], { allowFail: true })).trim();
  const lines = [from, from && `origin/${from}`, remoteHead, remoteHead.replace(/^origin\//, '')];
  return [...new Set(lines.filter((ref): ref is string => !!ref && ref !== branch && ref !== `origin/${branch}`))];
}

/**
 * The base as it stands now. The recorded base is the commit the worktree was cut from; once the
 * branch is rebased onto (or merges in) newer work from the branch it came from, comparing with
 * that old commit counts everything that landed there since as this session's change (124 files
 * for a change of 19). So the base moves with the branch: to the nearest point where HEAD meets one
 * of its base lines, when that point is past the recorded base, or when the recorded base is no
 * longer in HEAD's history at all (it was rewritten by the rebase). A branch that has landed (all
 * of it is in a base line) keeps its recorded base, so what it changed can still be seen.
 */
async function movedBase(worktreePath: string, branch: string, { base: recorded, baseRef }: BranchBase): Promise<string> {
  const lines = await baseLines(worktreePath, branch, baseRef);
  if (lines.length === 0) return recorded;
  const [head, ...forks] = (
    await Promise.all([git(worktreePath, ['rev-parse', '--verify', '--quiet', 'HEAD'], { allowFail: true }), ...lines.map((ref) => git(worktreePath, ['merge-base', 'HEAD', ref], { allowFail: true }))])
  ).map((out) => out.trim());
  // The usual case, a branch that was never rebased: every line meets it at the recorded base.
  const moved = [...new Set(forks)].filter((fork) => fork && fork !== head && fork !== recorded);
  if (!head || moved.length === 0) return recorded;
  const recordedDistance = await distanceFrom(worktreePath, recorded);
  let nearest = { sha: recorded, distance: recordedDistance };
  for (const fork of moved) {
    if (recordedDistance !== null && !(await isAncestor(worktreePath, recorded, fork))) continue;
    const distance = await distanceFrom(worktreePath, fork);
    if (distance !== null && (nearest.distance === null || distance < nearest.distance)) nearest = { sha: fork, distance };
  }
  return nearest.sha;
}

/** How many commits `head` has that `base` does not, or null when `base` is not in `head`'s history. */
async function distanceFrom(cwd: string, base: string): Promise<number | null> {
  if (!(await isAncestor(cwd, base, 'HEAD'))) return null;
  const count = Number((await git(cwd, ['rev-list', '--count', `${base}..HEAD`], { allowFail: true })).trim());
  return Number.isInteger(count) ? count : null;
}

/**
 * A base for a branch that has none recorded. First the bases Kestrel recorded for other branches
 * of this repository that are in this worktree's history: the nearest one is where this session
 * started (its first branch still carries it). Failing that, where the worktree left the remote's
 * default branch.
 */
async function recoveredBase(worktreePath: string): Promise<BranchBase | null> {
  const known = await recordedBases(worktreePath);
  let nearest: { sha: string; distance: number } | null = null;
  for (const sha of new Set(known.map((r) => r.base))) {
    const distance = await distanceFrom(worktreePath, sha);
    if (distance !== null && (!nearest || distance < nearest.distance)) nearest = { sha, distance };
  }
  if (nearest) {
    // The branch that base lies on, when every branch that started there agrees: an agent that renamed its branch keeps it.
    const refs = new Set(known.flatMap((r) => (r.base === nearest.sha ? [r.baseRef] : [])));
    return { base: nearest.sha, baseRef: refs.size === 1 ? [...refs][0]! : null };
  }
  const remoteHead = (await git(worktreePath, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], { allowFail: true })).trim();
  for (const ref of [remoteHead, 'origin/main', 'origin/master'].filter(Boolean)) {
    const fork = (await git(worktreePath, ['merge-base', 'HEAD', ref], { allowFail: true })).trim();
    if (fork) return { base: fork, baseRef: null };
  }
  return null;
}

/**
 * What makes `git diff` answer the same on every computer. A user's own git settings change the
 * text: `diff.mnemonicPrefix` writes `c/` and `w/` where `a/` and `b/` are expected, `diff.noprefix`
 * writes no prefix at all, `diff.srcPrefix` and `diff.dstPrefix` anything, and `diff.relative` cuts
 * the paths. `splitDiff` reads `diff --git a/… b/…`, so with any of those set it found no file and
 * the Changes list was empty beside a count of uncommitted files (Matt's work computer, 2026-11-24).
 * Given on the command line, these win over the settings. Use them for every diff Kestrel reads.
 */
export const PLAIN_DIFF: readonly string[] = ['--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', '--no-relative'];
/** Before `diff`: file names as they are, not escaped as octal inside quotes (an accented name would not be matched). */
export const PLAIN_PATHS: readonly string[] = ['-c', 'core.quotePath=false'];

/** Split `git diff` output into one entry per file. Pure. */
export function splitDiff(text: string): ChangedFile[] {
  const files: ChangedFile[] = [];
  for (const chunk of text.split(/^(?=diff --git )/m)) {
    if (!chunk.startsWith('diff --git ')) continue;
    const header = /^diff --git a\/(.+?) b\/(.+)$/m.exec(chunk);
    if (!header) continue;
    const status = /^new file mode/m.test(chunk) ? 'A' : /^deleted file mode/m.test(chunk) ? 'D' : 'M';
    const diff = chunk.length > MAX_DIFF_BYTES ? `${chunk.slice(0, MAX_DIFF_BYTES)}\n\\ diff truncated by Kestrel\n` : chunk;
    files.push({ path: header[2]!, status, diff });
  }
  return files;
}

/** What a worktree has that its base does not, and what of it could not be listed. */
export interface ChangesRead {
  files: ChangedFile[];
  /** Why some new files are missing from `files`, in git's words; null when every one is there. */
  unlisted: string | null;
}

/**
 * Marks every new file intent-to-add in the scratch index `env` selects. A path git cannot take (a
 * folder that is a repository of its own with no commit yet, say) is skipped, never allowed to stop
 * the rest: without `--ignore-errors` one such path left every new file out, and a session whose
 * changes were all new files showed none. Returns what was skipped, in git's words, or null.
 */
async function markNewFiles(worktreePath: string, env: Record<string, string>): Promise<string | null> {
  let said: string[] = [];
  try {
    await runCommand('git', ['add', '-A', '-N', '--ignore-errors', '.'], { cwd: worktreePath, env: { ...gitEnv(), ...env }, maxBuffer: 64 * 1024 * 1024 });
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr ?? '';
    said = stderr.split('\n').filter((line) => /^(error|fatal): /.test(line)).map((line) => line.replace(/^(error|fatal): /, '').trim());
    if (said.length === 0) said = [(error as Error).message];
  }
  const dropped = await dropUncommittedRepositories(worktreePath, env);
  const all = [...said, ...dropped.map((path) => `'${path}' does not have a commit checked out`)];
  return all.length ? `Not every new file could be listed: ${all.join('; ')}` : null;
}

/**
 * Takes out of the scratch index every folder entered as a repository of its own (a gitlink) that has
 * no commit. Older git refused such a folder at `add -N`; newer git (Apple Git 2.54, for one) takes it,
 * and then `git diff` fails on it ("cannot hash"), so the whole list was lost. Returns the paths taken out.
 */
async function dropUncommittedRepositories(worktreePath: string, env: Record<string, string>): Promise<string[]> {
  const staged = await git(worktreePath, ['ls-files', '-s', '-z'], { env });
  const gitlinks = staged.split('\0').filter((entry) => entry.startsWith('160000 ')).map((entry) => entry.slice(entry.indexOf('\t') + 1));
  const dropped: string[] = [];
  for (const path of gitlinks) {
    const head = await git(join(worktreePath, path), ['rev-parse', '--verify', '--quiet', 'HEAD'], { allowFail: true });
    if (head.trim()) continue;
    await git(worktreePath, ['update-index', '--force-remove', '--', path], { env });
    dropped.push(path);
  }
  return dropped;
}

/** Use a private index so including new files leaves the checkout and its staging area alone. */
async function withScratchIndex<T>(worktreePath: string, read: (env: Record<string, string>, scratch: string) => Promise<T>): Promise<T> {
  const realIndex = (await git(worktreePath, ['rev-parse', '--git-path', 'index'])).trim();
  const scratch = mkdtempSync(join(tmpdir(), 'kestrel-index-'));
  const copy = join(scratch, 'index');
  try {
    const source = isAbsolute(realIndex) ? realIndex : resolve(worktreePath, realIndex);
    if (existsSync(source)) {
      copyFileSync(source, copy);
      // Keep the index's own times: git re-reads a file whose stat matches its entry only when the
      // file is as new as the index ("racy git"). A copy stamped now would hide an edit made in the
      // same second as the last index write that kept the file's size.
      const { atime, mtime } = statSync(source);
      utimesSync(copy, atime, mtime);
    }
    const env = { GIT_INDEX_FILE: copy };
    return await read(env, scratch);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Validate and freeze exactly what will be applied before the draft is claimed. Empty when the working files match `local`. */
export async function prepareCheckoutEdits(repo: string, head: string, expected: { branch: string; local: string; status: string }): Promise<Buffer> {
  return withScratchIndex(repo, async (env, scratch) => {
    const patch = join(scratch, 'edits.patch');
    const skipped = await markNewFiles(repo, env);
    if (skipped) throw new Refused(skipped);
    await git(repo, ['diff', '--binary', '--no-ext-diff', '--no-textconv', '--no-renames', '--ignore-submodules=all', '--src-prefix=a/', '--dst-prefix=b/', `--output=${patch}`, expected.local, '--'], { env });
    const status = await git(repo, ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', '--ignore-submodules=all']);
    if (status !== expected.status || await currentBranch(repo) !== expected.branch || await headCommit(repo) !== expected.local) throw new Refused('The checkout changed before edits could be copied. Start again to review the changes.');
    const size = statSync(patch).size;
    // Status can list a path whose working file matches the commit (a staged edit undone in the file): nothing to copy.
    if (size === 0) return Buffer.alloc(0);
    if (size > 64 * 1024 * 1024) throw new Refused('The changes exceed 64 MB. Start clean or commit the changes first.');
    const target = { GIT_INDEX_FILE: join(scratch, 'target') };
    await git(repo, ['read-tree', head], { env: target });
    try {
      await git(repo, ['apply', '--cached', '--check', '--whitespace=nowarn', patch], { env: target });
    } catch {
      throw new Refused('The edits could not be applied cleanly. Your checkout is unchanged. Start again without copying edits or choose the local branch.');
    }
    return readFile(patch);
  });
}

export async function copyCheckoutEdits(destination: string, edits: Buffer): Promise<void> {
  const scratch = mkdtempSync(join(tmpdir(), 'kestrel-edits-'));
  try {
    const patch = join(scratch, 'edits.patch');
    await writeFile(patch, edits);
    await git(destination, ['apply', '--whitespace=nowarn', patch]);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * Everything that differs from the base: committed, uncommitted and new files, with what could not
 * be listed. The worktree's own index is never touched (the agent's git commands use it): new files
 * are marked intent-to-add in a private copy of the index, selected with GIT_INDEX_FILE.
 */
export async function readChanges(worktreePath: string, base: string): Promise<ChangesRead> {
  return withScratchIndex(worktreePath, async (env) => {
    const unlisted = await markNewFiles(worktreePath, env);
    const text = await git(worktreePath, [...PLAIN_PATHS, 'diff', ...PLAIN_DIFF, '--no-renames', base], { env });
    const files = splitDiff(text);
    // Never an empty list for a diff that says something: a form of output this cannot read is a problem to show, not "no changes".
    if (files.length === 0 && /^diff --git /m.test(text)) throw new Refused(`git diff in ${worktreePath} answered in a form Kestrel could not read, so the changed files cannot be listed. Its first line was: ${text.slice(0, text.indexOf('\n') === -1 ? 200 : Math.min(200, text.indexOf('\n')))}`);
    return { files, unlisted };
  });
}

/** The files `readChanges` lists, for a caller with nowhere to say what could not be listed. */
export async function changedFiles(worktreePath: string, base: string): Promise<ChangedFile[]> {
  return (await readChanges(worktreePath, base)).files;
}

export async function removeWorktree(repoPath: string, worktreePath: string, force = true): Promise<void> {
  // What says where its branch started may be in the worktree alone, and is wanted when the session gets its worktree back.
  // Only in this repository: git refuses below to remove anything else there, and nothing is written in it either.
  try {
    const branch = (await isWorktreeOf(repoPath, worktreePath)) ? await currentBranch(worktreePath) : null;
    if (branch) await startOf(worktreePath, branch);
  } catch (error) {
    console.error('[kestrel] could not settle the base of the branch in', worktreePath, 'before removing it:', error instanceof Error ? error.message : error);
  }
  // Without force git refuses a worktree with a changed or untracked file: what a safe removal relies on.
  await oneAtATime(repoPath, () => git(repoPath, ['worktree', 'remove', ...(force ? ['--force'] : []), worktreePath]));
}

/** The branch checked out in `path`, or null when HEAD is detached or there is no repository. */
export async function currentBranch(path: string): Promise<string | null> {
  const out = (await git(path, ['symbolic-ref', '--quiet', '--short', 'HEAD'], { allowFail: true })).trim();
  return out || null;
}

/** A project page's Changes: what in the main checkout differs from HEAD, new files included. Read only. */
export async function projectChanges(project: Pick<ProjectFolder, 'path' | 'isGit'> | null): Promise<ProjectChanges> {
  if (!project) return { isGit: false, branch: null, files: [], note: NO_FOLDER_YET };
  if (!project.isGit || !existsSync(project.path) || !(await repoRoot(project.path))) return { isGit: false, branch: null, files: [], note: 'Not a git repository' };
  const branch = await currentBranch(project.path);
  const head = (await git(project.path, ['rev-parse', '--verify', '--quiet', 'HEAD'], { allowFail: true })).trim();
  if (!head) return { isGit: true, branch, files: [], note: 'This repository has no commits yet.' };
  return { isGit: true, branch, files: await changedFiles(project.path, head), note: null };
}

/** `git rev-list --left-right --count A...B` output ("<only in A>\t<only in B>"). Null when it is not that. Pure. */
export function parseLeftRight(text: string): { left: number; right: number } | null {
  const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(text);
  return match ? { left: Number(match[1]), right: Number(match[2]) } : null;
}

/** Commits on HEAD that `base` lacks (ahead) and commits in `base` that HEAD lacks (behind). Throws `Refused` when git cannot say. */
export async function aheadBehind(worktreePath: string, base: string): Promise<{ ahead: number; behind: number }> {
  const out = await git(worktreePath, ['rev-list', '--left-right', '--count', `${base}...HEAD`]);
  const counts = parseLeftRight(out);
  if (!counts) throw new Refused(`git rev-list gave an answer Kestrel cannot read: ${out.trim().slice(0, 80)}`);
  return { ahead: counts.right, behind: counts.left };
}

/** NUL-separated paths (`-z` output) as a list, without the empty end. Pure. */
export const splitPaths = (text: string): string[] => text.split('\0').filter((path) => path !== '');

/**
 * How many files differ from `base`: the files `changedFiles` lists, counted from names alone (no
 * diff text, no scratch index), so a sidebar row can ask cheaply. Tracked changes, committed or not,
 * plus new files git does not ignore.
 */
export async function changedFileCount(worktreePath: string, base: string): Promise<number> {
  const [tracked, untracked] = await Promise.all([
    git(worktreePath, ['diff', '--name-only', '-z', '--no-renames', base]),
    git(worktreePath, ['ls-files', '--others', '--exclude-standard', '-z']),
  ]);
  return new Set([...splitPaths(tracked), ...splitPaths(untracked)]).size;
}

/** How many files in the worktree have changes that are not committed (staged, unstaged or untracked). */
export async function uncommittedFiles(worktreePath: string): Promise<number> {
  const out = await git(worktreePath, ['status', '--porcelain']);
  return out.split('\n').filter((line) => line.trim() !== '').length;
}

/** The full id of the commit the worktree is on. */
export async function headCommit(worktreePath: string): Promise<string> {
  return (await git(worktreePath, ['rev-parse', 'HEAD'])).trim();
}

/**
 * The state of a worktree's work as one string: the commit it is on and a digest of what is not committed, so the
 * same work is recognised again whether or not it was committed in between (the try-first rule, shared/try-first.ts).
 */
export async function worktreeState(worktreePath: string): Promise<string> {
  const [head, status, diff] = await Promise.all([
    git(worktreePath, ['rev-parse', 'HEAD'], { allowFail: true }),
    git(worktreePath, ['status', '--porcelain', '-z']),
    git(worktreePath, ['diff', 'HEAD', '--no-ext-diff'], { allowFail: true }),
  ]);
  const pending = status.trim() ? createHash('sha256').update(status).update('\0').update(diff).digest('hex').slice(0, 16) : 'clean';
  return `${head.trim()}:${pending}`;
}

/** Whether `commit` is in the history of `ref`. False when either is unknown. */
export async function isAncestor(cwd: string, commit: string, ref: string): Promise<boolean> {
  try {
    await runCommand('git', ['merge-base', '--is-ancestor', commit, ref], { cwd, env: gitEnv() });
    return true;
  } catch {
    return false;
  }
}

/** The URL of the `origin` remote, or null when there is none. */
export async function originUrl(path: string): Promise<string | null> {
  const out = (await git(path, ['remote', 'get-url', 'origin'], { allowFail: true })).trim();
  return out || null;
}

/** The remotes a git config file names, by name, `origin` first. Pure. */
export function namedRemotesOfConfig(config: string): { name: string; url: string }[] {
  const found = [...config.matchAll(/\[remote "([^"]+)"\][^\[]*?^\s*url\s*=\s*(\S+)\s*$/gm)].map((m) => ({ name: m[1]!, url: m[2]! }));
  return [...found.filter((r) => r.name === 'origin'), ...found.filter((r) => r.name !== 'origin')];
}

/** The remote addresses a git config file names, `origin` first. Pure. */
export function remotesOfConfig(config: string): string[] {
  return namedRemotesOfConfig(config).map((r) => r.url);
}

/** The folder's `origin` address, from its own config file where there is one (as `remoteUrls`), else asked of git; null when it has none. */
export async function originRemote(path: string): Promise<string | null> {
  const config = await readFile(join(path, '.git', 'config'), 'utf8').catch(() => null);
  if (config !== null) return namedRemotesOfConfig(config).find((r) => r.name === 'origin')?.url ?? null;
  return originUrl(path);
}

/**
 * Every remote's address, `origin` first: a clone made from a mirror is still the same repository. Read from
 * the folder's own config file, which needs no program; git is asked only where there is none to read (a
 * worktree, a submodule), and then `origin` alone if that names nothing. Asking git for all of them was seen to
 * answer nothing in an installed app where the file plainly names a remote (0.0.33-beta.6).
 */
export async function remoteUrls(path: string): Promise<string[]> {
  const config = await readFile(join(path, '.git', 'config'), 'utf8').catch(() => null);
  if (config !== null) return remotesOfConfig(config);
  const out = await git(path, ['config', '--get-regexp', '^remote\\..*\\.url$'], { allowFail: true });
  const found = out.split('\n').flatMap((line) => {
    const at = line.indexOf(' ');
    return at > 0 && line.slice(at + 1).trim() ? [{ origin: line.slice(0, at) === 'remote.origin.url', url: line.slice(at + 1).trim() }] : [];
  });
  if (found.length > 0) return [...found.filter((r) => r.origin), ...found.filter((r) => !r.origin)].map((r) => r.url);
  const origin = await originUrl(path);
  return origin ? [origin] : [];
}

/**
 * Whether `sha` is in the history of the worktree's HEAD: a commit the session made or has. False when
 * there is no worktree or git cannot tell (Autopilot then treats a new head as somebody else's push).
 */
export async function commitIsHere(worktreePath: string | null | undefined, sha: string, branch?: string): Promise<boolean> {
  if (!worktreePath || !/^[0-9a-f]{7,64}$/i.test(sha)) return false;
  try {
    await runCommand('git', ['merge-base', '--is-ancestor', sha, 'HEAD'], { cwd: worktreePath, env: gitEnv() });
    return true;
  } catch {
    // An earlier request of the session's: its branch is still here though the checkout moved on to another.
    if (!branch) return false;
    return runCommand('git', ['merge-base', '--is-ancestor', sha, `refs/heads/${branch}`], { cwd: worktreePath, env: gitEnv() }).then(() => true, () => false);
  }
}
