import { useState } from 'react';
import { useAskAgain } from './components/details/sources.ts';
import { accountStorageKey } from './account-storage.ts';
// A review of a session's work by the Review role's agent (server: shared/worktree-guests.ts,
// delegation.ts `startReview`): where it stands, held once in the app store per session, and
// starting one. "Don't ask again for this session" is remembered in this browser.
import type { ReviewRequest } from '@kestrel/agent-contract/shared/review-requests';
import type { Review } from '@kestrel/server/worktree-guests';
import { ready, type Sourced } from '@kestrel/agent-contract/shared/sourced';
import { useResource } from './data/resources.ts';
import type { ModelPreset } from '@kestrel/agent-contract/shared/who-does-what';
import { currentRoute, openSession, pathFor } from './route.ts';
import { call, messageFor, putResource, reportRefusal } from './store.ts';
import { tabActions } from './tabsStore.ts';

const pathOf = (sessionId: string) => `/api/sessions/${encodeURIComponent(sessionId)}/review`;
/** Where a session's review stands, and who would review its work now (or why nobody can). */
export interface ReviewState {
  review: Review | null;
  reviewer: ModelPreset | null;
  reason: string;
}
const NOTHING: ReviewState = { review: null, reviewer: null, reason: '' };
const asState = (raw: unknown): Sourced<ReviewState> => ready({ ...NOTHING, ...(raw as Partial<ReviewState>) });

/** Where the session's review stands and who would review it; nothing until the server has answered. */
export function useReview(sessionId: string): ReviewState & { loading: boolean } {
  const [tick, setTick] = useState(0);
  useAskAgain(5000, setTick);
  const loaded = useResource(pathOf(sessionId), asState, String(tick), undefined, true).value;
  return loaded.state === 'ready' ? { ...loaded.value, loading: false } : { ...NOTHING, loading: loaded.state === 'loading', reason: loaded.state === 'loading' ? 'Checking reviewer availability…' : loaded.reason };
}

/** Start a review; throws with the server's reason when it cannot. */
export async function startReview(sessionId: string, comment = false): Promise<Review> {
  // `comment`: post how it ends to the session's pull request ("Open PR and start review").
  const { review } = await call<{ review: Review }>(pathOf(sessionId), { method: 'POST', body: JSON.stringify({ comment }) });
  putResource(pathOf(sessionId), ready({ review, reviewer: null, reason: 'Finish the current review before starting another.' }));
  return review;
}

const startingRequests = new Map<string, string>();

export const preparingReview = (sessionId: string) => [...startingRequests.values()].includes(sessionId);

/** Open the session immediately. The server starts it with this id or returns an existing review. */
export function startRequestedReview(target: { key: string } | { url: string }, newTab: boolean, autoPermissions?: boolean): void {
  const key = 'key' in target ? target.key : target.url;
  const pending = startingRequests.get(key);
  if (pending) return openSession(pending, newTab);
  const startId = crypto.randomUUID();
  const returnPath = pathFor(currentRoute().view);
  startingRequests.set(key, startId);
  tabActions.startSent(startId);
  openSession(startId, newTab);
  void call<{ id: string }>('/api/review-requests/start', {
    method: 'POST', body: JSON.stringify({ ...target, startId, autoPermissions }),
  }).then((session) => {
    if (session.id === startId) tabActions.startAnswered(startId);
    else tabActions.followStart(startId, session.id);
  }).catch((error: unknown) => {
    tabActions.reviewRefused(startId, returnPath);
    reportRefusal(messageFor(error));
  }).finally(() => startingRequests.delete(key));
}

export async function startSelectedReviews(requests: readonly ReviewRequest[], autoPermissions?: boolean): Promise<string[]> {
  try {
    const result = await call<{ started: string[]; failed: { key: string; reason: string }[] }>('/api/review-requests/start', {
      method: 'POST', body: JSON.stringify({ keys: requests.map(r => r.key), autoPermissions }),
    });
    if (result.failed.length) {
      const titles = new Map(requests.map(request => [request.key, request.title]));
      reportRefusal(result.failed.map(({ key, reason }) => `${titles.get(key) ?? key}: ${reason}`).join('\n'));
    }
    return result.started;
  } catch (error) {
    reportRefusal(messageFor(error));
    return [];
  }
}

const SKIPPED = accountStorageKey('kestrel.reviewSkipped');
const MAX_REMEMBERED = 200;

function skipped(): string[] {
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(SKIPPED) ?? '[]');
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Whether the user chose "Don't ask again for this session" here. */
export const reviewSkippedFor = (sessionId: string): boolean => skipped().includes(sessionId);

export function skipReviewFor(sessionId: string): void {
  try {
    window.localStorage.setItem(SKIPPED, JSON.stringify([...skipped().filter((id) => id !== sessionId), sessionId].slice(-MAX_REMEMBERED)));
  } catch {
    // Not remembered: it is asked again next time, which is the safe side.
  }
}

/** Start a role's part by hand, from what was typed in a session's message box (server: delegation.ts `startRole`). */
export const startRole = (sessionId: string, role: 'design' | 'build', brief: string): Promise<unknown> => call(`/api/sessions/${encodeURIComponent(sessionId)}/role`, { method: 'POST', body: JSON.stringify({ role, brief }) });
