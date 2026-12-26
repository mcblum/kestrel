import { describe, expect, it } from 'vitest';
import type { RequestAttention } from '@kestrel/agent-contract/sessions';
import { feedOf, type FeedInput, type FeedPost, type FeedSession } from './feed.ts';
import { asHideMarks, hiddenSession, hideMarks, isKept, keepMark, sanitizeHidden, stillThere, withMarks, type HiddenPosts } from './feed-hidden.ts';

const row = (id: string, over: Partial<FeedSession> = {}): FeedSession => ({ id, title: id, state: 'done', note: '', request: null, updatedAt: 10, ...over });
const feed = (sessions: FeedSession[], over: Partial<FeedInput<FeedSession>> = {}) => feedOf({ sessions, seen: {}, attention: new Map(), links: [], workstreams: [], ...over });
const all = (sessions: FeedSession[], over?: Partial<FeedInput<FeedSession>>): FeedPost[] => { const f = feed(sessions, over); return [...f.waiting, ...f.results]; };
const hide = (posts: readonly FeedPost[], before: HiddenPosts = {}) => withMarks(before, posts.flatMap(hideMarks), true);
const card = (id: string, kind: string) => ({ openCards: { suggestions: [{ id, kind }] } });
const request = (occurrence: string): RequestAttention => ({ host: 'github', number: 1, title: 'T', url: 'https://example.com/pull/1', commit: occurrence, reasons: [{ reason: 'conflicts', occurrence, base: 'main' }] });

/** Every kind of post, as it is, and as it is when something new waits under the same key. */
const KINDS: Record<string, [FeedSession, FeedSession]> = {
  permission: [row('a', { state: 'attention', pendingInputIds: ['c1'] }), row('a', { state: 'attention', pendingInputIds: ['c2'] })],
  words: [row('a', { state: 'attention', note: 'Needs you · x' }), row('a', { state: 'attention', note: 'Needs you · x', lastActivityAt: 30 })],
  failed: [row('a', { state: 'attention', note: 'Failed · x' }), row('a', { state: 'attention', note: 'Failed · x', lastActivityAt: 30 })],
  design: [row('a', card('d1', 'design')), row('a', card('d2', 'design'))],
  gate: [row('a', card('g1', 'factory-gate')), row('a', card('g2', 'factory-gate'))],
  review: [row('a', { state: 'attention', openCards: { reviews: [{ reviewerId: 'r', endMark: 'm1' }] } }), row('a', { state: 'attention', openCards: { reviews: [{ reviewerId: 'r', endMark: 'm2' }] } })],
  next: [row('a', { openCards: { next: 'n1' } }), row('a', { openCards: { next: 'n2' } })],
  result: [row('a'), row('a', { lastActivityAt: 30 })],
};

