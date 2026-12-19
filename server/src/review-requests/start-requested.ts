// The Start review button of a request the user was asked to review, for the window's route and a phone of
// the account alike (kestrel-connect.md, "Actions"): one function, so both restore the request, mark it read
// and start (or give back) its review the same way, with the same refusals.
import type { Session } from '@kestrel/agent-contract/model';
import { Refused } from '@kestrel/agent-contract/refused';
import type { ReviewRequest } from '@kestrel/agent-contract/shared/review-requests';
import type { StartReviewOptions } from './start.ts';
import type { ReviewRequestStore } from './store.ts';

export async function startRequestedReview(store: Pick<ReviewRequestStore, 'view' | 'dismiss' | 'markSeen'>, startReview: (request: ReviewRequest, opts: StartReviewOptions) => Promise<Session>, key: string, opts: StartReviewOptions = {}): Promise<Session> {
  const held = store.view();
  // Starting a review of a dismissed request restores it: it waits on the user again. One set aside as
  // already approved comes back by itself once its review session exists.
  const request = [...held.requests, ...held.approved, ...held.dismissed].find((r) => r.key === key);
  if (!request) throw new Refused('This review is no longer waiting on you: it was reviewed, merged, closed, or the request was taken back.');
  store.dismiss([key], false);
  store.markSeen([key], true);
  return startReview(request, opts);
}

/** Prepare one checkout at a time, continuing with the other requests if one fails. */
export async function startSelectedReviews(keys: readonly string[], start: (key: string) => Promise<Session>) {
  const started: string[] = [];
  const failed: { key: string; reason: string }[] = [];
  for (const key of keys) {
    try {
      await start(key);
      started.push(key);
    } catch (error) {
      failed.push({ key, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return { started, failed };
}
