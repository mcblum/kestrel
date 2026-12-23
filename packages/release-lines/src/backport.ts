// Backports: the branch a backport or release cut is made on, and which commits of a merged request are cherry-picked
// onto a release line. The commits follow from how the request was merged. Git and the host are read by the caller;
// this decides from what they said. Pure.

import { refNameProblem } from './ref-name.ts';
import { versionTextProblem } from './version-text.ts';
import { accept, refuse, type Result } from './result.ts';

/** The most commits one backport cherry-picks. */
export const BACKPORT_COMMITS_MAX = 250;
const SHA = /^[0-9a-f]{7,64}$/;

/** How a request landed on its base branch, with what the caller read of it. */
export type MergedRequestShape =
  /** A merge commit: picked against its first parent. */
  | { readonly method: 'merge'; readonly mergeSha: string }
  /** One squashed commit. */
  | { readonly method: 'squash'; readonly mergeSha: string }
  /** The request's commits rebased onto the base: the last `commitCount` first-parent commits ending at `mergeSha`, newest first. */
  | { readonly method: 'rebase'; readonly mergeSha: string; readonly commitCount: number; readonly baseHistory: readonly CommitRef[] }
  /** A fast-forward: the request's own commits, oldest first, are the same commits on the base. */
  | { readonly method: 'fast-forward'; readonly mergeSha: string; readonly requestCommits: readonly CommitRef[] };

/** A commit and how many parents it has: a merge (2 or more) cannot be cherry-picked in a list without a mainline. */
export interface CommitRef {
  readonly sha: string;
  readonly parents: number;
}

export interface CherryPick {
  /** Oldest first, as `git cherry-pick -x` takes them. */
  readonly commits: readonly string[];
  /** `-m 1` for a merge commit; null otherwise. */
  readonly mainline: 1 | null;
}

const tooMany = (n: number): string => `The request has ${n} commits, more than the ${BACKPORT_COMMITS_MAX} a backport cherry-picks. Backport it by hand.`;

const isCommitRef = (c: unknown): c is CommitRef => typeof c === 'object' && c !== null && typeof (c as CommitRef).sha === 'string' && SHA.test((c as CommitRef).sha) && Number.isSafeInteger((c as CommitRef).parents) && (c as CommitRef).parents >= 1;

function entryProblem(c: unknown, at: number): string {
  if (typeof c !== 'object' || c === null || Array.isArray(c)) return `Commit ${at + 1} of the request is missing from what the host gave, so its commits cannot be cherry-picked.`;
  const { sha } = c as Partial<CommitRef>;
  if (typeof sha !== 'string') return `The id of commit ${at + 1} of the request is not a commit id (it is not text), so its commits cannot be cherry-picked.`;
  if (!SHA.test(sha)) return `${JSON.stringify(sha.slice(0, 80))} is not a commit id, so the request's commits cannot be cherry-picked.`;
  return 'The request\'s commits came without their parents, so Kestrel cannot tell whether they can be cherry-picked one by one.';
}

function checkedCommits(commits: readonly unknown[]): Result<readonly string[]> {
  if (commits.length > BACKPORT_COMMITS_MAX) return refuse(tooMany(commits.length));
  const bad = commits.findIndex(c => !isCommitRef(c));
  if (bad !== -1) return refuse(entryProblem(commits[bad], bad));
  const refs = commits as readonly CommitRef[];
  const merge = refs.find(c => c.parents > 1);
  if (merge) return refuse(`The request's commits include a merge commit (${merge.sha.slice(0, 12)}), which cannot be cherry-picked in a list. Backport it by hand.`);
  const shas = refs.map(c => c.sha);
  if (new Set(shas).size !== shas.length) return refuse('The request lists a commit twice, so its commits cannot be cherry-picked in order.');
  return accept(shas);
}

