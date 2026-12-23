// Which commits a backport cherry-picks (release-lines-plan.md, B.4 step 2), and whether they are on a line already.
// The library's `backportCommits` chooses from the request's shape; this works the shape out from the host's record and,
// where the host does not say how it merged (GitHub), from Git: a merge commit has two parents; otherwise the request
// was rebased when the base's last commits carry its commits' subjects in order, else squashed.
import { backportCommits, type CherryPick, type CommitRef, type MergedRequestShape, type Result } from '@kestrel/release-lines';
import type { MergedRequest } from '../pull-requests/merged.ts';
import { isInHistory, type RepoGit } from './git.ts';

/** How many of the line's own commits are compared by patch-id. */
export const LINE_PATCHES_MAX = 2_000;

const refuse = (reason: string): Result<never> => ({ ok: false, reason });

/** The commits ending at `sha` along first parents, newest first, with their parent counts and subjects. */
async function firstParents(git: RepoGit, sha: string, count: number): Promise<(CommitRef & { subject: string })[]> {
  const out = await git(['log', '--first-parent', `-n${count}`, '--format=%H %P%x1f%s', sha, '--']);
  return out.split('\n').filter(Boolean).map((line) => {
    const [ids = '', subject = ''] = line.split('\x1f');
    const [commit = '', ...parents] = ids.trim().split(' ');
    return { sha: commit, parents: parents.length, subject };
  });
}

async function parentCount(git: RepoGit, sha: string): Promise<number> {
  return (await git(['rev-list', '--parents', '-n1', sha])).trim().split(' ').length - 1;
}

const hasCommit = async (git: RepoGit, sha: string): Promise<boolean> => (await git(['cat-file', '-t', sha], { allowFail: true })).trim() === 'commit';

/**
 * Whether the request's own commits (oldest first) have the same patches as `onBase`, in order; null when its commits
 * are not in the checkout even after fetching the host's ref for the request (GitHub's `pull/<n>/head`).
 */
async function samePatches(git: RepoGit, req: MergedRequest, onBase: readonly string[]): Promise<boolean | null> {
  const own = req.commits.map((c) => c.sha);
  if (!(await Promise.all(own.map((sha) => hasCommit(git, sha)))).every(Boolean)) {
    if (req.host === 'github') await git(['fetch', '--quiet', '--no-tags', 'origin', `refs/pull/${req.number}/head`], { allowFail: true });
    if (!(await Promise.all(own.map((sha) => hasCommit(git, sha)))).every(Boolean)) return null;
  }
  for (const [i, sha] of own.entries()) {
    const [a, b] = await Promise.all([pickedPatchId(git, sha, null), pickedPatchId(git, onBase[i]!, null)]);
    if (!a || a !== b) return false;
  }
  return true;
}

/** Whether `mergeSha`'s patch is the request's whole change, from its first commit's parent to its last commit. */
async function squashedWhole(git: RepoGit, req: MergedRequest, mergeSha: string): Promise<boolean> {
  const first = req.commits[0]?.sha;
  const last = req.commits.at(-1)?.sha;
  if (!first || !last) return false;
  const whole = (await patchIdsOf(git, await git(['diff', '--no-color', '--no-ext-diff', `${first}^`, last])))[0];
  const squashed = await pickedPatchId(git, mergeSha, null);
  return !!whole && whole === squashed;
}

