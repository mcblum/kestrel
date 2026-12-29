// The git half of delegating to another computer (worker-nodes.md section 11, "As built"). `callerPlan`
// (shared/delegate-elsewhere.ts) decides from the facts read here; this only reads them and carries the plan out:
// commit the caller's changed files on its own branch, push that branch to `origin` (never forced, the refspec has no
// `+`), read the commit; and, on the computer the child runs on, fetch that branch and check the commit is on it, and
// push the child's own branch when its turn ends. Every git call runs with this computer's git environment (a worker
// node's key and identity, `gitEnv`), and a commit with the repository's own signing and identity, as any of Kestrel's.
import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { git } from '../repository/git-run.ts';
import { baseOf, currentBranch, headCommit, isAncestor, oneAtATime, uncommittedFiles, type WorktreeStart } from '../git.ts';
import { recordedBase } from '../repository/branch-bases.ts';
import { Refused } from '@kestrel/agent-contract/core';
import { realPushGit, type PushGit } from '../runtime/node-push.ts';
import { pushSaid } from '../shared/node-push.ts';
import { branchChanged, callerPlan, changedSince, ownBranchPlan, commitMessage, commitRefused, fetchFailed, notOnBranch, pushRefused, type CallerFacts, type CallerPlan, type ElsewhereFrom, type OwnPlan } from '@kestrel/agent-contract/delegation';

/** What of a worktree's state the plan needs, read from git. */
export async function worktreeFacts(worktree: string, g: PushGit = realPushGit): Promise<Pick<CallerFacts, 'branch' | 'bases' | 'origin' | 'underWay' | 'dirty'>> {
  const [branch, origin, originDefault, dirty, underWay] = await Promise.all([currentBranch(worktree), g.hasOrigin(worktree), g.originDefault(worktree), uncommittedFiles(worktree).catch(() => 0), underWayIn(worktree)]);
  const baseRef = branch ? (await recordedBase(worktree, branch))?.baseRef : null;
  return { branch, origin, bases: [originDefault, baseRef].filter((b): b is string => !!b), underWay, dirty: dirty > 0 };
}

/** A merge, rebase, cherry-pick or revert left under way in the worktree, by the files git keeps while one is. */
async function underWayIn(worktree: string): Promise<CallerFacts['underWay']> {
  const marks: [string, NonNullable<CallerFacts['underWay']>][] = [
    ['MERGE_HEAD', 'merge'],
    ['rebase-merge', 'rebase'],
    ['rebase-apply', 'rebase'],
    ['CHERRY_PICK_HEAD', 'cherry-pick'],
    ['REVERT_HEAD', 'revert'],
  ];
  for (const [mark, what] of marks) {
    const at = (await git(worktree, ['rev-parse', '--git-path', mark], { allowFail: true })).trim();
    if (at && existsSync(isAbsolute(at) ? at : join(worktree, at))) return what;
  }
  return null;
}

/** The plan for one task, from what is known of the caller and what git says of its worktree (asked only when the plan turns on it). */
export async function planFor(known: Omit<CallerFacts, 'worktree' | 'branch' | 'bases' | 'origin' | 'underWay' | 'dirty'> & { worktreePath: string | null }, g?: PushGit): Promise<CallerPlan> {
  const { worktreePath, ...rest } = known;
  const without = { ...rest, worktree: worktreePath !== null, branch: null, bases: [], origin: true, underWay: null, dirty: false } as const;
  // Another project, kept off, a plain folder, no worktree: decided without git.
  const early = callerPlan(without);
  if (!worktreePath || early.kind === 'base' || rest.keptOff || rest.plainFolder) return early;
  return callerPlan({ ...without, ...(await worktreeFacts(worktreePath, g)) });
}

/** The worktree is no longer as the call was planned, and perhaps approved: none of its parts may start, here either. */
export class PlanChanged extends Refused {}

/**
 * Carries a push plan out: the changed files committed on the caller's branch, that branch pushed to `origin`, and the
 * commit pushed. Throws `Refused` with what to do when git refuses a step; nothing is started then. The worktree is read
 * again first, in its own queue, since an approval may have waited: on another branch, or in a state `callerPlan` would
 * refuse now, or with changes no commit was planned for (`PlanChanged`), nothing is committed or pushed; a commit made
 * since leaves nothing to commit. `keptOff` is asked then too: the project may have been kept off Kestrel Connect
 * meanwhile. `mayCommit` is asked right before a commit, and throws while another session writes there.
 */
