// Findings left undecided when the work they are about is merged (Matt, 2026-12-24): nobody is asked about them any
// more, wherever the merge was made. The computer that holds the session closes them on its record, as Carry on or Done
// would, so they leave on every device. They stay in the conversation.
// Closing needs proof: the commit the reviewer read (`RoundFindings.reviewed`, reviewed-commit.ts) is in the merged request's own history.
// A branch name or a time cannot say that: a session has requests of earlier branches, and commits not pushed yet. So
// a card stays when its commit is not known (an older card, or uncommitted work), when the request was rebased, when
// it was made after the merge, and when the user restored it (`ReviewEnd.reopened`).
import type { PullRequestLookup, Sourced } from '@kestrel/agent-contract/core';
import { latestReviewCards } from '@kestrel/agent-contract/reviews';
import type { ReviewCards } from '@kestrel/agent-contract/sessions';
import { BASE_FETCH_TIMEOUT_MS, runGitFetch, type FetchRunner } from '../base-refresh.ts';
import { git } from '../repository/git-run.ts';
import { isAncestor } from '../git.ts';

/** A merged request: the last commit of its branch, and when it was merged (ms since the epoch). */
export interface MergedRequest {
  head: string;
  mergedAt: number;
}

const SHA = /^[0-9a-f]{40,64}$/i;

/** The session's merged requests, where the host says what was merged and when. Pure. */
export function mergedRequests(lookup: Sourced<PullRequestLookup>): MergedRequest[] {
  if (lookup.state !== 'ready') return [];
  return lookup.value.pullRequests.flatMap((p) => (p.state === 'merged' && p.mergedAt !== undefined && p.headSha && SHA.test(p.headSha) ? [{ head: p.headSha, mergedAt: p.mergedAt }] : []));
}

/**
 * Whether a card was made after the merge, as exactly as the host dates it. GitHub gives whole seconds: a card from that
 * same second may be from either side, and counts as before, since the commit it is about is known to be merged.
 */
const madeAfter = (madeAt: number, mergedAt: number): boolean => madeAt > (mergedAt % 1000 === 0 ? mergedAt + 999 : mergedAt);

/** How long a merged commit that could not be fetched is left before it is asked for again: twice as long after each failure, up to the longest. */
const FETCH_AGAIN_MS = 5 * 60_000;
const FETCH_AGAIN_MAX_MS = 60 * 60_000;

/** Whether a merged request contains a commit; `againIn` when its merged commit could not be fetched: ask again after that many ms. */
export type Contained = boolean | { againIn: number };

/** Says whether a commit is in a merged request's history, bringing the merged commit in when it was pushed from elsewhere. */
export class MergedHistory {
  /** The merged commits that could not be fetched: how often in a row, and when to ask again. */
  private readonly failed = new Map<string, { times: number; nextAt: number }>();

  constructor(private readonly fetch: FetchRunner = runGitFetch, private readonly now: () => number = Date.now) {}

  async contains(repo: string, commit: string, head: string): Promise<Contained> {
    if (!SHA.test(commit) || !SHA.test(head)) return false;
    if (!(await this.has(repo, head))) {
      const againIn = await this.bring(repo, head);
      if (againIn > 0) return { againIn };
    }
    return isAncestor(repo, commit, head);
  }

  private async has(repo: string, sha: string): Promise<boolean> {
    return (await git(repo, ['rev-parse', '--verify', '--quiet', `${sha}^{commit}`], { allowFail: true })).trim() !== '';
  }

  /** Fetched by its id, writing no ref. 0 once it is here, else how long to wait before asking again: a failure is not an answer. */
  private async bring(repo: string, sha: string): Promise<number> {
    const key = `${repo}\n${sha}`;
    const before = this.failed.get(key);
    if (before && this.now() < before.nextAt) return before.nextAt - this.now();
    try {
      await this.fetch(repo, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', 'origin', sha], BASE_FETCH_TIMEOUT_MS);
    } catch {
      // Offline, signed out or slow: said by the wait below.
    }
    if (await this.has(repo, sha)) {
      this.failed.delete(key);
      return 0;
    }
    const times = (before?.times ?? 0) + 1;
    const wait = Math.min(FETCH_AGAIN_MS * 2 ** (times - 1), FETCH_AGAIN_MAX_MS);
    this.failed.set(key, { times, nextAt: this.now() + wait });
    return wait;
  }
}

export interface MergedFindingsHost {
  /** The session's review cards, as they are now. */
  cards(sessionId: string): ReviewCards;
  /** Whether `commit` is in the history of the merged commit `head`. */
  contains(commit: string, head: string): Promise<Contained>;
  closeEnd(sessionId: string, cardId: string): Promise<unknown>;
  closeRound(sessionId: string, cardId: string): Promise<unknown>;
}

/** A reviewer's latest card while it waits on the user, with the commit it is about and when it was made. */
interface Waiting {
  cardId: string;
  isEnd: boolean;
  reviewed: string;
  madeAt: number;
}

/** The cards a merge may close, as they are now. Pure. */
function waitingCards(cards: ReviewCards): Waiting[] {
  return [...latestReviewCards(Object.values(cards)).values()].flatMap((card) => {
    const { reviewEnd: end, roundFindings: own } = card;
    const waits = end ? end.state === 'open' && !end.reopened : !!own && !own.closed && !own.submitted;
    const made = end ? (end.card ? cards[end.card] : undefined) : card;
    const reviewed = made?.roundFindings?.reviewed;
    return card.id && waits && made?.at !== undefined && reviewed ? [{ cardId: card.id, isEnd: !!end, reviewed, madeAt: made.at }] : [];
  });
}

const isSame = (a: Waiting, b: Waiting): boolean => a.cardId === b.cardId && a.isEnd === b.isEnd && a.reviewed === b.reviewed && a.madeAt === b.madeAt;

/**
 * Close each reviewer's latest card when one of `merged` contains the commit it is about. Resolves with how many ms to
 * wait before trying again when a card's answer is still owed (a merged commit could not be fetched).
 */
export async function closeMergedFindings(host: MergedFindingsHost, sessionId: string, merged: readonly MergedRequest[]): Promise<number | undefined> {
  const waits: number[] = [];
  for (const card of waitingCards(host.cards(sessionId))) {
    const owed: number[] = [];
    let isMerged = false;
    for (const request of merged) {
      if (madeAfter(card.madeAt, request.mergedAt)) continue;
      const contained = await host.contains(card.reviewed, request.head);
      if (typeof contained === 'object') owed.push(contained.againIn);
      isMerged = contained === true;
      if (isMerged) break;
    }
    if (!isMerged) {
      waits.push(...owed);
      continue;
    }
    // The user may have closed or restored the card, or another round taken its place, while git was asked. Nothing is
    // awaited between this look and the close.
    if (!waitingCards(host.cards(sessionId)).some((now) => isSame(now, card))) continue;
    await (card.isEnd ? host.closeEnd(sessionId, card.cardId) : host.closeRound(sessionId, card.cardId));
  }
  return waits.length ? Math.min(...waits) : undefined;
}