/** The commits to cherry-pick for a merged request, oldest first, or why they cannot be worked out. */
export function backportCommits(shape: MergedRequestShape): Result<CherryPick> {
  if (typeof shape?.mergeSha !== 'string' || !SHA.test(shape.mergeSha)) return refuse('The host did not give the request\'s merge commit, so there is nothing to cherry-pick. Check that the request is merged.');
  switch (shape.method) {
    case 'merge':
      return accept({ commits: [shape.mergeSha], mainline: 1 });
    case 'squash':
      return accept({ commits: [shape.mergeSha], mainline: null });
    case 'rebase': {
      const { commitCount, baseHistory } = shape;
      if (!Number.isSafeInteger(commitCount) || commitCount < 1) return refuse('The host gave no commit count for the rebased request, so its commits cannot be found on the base.');
      if (commitCount > BACKPORT_COMMITS_MAX) return refuse(tooMany(commitCount));
      if (!Array.isArray(baseHistory)) return refuse('The base branch\'s history did not come as a list of commits, so the request\'s rebased commits cannot be found. Fetch the base branch and try again.');
      if (baseHistory[0]?.sha !== shape.mergeSha) return refuse('The base branch\'s history does not start at the request\'s merge commit, so its rebased commits cannot be found. Fetch the base branch and try again.');
      if (baseHistory.length < commitCount) return refuse(`The base branch's history has fewer than the request's ${commitCount} commits. Fetch more of the base branch and try again.`);
      const picked = checkedCommits(baseHistory.slice(0, commitCount).reverse());
      return picked.ok ? accept({ commits: picked.value, mainline: null }) : picked;
    }
    case 'fast-forward': {
      if (!Array.isArray(shape.requestCommits)) return refuse('The host did not list the request\'s commits, so there is nothing to cherry-pick.');
      if (!shape.requestCommits.length) return refuse('The host listed no commits for the request, so there is nothing to cherry-pick.');
      const picked = checkedCommits(shape.requestCommits);
      if (!picked.ok) return picked;
      if (picked.value.at(-1) !== shape.mergeSha) return refuse('The request\'s commits do not end at the commit it was merged as, so it was not a fast-forward. Check how the request was merged.');
      return accept({ commits: picked.value, mainline: null });
    }
    default:
      return refuse('Kestrel cannot tell how the request was merged (merge commit, squash, rebase or fast-forward), so it cannot choose the commits to cherry-pick.');
  }
}

const backportName = (number: number, lineBranchName: string): string => `backport/${number}-to-${lineBranchName.replaceAll('/', '-')}`;

/** Why no backport of request `number` to `lineBranchName` can be named, or null when it can. */
export function backportBranchProblem(number: number, lineBranchName: string): string | null {
  if (!Number.isSafeInteger(number) || number < 1) return 'A backport needs the request number of a merged request.';
  if (typeof lineBranchName !== 'string' || !lineBranchName) return 'A backport needs the release line\'s branch.';
  const problem = refNameProblem(lineBranchName);
  if (problem) return problem;
  const made = refNameProblem(backportName(number, lineBranchName));
  return made ? `A backport to ${lineBranchName.slice(0, 80)} cannot be named: ${made}` : null;
}

/** The branch a backport of request `number` to `lineBranchName` is made on: `backport/123-to-release-0.4`. */
export function backportBranch(number: number, lineBranchName: string): string {
  const problem = backportBranchProblem(number, lineBranchName);
  if (problem) throw new Error(problem);
  return backportName(number, lineBranchName);
}

/**
 * `version` as the last part of a branch name: each character git refuses there (and "/", which would start another
 * part) becomes "-". The version itself is never changed; only the name of the branch its cut is made on.
 */
function branchPart(version: string): string {
  return version.replace(/[\x00-\x20\x7f~^:?*[\\/]/g, '-').replaceAll('@{', '--').replace(/\.(?=\.)/g, '-').replace(/^\.|\.$/g, '-').replace(/\.lock$/, '-lock');
}

/** The branch a release cut of `version` is made on: `release-cut/0.4.10`. */
export function cutBranch(version: string): string {
  const problem = cutBranchProblem(version);
  if (problem) throw new Error(problem);
  return `release-cut/${branchPart(version)}`;
}

/** Why `version` cannot be cut on a branch of its own (not a version, or too long to name one), or null when it can. */
export function cutBranchProblem(version: string): string | null {
  const text = versionTextProblem(version);
  if (text) return text;
  const problem = refNameProblem(`release-cut/${branchPart(version)}`);
  return problem ? `${version.slice(0, 80)} cannot name a release-cut branch: ${problem} Choose another version.` : null;
}