export async function carryOut(worktree: string, plan: Extract<CallerPlan, { kind: 'push' }>, task: { title: string; machine: string; project: string }, { g = realPushGit, keptOff = () => false, mayCommit = async () => undefined }: { g?: PushGit; keptOff?: () => boolean; mayCommit?: () => Promise<void> } = {}): Promise<{ from: ElsewhereFrom; committed: boolean }> {
  return oneAtATime(worktree, async () => {
    const facts = await worktreeFacts(worktree, g);
    // Whether the plan still holds comes first: a refusal only the other computer's part meets must not hide it from the parts here.
    if (facts.branch !== plan.branch) throw new PlanChanged(branchChanged(plan.branch, facts.branch, task.machine));
    if (facts.dirty && !plan.commit) throw new PlanChanged(changedSince(plan.branch));
    const now = callerPlan({ sameProject: true, project: task.project, machine: task.machine, keptOff: keptOff(), plainFolder: false, worktree: true, ...facts });
    if (now.kind === 'refused') throw new Refused(now.reason);
    const committed = facts.dirty;
    if (committed) {
      await mayCommit();
      await commitAll(worktree, commitMessage(task.title, task.machine));
    }
    // The commit of that branch, by name, is what is pushed and what the work starts from.
    const sha = (await git(worktree, ['rev-parse', '--verify', `refs/heads/${plan.branch}`])).trim();
    const pushed = await g.push(worktree, `${sha}:refs/heads/${plan.branch}`);
    if (!pushed.ok) throw new Refused(pushRefused(plan.branch, task.machine, pushed.said));
    return { from: { branch: plan.branch, sha }, committed };
  });
}

/** The caller's changed files committed on its branch, with the repository's own signing and identity. `Refused` when git refuses. */
async function commitAll(worktree: string, message: string): Promise<void> {
  try {
    await git(worktree, ['add', '-A']);
    await git(worktree, ['commit', '--quiet', '-m', message]);
  } catch (error) {
    throw new Refused(commitRefused(pushSaid(error instanceof Error ? error.message : String(error))));
  }
}

/**
 * A part in a worktree of its own on this computer (shared/own-worktree.ts): the same rule as for another computer
 * (`callerPlan` with `own`), from what git says of the caller's worktree; nothing is pushed.
 */
export async function ownPlan(worktreePath: string, project: string): Promise<OwnPlan> {
  return ownBranchPlan({ project, plainFolder: false, worktree: true, ...(await worktreeFacts(worktreePath)) });
}

/** Carries an own-worktree plan out: the changed files committed on the caller's branch, and the commit the part starts at. */
export async function branchFrom(worktree: string, plan: Extract<OwnPlan, { kind: 'branch' }>, message: string): Promise<ElsewhereFrom> {
  if (plan.commit) await commitAll(worktree, message);
  return { branch: plan.branch, sha: await headCommit(worktree) };
}

/** Where an own-worktree part's worktree starts: at that commit, with it as its base and the caller's branch as its line. */
export const ownStart = (from: ElsewhereFrom): WorktreeStart => ({ head: from.sha, base: from.sha, baseRef: from.branch });

/**
 * On the computer the child runs on: `from.branch` fetched from `origin`, and the commit checked to be on it. Where the
 * child's worktree starts: at that commit, on a branch of its own, with that commit as its base (so its changes are
 * only its own) and the caller's branch as the line it was cut from. Throws `Refused` in the words an agent reads.
 */
export async function startAt(repo: string, from: ElsewhereFrom, here: string): Promise<WorktreeStart> {
  const tracking = `refs/remotes/origin/${from.branch}`;
  try {
    await git(repo, ['fetch', '--quiet', 'origin', `+refs/heads/${from.branch}:${tracking}`]);
  } catch (error) {
    throw new Refused(fetchFailed(from.branch, here, pushSaid(error instanceof Error ? error.message : String(error))));
  }
  if (!(await isAncestor(repo, from.sha, tracking))) throw new Refused(notOnBranch(from, here));
  return { head: from.sha, base: from.sha, baseRef: from.branch };
}

/** What became of the child's branch when its turn ended: pushed (or nothing to push), or why not; and where it is. */
export interface ChildBranch {
  branch: string;
  sha: string;
  /** Commits beyond where it started. */
  made: boolean;
  failed: string | null;
}

/**
 * The child's own branch after its turn, pushed to `origin` when it has commits `origin` lacks (never forced, never a
 * base branch: `push` decides from the same facts as a node's push, `nodePushStep`). Null when it has no worktree.
 */
export async function childBranch(worktree: string | null, branch: string | null, push: (worktree: string, branch: string) => Promise<string | null>): Promise<ChildBranch | null> {
  if (!worktree || !branch) return null;
  const [sha, base] = await Promise.all([headCommit(worktree).catch(() => ''), baseOf(worktree, branch).catch(() => null)]);
  if (!sha) return null;
  const made = base !== null && base !== sha;
  const failed = made ? await push(worktree, branch) : null;
  return { branch, sha, made, failed };
}
