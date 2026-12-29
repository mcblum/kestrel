import { describe, expect, it } from 'vitest';
import type { RequestAttention } from '@kestrel/agent-contract/sessions';
import { keepMark, withMarks } from './feed-hidden.ts';
import { asFeedOrder, feedCounts, feedOf, inFeedOrder, occurrenceOf, type FeedInput, type FeedSession } from './feed.ts';
import { overviewSections } from './overview.ts';
import type { SessionView } from '@kestrel/agent-contract/core';

const row = (id: string, over: Partial<FeedSession> = {}): FeedSession => ({ id, title: id, state: 'done', note: '', request: null, updatedAt: 10, ...over });
const feed = (sessions: FeedSession[], over: Partial<FeedInput<FeedSession>> = {}) => feedOf({ sessions, seen: {}, attention: new Map(), links: [], workstreams: [], ...over });
const delegate = (parentId: string, childId: string) => ({ parentId, childId, kind: 'delegate' as const });
const request = (number: number, occurrence = 'abc'): RequestAttention => ({ host: 'github', number, title: 'T', url: `https://example.com/pull/${number}`, commit: occurrence, reasons: [{ reason: 'conflicts', occurrence, base: 'main' }] });

describe('the posts of the feed', () => {
  it('lists what waits on the user longest waiting first, then results, and only counts running work', () => {
    const out = feed([row('r1', { updatedAt: 9 }), row('w2', { state: 'attention', pendingInputIds: ['c2'], updatedAt: 7 }), row('w1', { state: 'attention', pendingInputIds: ['c1'], updatedAt: 3 }), row('r0', { updatedAt: 2 }), row('x', { state: 'running' })]);
    expect(out.waiting.map((p) => p.sessionId)).toEqual(['w1', 'w2']);
    expect(out.results.map((p) => p.sessionId)).toEqual(['r0', 'r1']);
    expect(out.running).toBe(1);
  });

  it('agrees with the Overview on every session that needs the user, is unread or is working', () => {
    const sessions = [row('a', { state: 'attention' }), row('b', { state: 'attention', note: 'Failed · boom' }), row('c'), row('d', { updatedAt: 4 }), row('e', { state: 'running' }), row('f', { state: 'interrupted' }), row('g')];
    const seen = { d: 4 };
    const attention = new Map([['g', request(1)]]);
    const { rows } = overviewSections(sessions as SessionView[], seen, attention);
    const out = feed(sessions, { seen, attention });
    expect(new Set(out.waiting.map((p) => p.sessionId))).toEqual(new Set(rows['needs-you'].map((s) => s.id)));
    expect(new Set(out.results.flatMap((p) => p.sessionIds))).toEqual(new Set(rows.unread.map((s) => s.id)));
    expect(out.running).toBe(rows.working.length);
  });

  it('has no results before the first run recorded what exists', () => {
    expect(feed([row('a')], { seen: null }).results).toEqual([]);
  });

  it('gives each waiting card its own post', () => {
    const out = feed([row('a', { state: 'attention', pendingInputIds: ['c1', 'c2'] })]);
    expect(out.waiting.map((p) => p.source)).toEqual([{ type: 'input', cardId: 'c1' }, { type: 'input', cardId: 'c2' }]);
    expect(new Set(out.waiting.map((p) => p.key)).size).toBe(2);
  });

  it('still posts a session that waits when its row does not say on which card', () => {
    expect(feed([row('a', { state: 'attention', note: 'Needs you · Plan ready' })]).waiting).toMatchObject([{ sessionId: 'a', source: { type: 'waiting' } }]);
  });

  it('posts a failed run once, and a new failure as a new occurrence', () => {
    const first = feed([row('a', { state: 'attention', note: 'Failed · boom' })]).waiting[0]!;
    const again = feed([row('a', { state: 'attention', note: 'Failed · boom', updatedAt: 20 })]).waiting[0]!;
    expect(first.source).toEqual({ type: 'failed' });
    expect(again.key).toBe(first.key);
    expect(occurrenceOf(again)).not.toBe(occurrenceOf(first));
  });

  it('posts the end of a review with findings open', () => {
    const out = feed([row('a', { state: 'attention', note: 'Needs you · Review findings', openCards: { reviews: [{ reviewerId: 'r', cardId: 'c', endMark: 'm' }] } })]);
    expect(out.waiting).toMatchObject([{ rev: 'm', source: { type: 'review', reviewerId: 'r', cardId: 'c' } }]);
  });
});

