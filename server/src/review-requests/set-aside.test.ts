// A request somebody else already approved, which the user started no review of, is set aside
// (`isSetAside`): out of the waiting list, held apart as `approved` and marked read for good; it is
// back by itself, read, when a review of it starts or the approval is withdrawn.
import { describe, expect, it } from 'vitest';
import { hasApproval, type OthersReviews } from '@kestrel/agent-contract/shared/others-said';
import { heldLists } from '../shared/connect-lists.ts';
import { reviewNotifyEvents, DEFAULT_NOTIFY } from '../shared/notifications.ts';
import { asReviewRequestsView, isSetAside, type ReviewRequest } from '@kestrel/agent-contract/shared/review-requests';
import { parseViewPath, viewPath } from '../shared/routes.ts';
import { ready } from '@kestrel/agent-contract/shared/sourced';
import type { ReviewArrivals } from './arrivals.ts';
import { trackReviewed, type ReviewedSources } from './reviewed.ts';
import { startRequestedReview } from './start-requested.ts';
import { ReviewRequestStore } from './store.ts';

const SATISFIED: OthersReviews = { approvedBy: ['dana', 'lee'], changesRequestedBy: [], satisfied: true };
const ONE_APPROVAL: OthersReviews = { approvedBy: ['dana'], changesRequestedBy: [], satisfied: false };
const APPROVED_AND_CHANGES: OthersReviews = { approvedBy: ['dana'], changesRequestedBy: ['tomas'], satisfied: false };
const CHANGES: OthersReviews = { approvedBy: [], changesRequestedBy: ['tomas'], satisfied: false };
const NOTHING: OthersReviews = { approvedBy: [], changesRequestedBy: [], satisfied: false };

const request = (number: number, others?: OthersReviews, projectId: string | null = null): ReviewRequest => ({
  key: `github.com/acme/app/${number}`,
  host: 'github',
  hostName: 'github.com',
  repository: 'acme/app',
  number,
  title: `Change ${number}`,
  author: 'sam',
  url: `https://github.com/acme/app/pull/${number}`,
  updatedAt: number,
  projectId,
  ...(others ? { others } : {}),
});
const numbers = (requests: readonly ReviewRequest[]) => requests.map((r) => r.number).sort();
/** A store that already knows its hosts, so a first answer is not only learned. */
const storeOf = () => new ReviewRequestStore({ arrivals: { known: [], quiet: [] } });

describe('the rule', () => {
  it('counts any approval of somebody else, or the host’s own satisfied', () => {
    expect(hasApproval(request(1, SATISFIED))).toBe(true);
    expect(hasApproval(request(1, ONE_APPROVAL))).toBe(true);
    expect(hasApproval(request(1, APPROVED_AND_CHANGES))).toBe(true);
    expect(hasApproval(request(1, CHANGES))).toBe(false);
    expect(hasApproval(request(1, NOTHING))).toBe(false);
    expect(hasApproval(request(1))).toBe(false); // the host was not asked: nothing is assumed
  });

  it('sets aside only a request no session reviews', () => {
    expect(isSetAside(request(1, ONE_APPROVAL), new Set())).toBe(true);
    expect(isSetAside(request(1, ONE_APPROVAL), new Set([request(1).key]))).toBe(false);
    expect(isSetAside(request(1, NOTHING), new Set())).toBe(false);
  });
});