describe('hiding a post', () => {
  for (const [kind, [now, later]] of Object.entries(KINDS)) {
    it(`${kind}: out of the feed for this occurrence, back for a new one`, () => {
      const hidden = hide(all([now]));
      const out = feed([now], { hidden });
      expect([out.waiting.length, out.results.length, out.hidden.length]).toEqual([0, 0, 1]);
      // Filed, renamed or tagged meanwhile: the row is newer, what waits is not.
      expect(all([{ ...now, title: 'renamed', updatedAt: 25, lastActivityAt: 10 }], { hidden })).toEqual([]);
      expect(all([later], { hidden })).toHaveLength(1);
      expect(withMarks(hidden, all([now]).flatMap(hideMarks), false)).toEqual({});
    });

    it(`${kind}: its mark lasts as long as the occurrence does, where the session runs`, () => {
      const [id, rev] = Object.entries(hide(all([now])))[0]!;
      expect(stillThere(id, rev, now, {}, true)).toBe(true);
      expect(stillThere(id, rev, later, {}, true)).toBe(false);
      expect(stillThere(id, rev, row('a', { state: 'running', lastActivityAt: 40 }), {}, true)).toBe(false);
    });
  }

  it('a request is hidden for every session linked to it, and back for a new reason', () => {
    const of = (occurrence: string, ids = ['a', 'b']) => ({ attention: new Map(ids.map((id) => [id, request(occurrence)])) });
    const rows = [row('a'), row('b')];
    const hidden = hide(all(rows, of('abc')));
    expect(feed(rows, { ...of('abc'), hidden }).waiting).toEqual([]);
    expect(feed([row('b')], { ...of('abc', ['b']), hidden }).waiting).toEqual([]);
    expect(feed(rows, { ...of('def'), hidden }).waiting).toHaveLength(1);
    const [id, rev] = Object.entries(hidden)[0]!;
    expect(stillThere(id, rev, row('a', { request: 'open' as never }), {}, true)).toBe(true);
    expect(stillThere(id, rev, row('a'), {}, true)).toBe(false);
  });

  it('the second of two cards stays hidden when the first is answered', () => {
    const two = [row('a', { state: 'attention', pendingInputIds: ['c1', 'c2'] })];
    const hidden = hide(all(two).filter((p) => p.rev === 'c2'));
    expect(all(two, { hidden }).map((p) => p.rev)).toEqual(['c1']);
    expect(all([row('a', { state: 'attention', pendingInputIds: ['c2'] })], { hidden })).toEqual([]);
  });

  it('a hidden question does not turn its session into a result', () => {
    const s = [row('a', { openCards: { next: 'n1' } })];
    expect(feed(s, { hidden: hide(all(s)) }).results).toEqual([]);
  });

  it('a result of several parts stays hidden when one is read, and is back with a new part', () => {
    const links = ['p1', 'p2'].map((childId) => ({ parentId: 'lead', childId, kind: 'delegate' as const }));
    const rows = [row('lead'), row('p1')];
    const hidden = hide(all(rows, { links }));
    expect(all(rows, { links, hidden, seen: { p1: 10 } })).toEqual([]);
    expect(all([...rows, row('p2')], { links, hidden })).toHaveLength(1);
  });

  it('a result that was read has no mark left to keep', () => {
    const [id, rev] = Object.entries(hide(all([row('a')])))[0]!;
    expect(stillThere(id, rev, row('a'), { a: 10 }, true)).toBe(false);
  });

  it('a row that does not know its cards yet ends no mark', () => {
    for (const kind of ['design', 'next', 'review']) {
      const [id, rev] = Object.entries(hide(all([KINDS[kind]![0]])))[0]!;
      expect(stillThere(id, rev, row('a'), {}, false)).toBe(true);
    }
  });

  it('a mark holds no words, names its session, and is checked on the way in', () => {
    const secret = row('a', { state: 'attention', note: 'Failed · the words of the failure' });
    const marks = all([secret]).flatMap(hideMarks);
    expect(JSON.stringify(marks)).not.toContain('words');
    expect(hiddenSession(marks[0]!.id)).toBe('a');
    expect(asHideMarks(JSON.parse(JSON.stringify(marks)))).toEqual(marks);
    for (const bad of [null, [], [{ id: 'a|x', rev: 'nope' }], [{ id: 'nosession', rev: marks[0]!.rev }], [{ id: `a|${'x'.repeat(400)}`, rev: marks[0]!.rev }]]) expect(asHideMarks(bad)).toBeNull();
    expect(sanitizeHidden({ 'a|result': marks[0]!.rev, 'a|x': 4, bad: marks[0]!.rev })).toEqual({ 'a|result': marks[0]!.rev });
  });
});

describe('a next step kept in the feed though its session was read', () => {
  const step = row('a', { openCards: { next: 'n1' } });
  const kept = withMarks({}, [keepMark('a', 'n1')], true);

  it('hides nothing, and hidden wins over it, in either order', () => {
    expect(feed([step], { hidden: kept })).toMatchObject({ waiting: [{ rev: 'n1' }], hidden: [] });
    const both = hide(all([step]), kept);
    expect(Object.keys(both)).toHaveLength(2);
    expect(feed([step], { hidden: both, seen: { a: 10 } })).toMatchObject({ waiting: [], results: [], hidden: [{ rev: 'n1' }] });
    const shown = withMarks(both, all([step]).flatMap(hideMarks), false);
    expect(shown).toEqual(kept);
    expect(feed([step], { hidden: shown, seen: { a: 10 } }).waiting).toHaveLength(1);
  });

  it('is a mark as any other on the way in, and holds no id of the message', () => {
    expect(asHideMarks([keepMark('a', 'n1')])).toEqual([keepMark('a', 'n1')]);
    expect(sanitizeHidden(kept)).toEqual(kept);
    expect(JSON.stringify(kept)).not.toContain('n1');
    expect([isKept('a', 'n1', kept), isKept('a', 'n2', kept), isKept('b', 'n1', kept)]).toEqual([true, false, false]);
  });

  it('is over once answered, dismissed or replaced, not by a read, nor before the cards are known', () => {
    const { id, rev } = keepMark('a', 'n1');
    expect(stillThere(id, rev, step, { a: 10 }, true)).toBe(true);
    expect(stillThere(id, rev, row('a'), {}, true)).toBe(false);
    expect(stillThere(id, rev, row('a', { openCards: { next: 'n2' } }), {}, true)).toBe(false);
    expect(stillThere(id, rev, row('a'), {}, false)).toBe(true);
  });
});
