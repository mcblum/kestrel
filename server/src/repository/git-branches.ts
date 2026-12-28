// Git's branch commands that write the repository's config beside the branch. When another process holds the config's
// lock, git does the branch's half and not the config's, and says so differently each time, so none of them is simply
// run again (git 2.43, tried with the lock held):
//   branch -m             the branch is renamed, then exit 128. Again: "no branch named". Its settings are moved here.
//   branch -d / -D        the branch is deleted, then a warning and exit 0. Again: "not found". Its settings are removed here.
//   worktree add -b       from a remote's branch: the branch is made, no worktree, exit 255. Again: "already exists". The
//                         branch is made here without tracking, which writes no config, and tracks once it is there:
//   branch --set-upstream-to   nothing is done. It can be run again.
// The settings are bookkeeping: while the lock stays they are put off (git-config.ts `writeWhenFree`), and the branch's part stands.
// `worktree add` of a branch that exists, `worktree remove` and `worktree prune` do not write the config. Pushing is in
// pull-requests/push.ts. Callers take their turn in the repository's queue (git.ts `oneAtATime`).
import { randomUUID } from 'node:crypto';
import { Refused } from '@kestrel/agent-contract/core';
import { parseGitVersion } from '@kestrel/agent-contract/delegation';
import { forgetBase, moveBase } from './branch-bases.ts';
import { GIT_IN_ENGLISH, configLockSaid, writeWhenFree, type ConfigWait } from './git-config.ts';
import { git, gitRefusal, runGit } from './git-run.ts';

const commitOf = async (repo: string, ref: string): Promise<string> => (await git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { allowFail: true })).trim();
const hasBranch = async (repo: string, branch: string): Promise<boolean> => (await commitOf(repo, `refs/heads/${branch}`)) !== '';

/** Whether the config holds anything for `branch`. A setting's own name has no dot, a branch's may: `a` is not `a.b`. */
async function hasSettings(repo: string, branch: string): Promise<boolean> {
  const start = `branch.${branch}.`;
  const names = (await git(repo, ['config', '--local', '--list', '--name-only', '-z'])).split('\0');
  return names.some((name) => name.startsWith(start) && !name.slice(start.length).includes('.'));
}

const notKept = (what: string) => (error: unknown): void => console.error(`[kestrel] could not ${what}:`, error instanceof Error ? error.message : error);

/** Deletes a branch, its recorded base and its settings. Throws when git did not delete it. */
export async function deleteBranch(repo: string, branch: string, how: '-d' | '-D' = '-D', wait?: ConfigWait): Promise<void> {
  const args = ['branch', how, branch];
  const { stderr } = await runGit(repo, args, GIT_IN_ENGLISH).catch((error: unknown) => { throw gitRefusal(repo, args, error); });
  await forgetBase(repo, branch).catch(notKept(`forget the base of the deleted branch ${branch}`));
  if (configLockSaid(stderr) === null) return;
  await writeWhenFree(repo, `settings:${branch}`, `remove the git settings of the deleted branch ${branch}`, async () => {
    // Asked each time: somebody may have made a branch of that name meanwhile, and its settings are its own.
    if ((await hasBranch(repo, branch)) || !(await hasSettings(repo, branch))) return;
    await runGit(repo, ['config', '--remove-section', `branch.${branch}`], GIT_IN_ENGLISH);
  }, wait);
}

/** Renames a branch with its recorded base and its settings. Throws when git did not rename it. */
export async function moveBranch(repo: string, from: string, to: string, wait?: ConfigWait): Promise<void> {
  const args = ['branch', '-m', from, to];
  let settingsLeft = false;
  try {
    await runGit(repo, args, GIT_IN_ENGLISH);
  } catch (error) {
    settingsLeft = configLockSaid((error as { stderr?: string }).stderr ?? '') !== null && !(await hasBranch(repo, from)) && (await hasBranch(repo, to));
    if (!settingsLeft) throw gitRefusal(repo, args, error);
  }
  await moveBase(repo, from, to).catch(notKept(`record the base of ${from} under its new name ${to}`));
  if (!settingsLeft) return;
  await writeWhenFree(repo, `settings:${from}`, `move the git settings of ${from} to its new name ${to}`, async () => {
    if ((await hasBranch(repo, from)) || !(await hasBranch(repo, to)) || !(await hasSettings(repo, from))) return;
    await runGit(repo, ['config', '--rename-section', `branch.${from}`, `branch.${to}`], GIT_IN_ENGLISH);
  }, wait);
}

