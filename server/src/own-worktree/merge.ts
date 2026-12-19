// The git half of bringing an own-worktree part back (shared/own-worktree.ts). Whether a merge is clean is found out
// without touching the caller's worktree (`git merge-tree --write-tree`), so a conflict leaves it exactly as it was and
// is only reported; a clean one is then made for real as a merge commit, never forced. What to refuse is decided by the
// caller (own-worktree/parts.ts) from what this reads.
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { git, gitEnv, isAncestor } from '../git.ts';
import { Refused } from '@kestrel/agent-contract/refused';
import { pushSaid } from '../shared/node-push.ts';
import { CONFLICT_FILES_MAX, gitTooOld, mergeFailed, mergeNeedsGit, parseGitVersion, partFetchFailed, partNotOnOrigin, trialWay, type TrialWay } from '@kestrel/agent-contract/shared/own-worktree';

/**
 * A part's commits not yet in the branch it merges back into (`into`, a branch name); 1 when git cannot say, so the
 * clean-up keeps it (shared/stale-worktrees.ts `unmerged`).
 */
export async function unmergedCommits(checkout: string, branch: string, into: string | null): Promise<number> {
  if (!into) return 1;
  try {
    const count = Number((await git(checkout, ['rev-list', '--count', `refs/heads/${branch}`, '--not', `refs/heads/${into}`])).trim());
    return Number.isInteger(count) ? count : 1;
  } catch {
    return 1;
  }
}

/** The paths `git status --porcelain -z` names: changed, staged or new, ignored files left out. */
export async function dirtyPaths(worktree: string): Promise<string[]> {
  const out = await git(worktree, ['status', '--porcelain', '-z']);
  const entries = out.split('\0');
  const paths: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if (entry.length < 4) continue;
    paths.push(entry.slice(3));
    // A rename or copy is followed by the path it came from.
    if (entry[0] === 'R' || entry[0] === 'C') paths.push(entries[++i] ?? '');
  }
  return [...new Set(paths.filter(Boolean))];
}

/**
 * The ignored files of the worktree, a wholly ignored directory as its one name ending in `/` (never its contents: an
 * ignored `node_modules` is one entry). `git status` leaves these out, and a merge replaces one at a path it starts
 * tracking without asking, so they are local work only this can see.
 */