describe('in the store', () => {
  it('holds an approved request apart: not waiting and not unread', () => {
    const store = storeOf();
    store.set('github.com', ready([request(1, NOTHING), request(2, ONE_APPROVAL), request(3, SATISFIED), request(4)]));
    const view = store.view();
    expect(numbers(view.requests)).toEqual([1, 4]);
    expect(numbers(view.approved)).toEqual([2, 3]);
    expect(view.unread).toEqual([request(1).key, request(4).key]);
  });

  it('sets a waiting request aside when an approval arrives, and it is no longer unread', () => {
    const store = storeOf();
    store.set('github.com', ready([request(1, NOTHING)]));
    expect(store.view().unread).toEqual([request(1).key]);
    store.set('github.com', ready([request(1, ONE_APPROVAL)]));
    expect(store.view().requests).toEqual([]);
    expect(numbers(store.view().approved)).toEqual([1]);
    expect(store.view().unread).toEqual([]);
  });

  it('marks one set aside read for good: it comes back read when the approval is withdrawn', () => {
    const saved: { seen: readonly string[] } = { seen: [] };
    const store = new ReviewRequestStore({ arrivals: { known: [], quiet: [] }, saveSeen: (keys) => (saved.seen = keys) });
    store.set('github.com', ready([request(1, ONE_APPROVAL), request(2, SATISFIED), request(3, NOTHING)]));
    expect(saved.seen).toEqual([request(1).key, request(2).key]);
    store.set('github.com', ready([request(1, NOTHING), request(2, NOTHING), request(3, NOTHING)]));
    expect(numbers(store.view().requests)).toEqual([1, 2, 3]);
    expect(store.view().approved).toEqual([]);
    expect(store.view().unread).toEqual([request(3).key]);
  });

  it('keeps a request with a review session waiting, and brings one back when a review of it starts', () => {
    const store = storeOf();
    store.setReviewed(new Set([request(1).key]));
    store.set('github.com', ready([request(1, SATISFIED), request(2, ONE_APPROVAL)]));
    expect(numbers(store.view().requests)).toEqual([1]);
    expect(numbers(store.view().approved)).toEqual([2]);
    store.setReviewed(new Set([request(1).key, request(2).key]));
    expect(numbers(store.view().requests)).toEqual([1, 2]);
    expect(store.view().approved).toEqual([]);
  });

  it('tells listeners only when the reviewed requests really changed', () => {
    const store = storeOf();
    store.set('github.com', ready([request(1, ONE_APPROVAL)]));
    let told = 0;
    store.onChange(() => told++);
    store.setReviewed(new Set());
    store.setReviewed(new Set(['github.com/acme/app/99'])); // no such request: the view is the same
    expect(told).toBe(0);
    store.setReviewed(new Set([request(1).key]));
    expect(told).toBe(1);
  });

  it('a dismissed request is dismissed, not set aside', () => {
    const store = storeOf();
    store.set('github.com', ready([request(1, ONE_APPROVAL)]));
    store.dismiss([request(1).key], true);
    expect(store.view().approved).toEqual([]);
    expect(numbers(store.view().dismissed)).toEqual([1]);
  });

  it('a request set aside is not announced, and neither is one that comes back', () => {
    const store = storeOf();
    store.set('github.com', ready([request(1, ONE_APPROVAL)]));
    expect(reviewNotifyEvents([], store.view(), DEFAULT_NOTIFY)).toEqual([]);
    store.set('github.com', ready([request(1, NOTHING)]));
    expect(reviewNotifyEvents([], store.view(), DEFAULT_NOTIFY)).toEqual([]);
  });
});

describe('across a restart', () => {
  it('one set aside before it is still read when the first answer afterwards has its approval withdrawn', () => {
    const saved: { arrivals: ReviewArrivals | null; seen: readonly string[] } = { arrivals: null, seen: [] };
    const options = { saveArrivals: (a: ReviewArrivals) => (saved.arrivals = a), saveSeen: (keys: readonly string[]) => (saved.seen = keys) };
    const before = new ReviewRequestStore({ arrivals: { known: [], quiet: [] }, ...options });
    before.set('github.com', ready([request(1, SATISFIED), request(2, ONE_APPROVAL), request(3, NOTHING)]));
    // Restarted from exactly what was saved; the host's first answer no longer has either approval.
    const after = new ReviewRequestStore({ arrivals: saved.arrivals, seen: saved.seen, ...options });
    after.set('github.com', ready([request(1, NOTHING), request(2, NOTHING), request(3, NOTHING)]));
    expect(numbers(after.view().requests)).toEqual([1, 2, 3]);
    expect(after.view().unread).toEqual([request(3).key]);
    expect(reviewNotifyEvents([], after.view(), DEFAULT_NOTIFY)).toEqual([]);
    // And nothing wakes them on a later answer.
    after.set('github.com', ready([request(1, NOTHING), request(2, NOTHING), request(3, NOTHING), request(4, NOTHING)]));
    expect(after.view().unread).toEqual([request(3).key, request(4).key]);
  });
});

describe('a marker from before requests were set aside', () => {
  it('is cleared when the request is set aside, so a review starting and the approval going leave it read', () => {
    const key = request(1).key;
    const saved: { arrivals: ReviewArrivals | null; seen: readonly string[] } = { arrivals: null, seen: [] };
    // As an earlier version left it: listed, and read because it arrived with every approval it needed.
    const store = new ReviewRequestStore({
      arrivals: { known: [key], quiet: [key], listed: { 'github.com': [key] } },
      seen: [key],
      saveArrivals: (a) => (saved.arrivals = a),
      saveSeen: (keys) => (saved.seen = keys),
    });
    store.set('github.com', ready([request(1, SATISFIED)]));
    expect(numbers(store.view().approved)).toEqual([1]);
    expect(saved.arrivals?.quiet).toEqual([]);
    store.setReviewed(new Set([key]));
    store.set('github.com', ready([request(1, NOTHING)]));
    expect(numbers(store.view().requests)).toEqual([1]);
    expect(store.view().unread).toEqual([]);
    // The cleared marker is what a restart loads.
    const again = new ReviewRequestStore({ arrivals: saved.arrivals, seen: [key] });
    again.setReviewed(new Set([key]));
    again.set('github.com', ready([request(1, NOTHING)]));
    expect(again.view().unread).toEqual([]);
  });
});