/** `branch` tracks `start`, as git sets up for a branch cut from a remote's unless the user turned that off (`branch.autoSetupMerge`). */
async function trackStart(repo: string, branch: string, start: string): Promise<void> {
  const ask = async (...args: string[]) => (await git(repo, ['config', ...args], { allowFail: true })).trim();
  if ((await ask('--type=bool', '--get', 'branch.autoSetupMerge')) === 'false') return;
  await writeWhenFree(repo, `tracking:${branch}`, `record what ${branch} tracks`, async () => {
    // Set by somebody meanwhile, or the branch is gone.
    if ((await ask('--get', `branch.${branch}.merge`)) || !(await hasBranch(repo, branch))) return;
    await runGit(repo, ['branch', `--set-upstream-to=${start}`, branch], GIT_IN_ENGLISH);
  });
}

/** Takes away the worktree this call added at `path`, unless it is on another branch by now. */
async function takeWorktreeBack(repo: string, path: string, branch: string): Promise<void> {
  const on = (await git(path, ['symbolic-ref', '--quiet', '--short', 'HEAD'], { allowFail: true })).trim();
  if (on === branch) await git(repo, ['worktree', 'remove', '--force', path]);
}

const notTakenBack = (path: string, error: unknown): void => console.error('[kestrel] could not take back the worktree', path, 'that was not finished:', error instanceof Error ? error.message : error);

/** Fills the worktree just added at `path` as `git worktree add` does: the files, then the user's checkout hook, told of a new worktree. */
async function checkOut(path: string, branch: string): Promise<void> {
  await git(path, ['reset', '--quiet', '--hard', '--no-recurse-submodules']);
  const head = (await git(path, ['rev-parse', 'HEAD'])).trim();
  try {
    await git(path, ['hook', 'run', '--ignore-missing', 'post-checkout', '--', '0'.repeat(head.length), head, '1']);
  } catch (error) {
    const version = parseGitVersion(await git(path, ['--version'], { allowFail: true }));
    if (!version || version[0] > 2 || (version[0] === 2 && version[1] >= 36)) throw error;
    // Older git has no `git hook`: a checkout that changes nothing runs it.
    await git(path, ['checkout', '--quiet', branch]);
  }
}

/**
 * A worktree at `path` on a branch that exists, then `finish`. When it fails, the worktree is taken away, and only one
 * this call added: another process can put its own there at any moment, on the same branch, with work in it. So git
 * first adds it with no files, which leaves nothing behind when it is refused, and only that done is there one to take away.
 */
export async function addWorktreeOn(repo: string, path: string, branch: string, finish: () => Promise<void> = async () => undefined): Promise<void> {
  await git(repo, ['worktree', 'add', '--no-checkout', path, branch]);
  try {
    await checkOut(path, branch);
    await finish();
  } catch (error) {
    // A checkout hook that fails leaves the whole worktree.
    await takeWorktreeBack(repo, path, branch).catch((left: unknown) => notTakenBack(path, left));
    throw error;
  }
}

export interface NewBranchWorktree {
  path: string;
  branch: string;
  start: string;
  /** `start` is a remote's branch, to be tracked as git would. */
  track?: boolean;
}

/**
 * A worktree at `path` on a new branch, then `finish`. When any of it fails, the worktree and the
 * branch made here are taken away, so it can be tried again; a branch that was there before is not, nor one that has
 * moved on from where it was made or that another process has in a worktree. A base recorded earlier stays: other branches are measured against it.
 */
export async function addNewBranchWorktree(repo: string, { path, branch, start, track = false }: NewBranchWorktree, finish: () => Promise<void> = async () => undefined): Promise<void> {
  const made = await commitOf(repo, start);
  if (!made) throw new Refused(`${start} is not a commit in ${repo}, so the branch ${branch} cannot start there.`);
  // On its own, so that a branch is known to be this call's: git refuses here when there is one already. With a log whether
  // or not the user has git keep them, and an id in its first entry: that is how the branch is known again under another
  // name (branch-bases.ts `bornOf`), and git's own entries can be the same for two branches made in one second.
  await git(repo, ['update-ref', '--create-reflog', '-m', `branch: Created from ${start} (${randomUUID()})`, `refs/heads/${branch}`, made, '0'.repeat(made.length)]);
  try {
    await addWorktreeOn(repo, path, branch, finish);
  } catch (error) {
    try {
      const inUse = (await git(repo, ['worktree', 'list', '--porcelain'])).split(/\r?\n/).includes(`branch refs/heads/${branch}`);
      if (!inUse) await git(repo, ['update-ref', '-d', `refs/heads/${branch}`, made]);
    } catch (left) {
      notTakenBack(path, left);
    }
    throw error;
  }
  if (track) await trackStart(repo, branch, start);
}