export async function ignoredPaths(worktree: string): Promise<string[]> {
  const out = await git(worktree, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z']);
  return out.split('\0').filter(Boolean);
}

/**
 * The local paths (changed, untracked or ignored; a directory as `name/`) a merge that changes `changes` would write
 * over: the same path, a changed file inside a local directory, or a local file inside a path the merge makes a file.
 */
export function pathsInTheWay(local: readonly string[], changes: readonly string[]): string[] {
  const changed = new Set(changes);
  return [...new Set(local.filter((p) => changed.has(p) || changes.some((c) => (p.endsWith('/') && c.startsWith(p)) || p.startsWith(`${c}/`))))];
}

/** The files the part's commits change, from where the two lines meet. */
export async function filesTheMergeChanges(worktree: string, into: string, part: string): Promise<string[]> {
  const base = (await git(worktree, ['merge-base', into, part])).trim();
  const out = await git(worktree, ['diff', '--name-only', '-z', base, part]);
  return out.split('\0').filter(Boolean);
}

/** Whether everything the part made is already in `into`. */
export const alreadyIn = (worktree: string, part: string, into: string): Promise<boolean> => isAncestor(worktree, part, into);

export type TrialMerge = { clean: true } | { clean: false; files: string[] };

let versionAsked: Promise<{ said: string; version: [number, number, number] | null }> | null = null;

/** This computer's git version, asked once per process; null when it cannot be read. */
export function gitVersion(): Promise<{ said: string; version: [number, number, number] | null }> {
  return (versionAsked ??= new Promise((resolve) => {
    execFile('git', ['--version'], { env: gitEnv(), encoding: 'utf8' }, (error, stdout) => {
      const said = error ? '' : stdout.trim();
      resolve({ said: said.replace(/^git version\s*/, '') || 'unknown', version: parseGitVersion(said) });
    });
  }));
}

/**
 * The merge of `part` into `into`, tried without touching the worktree, the way git's version allows (`trialWay`, the
 * one rule): in git's object store, else in a throwaway worktree under `scratch`, else refused with the reason. The
 * version is passed in, so both ways are tested on any git.
 */
export function trialMerge(way: TrialWay, worktree: string, into: string, part: string, scratch: string, said = 'too old'): Promise<TrialMerge> {
  if (way === 'merge-tree') return tryMerge(worktree, into, part);
  if (way === 'worktree') return tryMergeInWorktree(worktree, into, part, scratch);
  return Promise.reject(new Refused(gitTooOld(said)));
}

/** `trialMerge` by this computer's git. */
export async function trialMergeHere(worktree: string, into: string, part: string, scratch: string): Promise<TrialMerge> {
  const { said, version } = await gitVersion();
  return trialMerge(trialWay(version), worktree, into, part, scratch, said);
}

/**
 * The merge tried in a throwaway worktree of `into` (detached, under `scratch`), for git older than 2.38: `merge
 * --no-commit --no-ff`, the conflicted files read, then the worktree always removed, on a conflict or an error too.
 * The caller's own worktree and index are never touched.
 */
export async function tryMergeInWorktree(worktree: string, into: string, part: string, scratch: string): Promise<TrialMerge> {
  mkdirSync(scratch, { recursive: true });
  const trial = join(mkdtempSync(join(scratch, 'merge-trial-')), 'tree');
  let added = false;
  try {
    try {
      await git(worktree, ['worktree', 'add', '--quiet', '--detach', trial, into]);
      added = true;
    } catch (error) {
      throw new Refused(mergeNeedsGit(pushSaid(error instanceof Error ? error.message : String(error))));
    }
    // An identity, in case this computer has none: nothing is committed here, but some versions of git ask for one.
    const ok = await new Promise<boolean>((resolve) => {
      execFile('git', ['-c', 'user.name=Kestrel', '-c', 'user.email=kestrel@localhost', 'merge', '--no-commit', '--no-ff', '--quiet', part], { cwd: trial, env: gitEnv(), encoding: 'utf8' }, (error) => resolve(!error));
    });
    if (ok) return { clean: true };
    const out = await git(trial, ['diff', '--name-only', '-z', '--diff-filter=U']);
    const files = [...new Set(out.split('\0').filter(Boolean))];
    if (files.length === 0) throw new Refused(mergeNeedsGit('git could not try the merge in a throwaway worktree, and named no conflicting files.'));
    return { clean: false, files: files.slice(0, CONFLICT_FILES_MAX) };
  } finally {
    if (added) await git(worktree, ['worktree', 'remove', '--force', trial], { allowFail: true });
    rmSync(join(trial, '..'), { recursive: true, force: true });
    await git(worktree, ['worktree', 'prune'], { allowFail: true });
  }
}

/**
 * A part on another computer: its branch fetched from `origin` into `refs/remotes/origin/<branch>` (never forced onto
 * a branch of this computer's), and the commit its report named checked to be on it. Refused with what to do.
 */
export async function fetchPart(worktree: string, title: string, branch: string, head: string, machine: string): Promise<void> {
  const tracking = `refs/remotes/origin/${branch}`;
  try {
    await git(worktree, ['fetch', '--quiet', 'origin', `+refs/heads/${branch}:${tracking}`]);
  } catch (error) {
    const said = pushSaid(error instanceof Error ? error.message : String(error));
    // No such branch there: it was never pushed.
    if (/couldn't find remote ref|no such ref|not our ref/i.test(said)) throw new Refused(partNotOnOrigin(title, branch, head, machine));
    throw new Refused(partFetchFailed(title, branch, said));
  }
  if (!(await isAncestor(worktree, head, tracking))) throw new Refused(partNotOnOrigin(title, branch, head, machine));
}

/** The merge of `part` into `into`, tried in git's object store only: the worktree and the index are not touched. */
export function tryMerge(worktree: string, into: string, part: string): Promise<TrialMerge> {
  return new Promise((resolve, reject) => {
    execFile('git', ['merge-tree', '--write-tree', '--name-only', '--no-messages', into, part], { cwd: worktree, env: gitEnv(), encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error ? (error as { code?: unknown }).code : 0;
      if (code === 0) return resolve({ clean: true });
      // 1: conflicts. The first line is the tree written; then the conflicted paths, one to a line.
      if (code === 1 && stdout.trim()) {
        const files = [...new Set(stdout.split('\n').slice(1).map((l) => l.trim()).filter(Boolean))];
        return resolve({ clean: false, files: files.slice(0, CONFLICT_FILES_MAX) });
      }
      reject(new Refused(mergeNeedsGit(pushSaid(`${stderr}\n${error?.message ?? ''}`))));
    });
  });
}

/**
 * The part's commit merged into the branch the worktree is on, as a merge commit with the repository's own identity
 * and signing; the new commit. A refusal git gives is put back (`merge --abort`) and said, so nothing is left half done.
 */
export async function mergeInto(worktree: string, part: string, branch: string): Promise<string> {
  try {
    // `--no-overwrite-ignore` is only a second line: git honours it for a fast-forward and not for a real merge (which
    // this always is), so an ignored local file in the way is found before this is called (`ignoredPaths`, `pathsInTheWay`).
    await git(worktree, ['merge', '--no-ff', '--no-edit', '--no-overwrite-ignore', '-m', `Merge branch '${branch}'`, part]);
  } catch (error) {
    await git(worktree, ['merge', '--abort'], { allowFail: true });
    throw new Refused(mergeFailed(pushSaid(error instanceof Error ? error.message : String(error))));
  }
  return (await git(worktree, ['rev-parse', 'HEAD'])).trim();
}
