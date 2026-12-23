// A merged request as a backport needs it (release-lines-plan.md, B.4 step 2): its merge commit, how the host merged it
// and its own commits. GitHub: `gh pr view <n> --json …,commits`; gh does not say how a request was merged, so the
// method is decided from Git (release-lines/merged-shape.ts). GitLab: `glab mr view <n>` says it (a merge commit, else a
// squash commit, else a fast-forward), and `glab api …/merge_requests/<n>/commits` lists its commits with their parents.
// The host saying there is no such request is `null`, apart from failing to ask. Runners are injected: tests reach no host.
// **Unverified against a live host:** the `commits` field of gh and the commits endpoint's paging past 100 commits.
import type { PullRequestState } from '@kestrel/agent-contract/core';
import type { HostKind } from '@kestrel/agent-contract/core';
import { ready, reasonOf, unavailable, type Sourced } from '@kestrel/agent-contract/core';
import { mapGhView, mapGlabView } from './by-number.ts';
import { execRunner, ghFailureReason, GH_FIELDS } from './github.ts';
import { glabFailureReason } from './glab.ts';
import type { CommandRunner } from './types.ts';

/** How a request reached its base, as the host says; null when the host does not say (GitHub). */
export type HostMergeMethod = 'merge' | 'squash' | 'fast-forward';

export interface MergedCommit {
  sha: string;
  subject: string;
  /** How many parents it has, where the host says; null otherwise. */
  parents: number | null;
}

export interface MergedRequest {
  host: HostKind;
  number: number;
  title: string;
  url: string;
  state: PullRequestState;
  baseBranch: string | null;
  /** The commit the merge put on the base branch; null until merged. */
  mergeSha: string | null;
  method: HostMergeMethod | null;
  /** The request's own commits, oldest first. */
  commits: MergedCommit[];
}

export interface MergedRequestProvider {
  mergedRequest(repoPath: string, number: number): Promise<Sourced<MergedRequest | null>>;
}

/** Long enough for a request with many commits, paged. */
const MERGED_TIMEOUT_MS = 30_000;
const GH_NOT_FOUND = /could not resolve to a pull ?request|no pull requests? found/i;
const GLAB_NOT_FOUND = /\b404\b/;

type Fields = Record<string, unknown>;
const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const stderrOf = (error: unknown): string => text((error as { stderr?: unknown } | null)?.stderr);

/** `gh pr view --json …,commits` as a merged request. Throws when it is not a pull request. Pure. */
export function mapGhMerged(json: string): MergedRequest {
  const pr = mapGhView(json);
  const parsed = JSON.parse(json) as Fields;
  const commits = (Array.isArray(parsed.commits) ? parsed.commits : []).filter(isObject).map((c) => ({ sha: text(c.oid), subject: text(c.messageHeadline), parents: null }));
  return { host: 'github', number: pr.number, title: pr.title, url: pr.url, state: pr.state, baseBranch: pr.baseBranch ?? null, mergeSha: pr.state === 'merged' ? (pr.mergeSha ?? null) : null, method: null, commits };
}

/** `glab mr view --output json` and the request's commits (newest first, as the API lists them) as a merged request. Pure. */
export function mapGlabMerged(view: Fields, commitList: readonly unknown[]): MergedRequest {
  const pr = mapGlabView(JSON.stringify(view));
  const method: HostMergeMethod = text(view.merge_commit_sha) ? 'merge' : text(view.squash_commit_sha) ? 'squash' : 'fast-forward';
  const commits = commitList.filter(isObject).map((c) => ({ sha: text(c.id), subject: text(c.title), parents: Array.isArray(c.parent_ids) ? c.parent_ids.length : null })).reverse();
  return { host: 'gitlab', number: pr.number, title: pr.title, url: pr.url, state: pr.state, baseBranch: pr.baseBranch ?? null, mergeSha: pr.state === 'merged' ? (pr.mergeSha ?? null) : null, method: pr.state === 'merged' ? method : null, commits };
}

async function asked<T>(work: () => Promise<T>, notFound: RegExp, failureReason: (error: unknown) => string): Promise<Sourced<T | null>> {
  try {
    return ready(await work());
  } catch (error) {
    if (notFound.test(stderrOf(error))) return ready(null);
    if (error instanceof SyntaxError || (error instanceof Error && /did not answer/.test(error.message))) return unavailable(`The host gave an answer Kestrel cannot read: ${reasonOf(error)}`);
    return unavailable(failureReason(error));
  }
}

export function githubMerged(run: CommandRunner = execRunner): MergedRequestProvider {
  return {
    mergedRequest: (repoPath, number) =>
      asked(async () => mapGhMerged((await run('gh', ['pr', 'view', String(number), '--json', `${GH_FIELDS},commits`], { cwd: repoPath, timeoutMs: MERGED_TIMEOUT_MS })).stdout), GH_NOT_FOUND, ghFailureReason),
  };
}

export function gitlabMerged(run: CommandRunner = execRunner): MergedRequestProvider {
  return {
    mergedRequest: (repoPath, number) =>
      asked(async () => {
        const view: unknown = JSON.parse((await run('glab', ['mr', 'view', String(number), '--output', 'json'], { cwd: repoPath, timeoutMs: MERGED_TIMEOUT_MS })).stdout);
        if (!isObject(view)) throw new Error('glab did not answer with a merge request');
        const listed: unknown = JSON.parse((await run('glab', ['api', '--paginate', `projects/:id/merge_requests/${number}/commits?per_page=100`], { cwd: repoPath, timeoutMs: MERGED_TIMEOUT_MS })).stdout);
        if (!Array.isArray(listed)) throw new Error('glab did not answer with the merge request\'s commits');
        return mapGlabMerged(view, listed);
      }, GLAB_NOT_FOUND, (error) => glabFailureReason(error)),
  };
}