describe('decision cards', () => {
  it('waits on a design, a gate and the rest whether or not the session was read, and never on an offer', () => {
    const suggestions = [{ id: 'd', kind: 'design' }, { id: 'v', kind: 'verify' }, { id: 'g', kind: 'factory-gate' }, { id: 'c', kind: 'factory-card' }, { id: 'f', kind: 'foreman-question' }, { id: 't', kind: 'tag' }, { id: 'old' }];
    const out = feed([row('a', { openCards: { suggestions } })], { seen: { a: 10 } });
    expect(out.waiting.map((p) => p.rev).sort()).toEqual(['c', 'd', 'f', 'g', 'v']);
    expect(out.results).toEqual([]);
  });

  it('keeps the post when a design is handed over again', () => {
    const at = (id: string) => feed([row('a', { openCards: { suggestions: [{ id, kind: 'design' }] } })]).waiting[0]!;
    expect(at('two').key).toBe(at('one').key);
    expect(at('two').rev).not.toBe(at('one').rev);
  });

  it('is waited on while the session works on', () => {
    expect(feed([row('a', { state: 'running', openCards: { suggestions: [{ id: 'd', kind: 'design' }] } })]).waiting).toHaveLength(1);
  });
});

describe('cards of sessions no list shows', () => {
  const foreman = row('fore', { state: 'attention', note: 'Needs you · Where does this go?', openCards: { suggestions: [{ id: 'q', kind: 'foreman-question' }] } });
  it('posts the card and nothing else of that session', () => {
    expect(feed([], { unlisted: [foreman] }).waiting).toMatchObject([{ sessionId: 'fore', rev: 'q' }]);
    const quiet = feed([], { unlisted: [row('fore', { state: 'attention', note: 'Needs you · x' }), row('gone', { state: 'attention', note: 'Failed · boom' }), row('done')] });
    expect([...quiet.waiting, ...quiet.results]).toEqual([]);
    expect(quiet.running).toBe(0);
  });
  it('makes one post of a session that waits on its decision card and names no other', () => {
    expect(feed([foreman]).waiting.map((p) => p.rev)).toEqual(['q']);
    expect(feed([{ ...foreman, pendingInputIds: ['c1'] }]).waiting.map((p) => p.rev).sort()).toEqual(['c1', 'q']);
  });
});

describe('a next step', () => {
  const s = (over: Partial<FeedSession> = {}) => row('a', { openCards: { next: 'm1' }, ...over });
  it('is a post that waits, not a result', () => {
    const out = feed([s()]);
    expect(out.waiting).toMatchObject([{ source: { type: 'next', messageId: 'm1' } }]);
    expect(out.results).toEqual([]);
  });
  it('goes when its session is read elsewhere, and stays when it was read or opened in the feed', () => {
    const hidden = withMarks({}, [keepMark('a', 'm1')], true);
    expect(feed([s()], { seen: { a: 10 } }).waiting).toEqual([]);
    expect(feed([s()], { seen: { a: 10 }, hidden }).waiting).toHaveLength(1);
    expect(feed([s({ openCards: { next: 'm2' } })], { seen: { a: 10 }, hidden }).waiting).toEqual([]);
  });
  it('is not asked while the session works or waits on a card', () => {
    expect(feed([s({ state: 'running' })]).waiting).toEqual([]);
    expect(feed([s({ state: 'attention', pendingInputIds: ['c'] })]).waiting.map((p) => p.source.type)).toEqual(['input']);
  });
});

describe('pull requests', () => {
  it('posts one request once for all the sessions linked to it', () => {
    const attention = new Map([['a', request(1)], ['b', request(1)], ['c', request(2)]]);
    expect(feed([row('a'), row('b'), row('c')], { attention }).waiting).toHaveLength(2);
  });
  it('is a new occurrence when the request needs the user for something new', () => {
    const at = (occurrence: string) => feed([row('a')], { attention: new Map([['a', request(1, occurrence)]]) }).waiting[0]!;
    expect(at('def').key).toBe(at('abc').key);
    expect(at('def').rev).not.toBe(at('abc').rev);
  });
});

