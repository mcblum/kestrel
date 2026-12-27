// A proposal's pull request merged once the host says it is ready (docs/designs/knowledge.md, section 7; Matt,
// 2026-12-17: accepting the card is "open a PR and merge"). Merged through the Merge dialog's own host calls
// (pull-requests/merge.ts), never forced: what the host requires (checks, a review) still holds, and a request
// it will not merge is left open on the host, with the host's reason.
import { originUrl } from '../git.ts';
import { resolveProvider } from '../pull-requests/choose.ts';
import { execRunner, githubCommands } from '../pull-requests/github.ts';
import { gitlabCommands } from '../pull-requests/gitlab.ts';
import { sharedGlabSignIn } from '../pull-requests/glab.ts';
import { performMerge, readMergeOffer, type MergeContext, type MergeOffer } from '../pull-requests/merge.ts';
import type { CommandRunner } from '../pull-requests/types.ts';
import { repositoryWebUrl } from '../repository-url.ts';
import { pullRequestStatus, type PullRequest } from '@kestrel/agent-contract/core';
import { Refused } from '../workspace.ts';
import type { OpenedProposal } from './propose.ts';

/** How long a new request's checks are waited for before it is left open on the host. */
export const MERGE_WAIT_MS = 20 * 60_000;
/** How often the host is asked meanwhile. */
export const MERGE_POLL_MS = 15_000;

/** What the user approved: the request is merged only while it is this commit, into this branch. */
export type Approved = Pick<OpenedProposal, 'commit' | 'base'>;

/** Somebody merged the request, but not as the user approved it, or the host does not say what was merged. */
export class MergedOtherwise extends Refused {
  constructor() {
    super('it was merged on the host, but not as you approved it: its commit or its target branch is another, or could not be read.');
  }
}

export interface MergeSteps {
  /** The request as the host says it now. */
  read(): Promise<MergeOffer>;
  /** Merge it at the commit read, with the method given. */
  merge(offer: MergeOffer, method: string): Promise<void>;
  now(): number;
  sleep(ms: number): Promise<void>;
}

const isApproved = (pr: PullRequest, approved: Approved): boolean => pr.headSha === approved.commit && pr.baseBranch === approved.base;

/** Whether the request is merged, as the user approved it; throws `MergedOtherwise` when it is merged and not that. */
function mergedAsApproved(pr: PullRequest, approved: Approved): boolean {
  if (pr.state !== 'merged') return false;
  if (!isApproved(pr, approved)) throw new MergedOtherwise();
  return true;
}

/**
 * Waits while the host is still working the request out (checks running, mergeability not yet known), at most
 * `waitMs`, then merges it with the host's first allowed method. Resolves once it is merged (by this or by someone
 * else) as approved; throws `MergedOtherwise` when somebody merged it changed, and a `Refused` saying why it was left open.
 */
export async function mergeWhenReady(steps: MergeSteps, approved: Approved, waitMs = MERGE_WAIT_MS, pollMs = MERGE_POLL_MS): Promise<void> {
  const deadline = steps.now() + waitMs;
  for (;;) {
    const offer = await steps.read();
    const { pr } = offer;
    const status = pullRequestStatus(pr);
    if (mergedAsApproved(pr, approved)) return;
    if (!isApproved(pr, approved)) throw new Refused('it is no longer what you approved: its commit or its target branch changed. It is open there.');
    if (status.tone === 'green') {
      const method = offer.methods[0];
      if (!method) throw new Refused('the host allows no merge method for the knowledge base.');
      try {
        await steps.merge(offer, method.id);
      } catch (error) {
        // Somebody may have merged it since it was read, or the merge went through and its answer was lost.
        const now = await steps.read().catch(() => null);
        if (!now || !mergedAsApproved(now.pr, approved)) throw error;
      }
      return;
    }
    // Only what settles by itself is waited for; anything else (a review, failed checks, conflicts) is the host's to say.
    const settling = pr.state === 'open' && (pr.checks === 'running' || status.label === 'Open');
    const left = deadline - steps.now();
    if (!settling) throw new Refused(`the host says “${status.label}”. It is open there.`);
    if (left <= 0) throw new Refused(`the host had not said it was ready after ${Math.round(waitMs / 60_000)} minutes. It is open there.`);
    await steps.sleep(Math.min(pollMs, left));
  }
}

/** The request's number, from the address the host gave when it was opened. */
export function requestNumber(url: string): number | null {
  const match = /\/(?:pull|pulls|merge_requests)\/(\d+)(?:[/?#]|$)/.exec(url);
  return match ? Number(match[1]) : null;
}

const COMMANDS = { github: githubCommands, gitlab: gitlabCommands } as const;

/** Merge the proposal's request `url`, from branch `branch` of the knowledge base at `repo`, once it is ready. Throws a `Refused`. */
export async function mergeProposal(repo: string, branch: string, { url, ...approved }: OpenedProposal, run: CommandRunner = execRunner): Promise<void> {
  const number = requestNumber(url);
  if (number === null) throw new Refused('Kestrel could not tell the request’s number from its address. It is open there.');
  const origin = await originUrl(repo);
  const choice = await resolveProvider(origin, sharedGlabSignIn);
  if (choice.kind === 'none') throw new Refused(`${choice.reason}. It is open there.`);
  const web = repositoryWebUrl(origin);
  if (!web) throw new Refused('the knowledge base’s remote has no web address. It is open there.');
  const address = new URL(web);
  const ctx: MergeContext = { cwd: repo, host: choice.kind, hostname: address.hostname, repository: decodeURIComponent(address.pathname.slice(1)), branch };
  try {
    await mergeWhenReady({
      read: () => readMergeOffer(ctx, number, run),
      merge: async (_offer, method) => void (await performMerge(ctx, number, { sha: approved.commit, base: approved.base, method }, run)),
      now: () => Date.now(),
      sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    }, approved);
  } catch (error) {
    if (error instanceof Refused) throw error;
    throw new Refused(`${COMMANDS[choice.kind].failureReason(error)} See the request there.`);
  }
}