describe('starting a review of one set aside', () => {
  it('finds it among the approved and starts it', async () => {
    const store = storeOf();
    store.set('github.com', ready([request(1, ONE_APPROVAL)]));
    const started: number[] = [];
    await startRequestedReview(store, async (r) => (started.push(r.number), { id: 's1' } as never), request(1).key);
    expect(started).toEqual([1]);
  });
});

describe('which requests have a review session', () => {
  const keysOf = (sessions: readonly { review?: { key: string } }[]) => ({ sessions, archived: { sessions: [{ review: { key: 'k/b' } }] } });

  it('counts listed and archived sessions of the account, follows changes, and forgets a session that is gone', async () => {
    const changes = new Set<() => void>();
    // The workspace's view: this computer's sessions and the other computers', as a window draws them.
    let sessions: { id: string; review?: { key: string } }[] = [{ id: 'a', review: { key: 'k/a' } }, { id: 'plain' }, { id: 'elsewhere', review: { key: 'k/c' } }];
    const sources: ReviewedSources = { view: async () => keysOf(sessions), onChange: (listener) => (changes.add(listener), () => void changes.delete(listener)) };
    const told: string[][] = [];
    const changed = async () => {
      for (const listener of changes) listener();
      await new Promise((done) => setImmediate(done));
    };
    const stop = await trackReviewed(sources, { setReviewed: (keys) => void told.push([...keys].sort()) });
    expect(told.at(-1)).toEqual(['k/a', 'k/b', 'k/c']);
    sessions = [...sessions, { id: 'd', review: { key: 'k/d' } }];
    await changed();
    expect(told.at(-1)).toEqual(['k/a', 'k/b', 'k/c', 'k/d']);
    // Its computer left the account: its review no longer keeps the request waiting.
    sessions = sessions.filter((s) => s.id !== 'elsewhere');
    await changed();
    expect(told.at(-1)).toEqual(['k/a', 'k/b', 'k/d']);
    stop();
    expect(changes.size).toBe(0);
  });

  it('never lets an older read land after a newer one', async () => {
    // Each read answers with what was current when it was asked, and only when the test lets it.
    let current = ['k/first'];
    const reads: { answer: () => void }[] = [];
    let change: () => void = () => undefined;
    const sources: ReviewedSources = {
      view: () => {
        const asked = current;
        return new Promise((resolve) => reads.push({ answer: () => resolve(keysOf(asked.map((key) => ({ review: { key } })))) }));
      },
      onChange: (listener) => ((change = listener), () => undefined),
    };
    const told: string[][] = [];
    const started = trackReviewed(sources, { setReviewed: (keys) => void told.push([...keys].sort()) });
    const settle = () => new Promise((done) => setImmediate(done));
    await settle();
    // The review is deleted while the first read is still out, twice over.
    current = ['k/second'];
    change();
    current = [];
    change();
    await settle();
    expect(reads.length).toBe(1); // nothing reads beside the read under way
    reads[0]!.answer();
    await started;
    await settle();
    expect(reads.length).toBe(2); // one more, for both changes
    reads[1]!.answer();
    await settle();
    expect(told).toEqual([['k/b', 'k/first'], ['k/b']]);
  });
});

describe('what travels and where it is shown', () => {
  it('a pushed view carries the approved list, and an older server’s reads as none', () => {
    expect(asReviewRequestsView({ requests: [], problems: [], approved: [request(1, ONE_APPROVAL), 'junk'] }).approved.map((r) => r.number)).toEqual([1]);
    expect(asReviewRequestsView({ requests: [], problems: [] }).approved).toEqual([]);
  });

  it('nothing of a project kept off Kestrel Connect is held, approved or not', () => {
    const store = storeOf();
    store.set('github.com', ready([request(1, ONE_APPROVAL, 'p1'), request(2, ONE_APPROVAL, 'p2')]));
    const held = heldLists({ on: true, view: store.view() }, { on: false, reason: '' }, ['p1'], () => null).reviews;
    expect(held.on && held.view.approved.map((r) => r.number)).toEqual([2]);
  });

  it('the Code reviews page has a path for them', () => {
    expect(parseViewPath('#/code-reviews/approved')).toEqual({ kind: 'code-reviews', filter: 'approved' });
    expect(viewPath({ kind: 'code-reviews', filter: 'approved' })).toBe('#/code-reviews/approved');
  });
});