describe('results that belong together', () => {
  it('makes one post of a workstream, told by the session the others worked for', () => {
    const out = feed([row('lead', { updatedAt: 5 }), row('p1', { updatedAt: 3 }), row('p2', { updatedAt: 8 }), row('other')], { workstreams: [{ id: 'w', sessionIds: ['lead', 'p1', 'p2'] }], links: [delegate('lead', 'p1'), delegate('lead', 'p2')] });
    expect(out.results).toHaveLength(2);
    expect(out.results.find((p) => p.workstreamId === 'w')).toMatchObject({ sessionId: 'lead', sessionIds: ['lead', 'p1', 'p2'], at: 8 });
  });
  it('groups the children of one parent even while the parent is not among them', () => {
    const out = feed([row('parent', { state: 'running' }), row('c1', { updatedAt: 3 }), row('c2', { updatedAt: 4 })], { links: [delegate('parent', 'c1'), delegate('parent', 'c2')] });
    expect(out.results).toMatchObject([{ sessionId: 'c2', sessionIds: ['c2', 'c1'] }]);
  });
  it('never groups by title, a fork or a handoff', () => {
    const links = [{ parentId: 'a', childId: 'b', kind: 'fork' as const }, { parentId: 'a', childId: 'c', kind: 'handoff' as const }];
    expect(feed([row('a', { title: 'Same' }), row('b', { title: 'Same' }), row('c', { title: 'Same' })], { links }).results).toHaveLength(3);
  });
  it('leaves out a part already read, and survives links that go round', () => {
    expect(feed([row('a'), row('b')], { seen: { b: 10 }, links: [delegate('a', 'b'), delegate('b', 'a')] }).results).toMatchObject([{ sessionIds: ['a'] }]);
  });
});

describe('a card about another session', () => {
  const ids = (out: ReturnType<typeof feed>) => out.results.map((p) => p.sessionId);
  const lead = (openCards: FeedSession['openCards']) => row('lead', { openCards, updatedAt: 1 });
  const read = { seen: { lead: 1 } };

  it('is one post: every designer of a review waits with it, on any computer', () => {
    const cards = (kind: string) => ({ suggestions: [{ id: 'd', kind, about: 'one', also: ['two', 'three'] }] });
    const designers = [row('one'), row('two', { runsOn: 'mini' } as Partial<FeedSession>), row('three')];
    expect(ids(feed([lead(cards('design')), ...designers], read))).toEqual([]);
    expect(ids(feed([lead(cards('tag')), ...designers], read)).sort()).toEqual(['one', 'three', 'two']);
  });

  it('keeps the reviewer whose findings wait out of the results', () => {
    const waits = row('author', { state: 'attention', note: 'Needs you · Review findings', openCards: { reviews: [{ reviewerId: 'r', cardId: 'c', endMark: 'm' }] } });
    expect(ids(feed([waits, row('r')]))).toEqual([]);
  });

  it('has no result for work the user has decided, until that session works again', () => {
    const settled = { settled: [{ about: 'one', through: 10 }] };
    expect(ids(feed([lead(settled), row('one', { lastActivityAt: 10, updatedAt: 99 })], read))).toEqual([]);
    expect(ids(feed([lead(settled), row('one', { lastActivityAt: 11 })], read))).toEqual(['one']);
    expect(ids(feed([lead(settled), row('two', { lastActivityAt: 10 })], read))).toEqual(['two']);
  });

  it('takes the latest of several holders, and leaves the Overview as it was', () => {
    const rows = [lead({ settled: [{ about: 'one', through: 20 }] }), row('other', { updatedAt: 1, openCards: { settled: [{ about: 'one', through: 5 }] } }), row('one', { lastActivityAt: 15 })];
    const seen = { lead: 1, other: 1 };
    expect(ids(feed(rows, { seen }))).toEqual([]);
    expect(overviewSections(rows as SessionView[], seen).rows.unread.map((s) => s.id)).toEqual(['one']);
  });
});

describe('the order the user chose', () => {
  it('has the newer posts first or last, and is newest first until one is chosen', () => {
    const { results } = feed([row('b', { updatedAt: 5 }), row('c', { updatedAt: 9 }), row('a', { updatedAt: 5 })]);
    const ids = (order: 'newest' | 'oldest') => inFeedOrder(results, order).map((p) => p.sessionId);
    expect(ids('oldest')).toEqual(['a', 'b', 'c']);
    expect(ids('newest')).toEqual(['c', 'b', 'a']);
    expect([asFeedOrder(''), asFeedOrder('oldest'), asFeedOrder('sideways')]).toEqual(['newest', 'oldest', 'newest']);
  });
});

describe('the header', () => {
  it('says only what there is', () => {
    expect(feedCounts({ waiting: 5, results: 1, running: 3 })).toEqual(['5 waiting for you', '1 new result', '3 running']);
    expect(feedCounts({ waiting: 0, results: 0, running: 0 })).toEqual([]);
  });
});