/** The request's shape for the library: what the host said, and what Git says where the host is silent. */
export async function shapeOf(git: RepoGit, req: MergedRequest): Promise<Result<MergedRequestShape>> {
  const mergeSha = req.mergeSha;
  if (!mergeSha) return refuse('The host did not give the request\'s merge commit, so there is nothing to cherry-pick. Check that the request is merged.');
  if (req.method === 'merge' || req.method === 'squash') return { ok: true, value: { method: req.method, mergeSha } };
  if (req.method === 'fast-forward') {
    const requestCommits = await Promise.all(req.commits.map(async (c) => ({ sha: c.sha, parents: c.parents ?? (await parentCount(git, c.sha)) })));
    return { ok: true, value: { method: 'fast-forward', mergeSha, requestCommits } };
  }
  if ((await parentCount(git, mergeSha)) > 1) return { ok: true, value: { method: 'merge', mergeSha } };
  const count = req.commits.length;
  if (count > 1) {
    const baseHistory = await firstParents(git, mergeSha, count);
    const subjects = baseHistory.map((c) => c.subject).reverse();
    if (subjects.length === count && subjects.every((s, i) => s === req.commits[i]!.subject)) {
      // Subjects repeat and can be edited, so they only suggest a rebase (review round 1, finding 3): it is one only
      // when each of the request's own commits has the patch of the base commit in its place. Otherwise it was
      // squashed. With the request's commits not to be had, Kestrel cannot tell, and refuses rather than guess.
      const proof = await samePatches(git, req, baseHistory.map((c) => c.sha).reverse());
      if (proof === null) return refuse(`Kestrel cannot tell whether ${req.host === 'github' ? '#' : '!'}${req.number} was rebased or squashed onto its base: its own commits are not in this checkout. Backport it by hand.`);
      if (proof) return { ok: true, value: { method: 'rebase', mergeSha, commitCount: count, baseHistory: baseHistory.map(({ sha, parents }) => ({ sha, parents })) } };
      // Patch ids also cover unchanged context, so a clean rebase next to another change can differ (round 2, finding
      // 12): a squash is taken only when the merge commit's patch is the request's whole change, else it is refused.
      if (!(await squashedWhole(git, req, mergeSha))) return refuse(`Kestrel cannot tell whether ${req.host === 'github' ? '#' : '!'}${req.number} was rebased or squashed onto its base: its commits' patches differ from the base's. Backport it by hand.`);
    }
  }
  return { ok: true, value: { method: 'squash', mergeSha } };
}

/** The commits a backport of `req` cherry-picks, oldest first, or why they cannot be worked out. */
export async function cherryPickFor(git: RepoGit, req: MergedRequest): Promise<Result<CherryPick>> {
  const shape = await shapeOf(git, req);
  return shape.ok ? backportCommits(shape.value) : shape;
}

const patchIdsOf = async (git: RepoGit, patch: string): Promise<string[]> =>
  (await git(['patch-id', '--stable'], { input: patch })).split('\n').filter(Boolean).map((line) => line.split(' ')[0]!);

/** The patch-id of one commit as `pick` would apply it. Null for an empty change. */
async function pickedPatchId(git: RepoGit, sha: string, mainline: 1 | null): Promise<string | null> {
  const patch = mainline ? await git(['diff', '--no-color', '--no-ext-diff', `${sha}^1`, sha]) : await git(['show', '--no-color', '--no-ext-diff', '--format=', '-p', sha]);
  return (await patchIdsOf(git, patch))[0] ?? null;
}

/**
 * Whether every commit of `pick` is on the line already (release-lines-plan.md, B.4 step 1): in the line's history,
 * or with the same patch-id as one of the line's own commits (a cherry-pick, `-x` or not).
 */
export async function pickedOnLine(git: RepoGit, pick: CherryPick, lineRef: string, developRef: string, lineIds?: () => Promise<ReadonlySet<string>>): Promise<boolean> {
  const ids = lineIds ?? memo(() => linePatchIds(git, lineRef, developRef));
  for (const sha of pick.commits) {
    // A merge picked with `-m 1` is on the line when the line has the merge itself; otherwise by its first-parent patch.
    if (await isInHistory(git, sha, lineRef)) continue;
    const id = await pickedPatchId(git, sha, pick.mainline);
    if (!id || !(await ids()).has(id)) return false;
  }
  return true;
}

/** The patch-ids of the line's own commits (those not on develop), at most `LINE_PATCHES_MAX`. */
export async function linePatchIds(git: RepoGit, lineRef: string, developRef: string): Promise<ReadonlySet<string>> {
  return new Set(await patchIdsOf(git, await git(['log', '-p', '--no-merges', '--no-color', '--no-ext-diff', `-n${LINE_PATCHES_MAX}`, `${developRef}..${lineRef}`, '--'])));
}

/** `make` run once, on first use. */
export function memo<T>(make: () => Promise<T>): () => Promise<T> {
  let made: Promise<T> | null = null;
  return () => (made ??= make());
}
