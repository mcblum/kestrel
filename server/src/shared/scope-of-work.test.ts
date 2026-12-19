import { describe, expect, it } from 'vitest';
import { outOfScopeRev } from '../scope-of-work/phone-rev.ts';
import { mergeFields, stampSet, type Fields } from '@kestrel/agent-contract/shared/arrangement';
import {
  checkOutOfScope, countLine, rowDetail, hasScope, orderField, outField, phoneOutOfScopeEdit, WITHHELD_CANNOT_START, WITHHELD_PART, PHONE_BRIEF_CHARS, PHONE_SCOPES_MAX, phoneScopesOf, queuedField, REMOVED_KEPT_MS, SCOPE_QUEUE_MAX,
  scopeOf, scopeProblemNotices, scopeWaitsOnYou, scopesKept, scopesOf, scopesTravelling, scopeText, scopeView, withDesignWait, withMoved, withProblem, isMoveBy, rowFinished, withQueued, withRemoved,
  withRestored, withStarted, withChanged, scopeChanges, scopeShape, addedChange, bookScopeChanges, orderedScopeChanges, scopeReceiptTravelling, scopeReceiptsTravelling, WITHHELD_CHANGE_LINE, WITHHELD_CHANGE_PART, scopeChangeCount, scopeChangedUnseen, scopeButtonLabel, type ScopeShape, type QueuedPart, type ScopeFacts, type ScopeSession,
} from '@kestrel/agent-contract/shared/scope-of-work';

const part = (id: string, over: Partial<QueuedPart> = {}): QueuedPart => ({ id, title: `Part ${id}`, role: 'build', brief: `Do ${id}.`, project: 'kestrel', at: 1, ...over });
const session = (id: string, over: Partial<ScopeSession> = {}): ScopeSession => ({ id, title: `Session ${id}`, state: 'done', branch: `b/${id}`, createdAt: 1, ...over });
const link = (childId: string, parentId = 'lead') => ({ parentId, childId, kind: 'delegate' as const });

function queued(...ids: string[]): Fields {
  return ids.reduce((book, id, i) => withQueued(book, 'lead', part(id, { at: i + 1 }), i + 1), {} as Fields);
}

describe('the book', () => {
  it('keeps queued parts in order and moves one earlier or later', () => {
    const book = queued('a', 'b', 'c');
    expect(scopeOf(book, 'lead').queued.map((p) => p.id)).toEqual(['a', 'b', 'c']);
    const moved = withMoved(book, 'lead', 'c', -1, 10);
    expect(scopeOf(moved, 'lead').queued.map((p) => p.id)).toEqual(['a', 'c', 'b']);
    expect(withMoved(book, 'lead', 'a', -1, 10)).toBe(book);
    expect(() => withMoved(book, 'lead', 'zz', 1, 10)).toThrow(/not queued/);
    // A drop moves a part as far as it was dragged, held at the ends.
    expect(scopeOf(withMoved(book, 'lead', 'a', 2, 10), 'lead').queued.map((p) => p.id)).toEqual(['b', 'c', 'a']);
    expect(scopeOf(withMoved(book, 'lead', 'c', -9, 10), 'lead').queued.map((p) => p.id)).toEqual(['c', 'a', 'b']);
  });

  it('takes a move of any whole number of places within the queue\'s bound, never zero', () => {
    for (const by of [-1, 1, -3, SCOPE_QUEUE_MAX - 1]) expect(isMoveBy(by)).toBe(true);
    for (const by of [0, 1.5, SCOPE_QUEUE_MAX, '1', null]) expect(isMoveBy(by)).toBe(false);
  });

  it('removes parts for Undo and restores them where they were', () => {
    const book = queued('a', 'b', 'c');
    const { book: removed, removed: ids } = withRemoved(book, 'lead', ['b', 'c'], 10);
    expect(ids).toEqual(['b', 'c']);
    expect(scopeOf(removed, 'lead').queued.map((p) => p.id)).toEqual(['a']);
    const { book: back, restored } = withRestored(removed, 'lead', ['c', 'b'], 11);
    expect(restored).toEqual(['c', 'b']);
    expect(scopeOf(back, 'lead').queued.map((p) => p.id)).toEqual(['a', 'b', 'c']);
    expect(() => withRemoved(book, 'lead', ['zz'], 10)).toThrow(/None of those/);
  });

  it('lets a part go once it starts and keeps the role of the child it became', () => {
    const book = withProblem(queued('a', 'b'), 'lead', 'a', { reason: 'gone', at: 3 }, 3);
    const started = withStarted(book, 'lead', { id: 'a', role: 'design' }, 'child-a', 4);
    const data = scopeOf(started, 'lead');
    expect(data.queued.map((p) => p.id)).toEqual(['b']);
    expect(data.roles).toEqual({ 'child-a': 'design' });
    expect(data.problems).toEqual({});
  });

  it('is bounded', () => {
    let book: Fields = {};
    for (let i = 0; i < SCOPE_QUEUE_MAX; i++) book = withQueued(book, 'lead', part(`p${i}`), i);
    expect(() => withQueued(book, 'lead', part('one-more'), 99)).toThrow(/At most/);
    expect(checkOutOfScope(['  a ', '', 'b'])).toEqual({ lines: ['a', 'b'] });
    expect(checkOutOfScope(['x'.repeat(201)])).toHaveProperty('refusal');
  });

  it('writes down the design a part waits for, and nothing when it is unchanged', () => {
    const book = queued('a');
    const waiting = withDesignWait(book, 'lead', 'a', 'Stage editor', 2);
    expect(scopeOf(waiting, 'lead').queued[0]!.design).toBe('Stage editor');
    expect(withDesignWait(waiting, 'lead', 'a', 'Stage editor', 3)).toBe(waiting);
  });
});

describe('across computers', () => {
  it('merges two computers\' changes per field: a move on one and a removal on another both hold', () => {
    const base = queued('a', 'b', 'c');
    const here = withMoved(base, 'lead', 'c', -2, 20);
    const there = withRemoved(base, 'lead', ['b'], 21).book;
    const merged = mergeFields([here, there]);
    expect(scopeOf(merged, 'lead').queued.map((p) => p.id)).toEqual(['c', 'a']);
  });

  it('sends nothing of a session that stays here, and no field with a key shape', () => {
    const book = withQueued(queued('a'), 'kept', part('k'), 5);
    const secret = withQueued(book, 'lead', part('s', { brief: `use ${'ghp_' + 'a'.repeat(36)} to push` }), 6);
    const out = scopesTravelling(secret, { sessionStays: (id) => id === 'kept' });
    expect(Object.keys(out).some((k) => k.includes('kept'))).toBe(false);
    expect(out[queuedField('lead', 's')]).toBeUndefined();
    expect(out[queuedField('lead', 'a')]).toBeDefined();
    expect(out[orderField('lead')]).toBeDefined();
  });

  it('drops the scopes of sessions that are nowhere, and removed parts past a day', () => {
    const book = withRemoved(queued('a', 'b'), 'lead', ['b'], 10).book;
    expect(scopesKept(book, null, 11)).toBe(book);
    expect(Object.keys(scopesKept(book, new Set(['other']), 11))).toEqual([]);
    const kept = scopesKept(book, new Set(['lead']), 10 + REMOVED_KEPT_MS + 1);
    expect(kept[queuedField('lead', 'b')]).toBeUndefined();
    expect(kept[queuedField('lead', 'a')]).toBeDefined();
  });
});

describe('the rows', () => {
  const facts = (sessions: ScopeSession[], links = sessions.filter((s) => s.id !== 'lead').map((s) => link(s.id))): ScopeFacts => ({ sessions, links });

  it('is one list: finished parts first, then those going, whichever worktree, then the queue with why each waits', () => {
    const lead = session('lead', { branch: 'matt/workflows' });
    const done = session('done', { hostId: 'lead', createdAt: 2 });
    const writing = session('writing', { hostId: 'lead', state: 'running', createdAt: 3 });
    const own = session('own', { createdAt: 4, part: { state: 'awaiting-merge', branch: 'matt/receipts' } as ScopeSession['part'] });
    const merged = session('merged', { createdAt: 5, part: { state: 'merged', branch: 'matt/merged' } as ScopeSession['part'] });
    const book = withStarted(withStarted(queued('q1', 'q2'), 'lead', { id: 'x', role: 'design' }, 'done', 1), 'lead', { id: 'y', role: 'build' }, 'own', 1);
    const v = scopeView('lead', scopesOf(book).scopes[0], facts([lead, writing, done, own, merged]));
    expect(v.branch).toBe('matt/workflows');
    expect(v.rows.map((r) => [r.id, r.state, r.worktree, r.line])).toEqual([
      ['done', 'handed-back', 'shared', 'Handed back · Design'],
      ['merged', 'merged', 'own', 'Merged · matt/merged'],
      ['writing', 'working', 'shared', 'Working'],
      ['own', 'awaiting-merge', 'own', 'Awaiting merge · Build · matt/receipts'],
    ]);
    expect(v.rows.map(rowFinished)).toEqual([true, true, false, false]);
    expect(v.queued.map((q) => [q.line, q.status])).toEqual([['Queued · Build', `After ${writing.title}`], ['Queued · Build', 'After Part q1']]);
    expect(v).not.toHaveProperty('count');
  });

  it('marks a part waiting on the user, a design waiting for its sign-off, and a part that cannot start', () => {
    const lead = session('lead', { openCards: { suggestions: [{ id: 'card', about: 'designer' }] } as unknown as ScopeSession['openCards'] });
    const designer = session('designer', { hostId: 'lead' });
    let book = withStarted({}, 'lead', { id: 'x', role: 'design' }, 'designer', 1);
    book = withDesignWait(withQueued(book, 'lead', part('q'), 2), 'lead', 'q', 'Stage editor', 3);
    book = withProblem(withQueued(book, 'lead', part('own', { worktree: 'own' }), 4), 'lead', 'own', { reason: 'The project is gone.', at: 5 }, 5);
    const v = scopeView('lead', scopeOf(book, 'lead'), facts([lead, designer]));
    expect(v.rows[0]).toMatchObject({ state: 'waiting', status: 'Waiting on you to approve', line: 'Waiting on you to approve · Design', dot: 'amber' });
    expect(v.queued.map((q) => [q.state, q.line, q.status])).toEqual([['queued', 'Queued · Build', `After ${designer.title}`], ['cannot-start', 'Cannot start · Build', 'Cannot start: The project is gone.']]);
    expect(countLine([...v.rows, ...v.queued])).toBe('1 waiting on you · 1 queued · 1 cannot start');
    expect(scopeWaitsOnYou(v)).toBe(true);
    expect(scopeWaitsOnYou(scopeView('lead', scopeOf(book, 'lead'), facts([session('lead'), designer])))).toBe(false);
    expect(scopeWaitsOnYou(null)).toBe(false);
  });

  it('counts for the orchestrator\'s tool when everything is handed back or merged', () => {
    const lead = session('lead', { branch: 'main-work' });
    const a = session('a', { hostId: 'lead' });
    const b = session('b', { part: { state: 'merged', branch: 'b' } as ScopeSession['part'] });
    const v = scopeView('lead', undefined, facts([lead, a, b]));
    expect(countLine(v.rows)).toBe('All 2 parts handed back');
    expect(scopeText(v)).toContain('Scope of Work · All 2 parts handed back · shared worktree main-work');
    expect(countLine([])).toBe('Nothing delegated yet');
    expect(countLine([{ state: 'handed-back' }])).toBe('1 part handed back');
  });

  it('says a part on another computer by its branch and its computer\'s name', () => {
    const lead = session('lead', { branch: 'matt/work' });
    const away = session('away', { part: { state: 'awaiting-merge', on: 'Mac mini', branch: 'kestrel/parser' } as ScopeSession['part'] });
    const v = scopeView('lead', undefined, facts([lead, away]));
    expect(v.rows).toEqual([expect.objectContaining({ id: 'away', state: 'awaiting-merge', status: 'Awaiting merge', branch: 'kestrel/parser', on: 'Mac mini', line: 'Awaiting merge · kestrel/parser · Mac mini' })]);
    expect(scopeText(v)).toContain(`• ${away.title} (away) · Awaiting merge · own worktree kestrel/parser · on Mac mini`);
    // One here names no computer.
    expect(scopeView('lead', undefined, facts([lead, session('here', { part: { state: 'working', branch: 'b' } as ScopeSession['part'] })])).rows[0]).not.toHaveProperty('on');
  });

  it('has a scope only with a part, a queued part or a line out of scope', () => {
    expect(hasScope('lead', undefined, facts([session('lead')]))).toBe(false);
    expect(hasScope('lead', undefined, facts([session('lead'), session('c')]))).toBe(true);
    expect(hasScope('lead', scopeOf(queued('a'), 'lead'), facts([session('lead')], []))).toBe(true);
  });

  it('reads as plain text for the orchestrator', () => {
    const text = scopeText(scopeView('lead', scopeOf(queued('a'), 'lead'), facts([session('lead')], [])));
    expect(text).toContain('1. Part a (a) · Build · Starting soon');
    expect(text).toContain('Out of scope:');
  });
});

describe('a phone', () => {
  it('gets the scopes of sessions it is shown, the newest first, bounded, a brief only its first part', () => {
    let book: Fields = {};
    const sessions: ScopeSession[] = [];
    for (let i = 0; i < PHONE_SCOPES_MAX + 3; i++) {
      book = withQueued(book, `s${i}`, part('p', { brief: 'x'.repeat(PHONE_BRIEF_CHARS * 2) }), i);
      sessions.push(session(`s${i}`, { lastActivityAt: i }));
    }
    const phone = phoneScopesOf(scopesOf(book), { sessions, links: [] }, (id) => id !== `s${PHONE_SCOPES_MAX + 2}`, outOfScopeRev);
    expect(phone).toHaveLength(PHONE_SCOPES_MAX);
    expect(phone[0]!.sessionId).toBe(`s${PHONE_SCOPES_MAX + 1}`);
    expect(phone[0]!.queued[0]!.brief.length).toBe(PHONE_BRIEF_CHARS);
    expect(phone.some((p) => p.sessionId === `s${PHONE_SCOPES_MAX + 2}`)).toBe(false);
  });

  it('withholds a whole row when any of its title, brief or status holds a key shape, and leaves such a line out of scope out (2026-12-17)', () => {
    const key = 'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123456789';
    let book: Fields = withQueued({}, 'lead', part('t', { title: `Use ${key}`, brief: 'Plain brief t' }), 1);
    book = withQueued(book, 'lead', part('b', { title: 'Plain title b', brief: `push with ${key}` }), 2);
    book = withQueued(book, 'lead', part('s', { title: 'Plain title s', brief: 'Plain brief s' }), 3);
    book = withProblem(book, 'lead', 's', { reason: `Token ${key} refused.`, at: 4 }, 4);
    book = withQueued(book, 'lead', part('n', { brief: 'plain' }), 5);
    book = stampSet(book, { [outField('lead')]: ['Plain line', `Not ${key}`] }, 6);
    const phone = phoneScopesOf(scopesOf(book), { sessions: [session('lead', { lastActivityAt: 1 })], links: [] }, () => true, outOfScopeRev);
    const text = JSON.stringify(phone);
    for (const never of [key, 'Plain brief t', 'Plain title b', 'Plain title s', 'Plain brief s']) expect(text).not.toContain(never);
    const rows = phone[0]!.queued;
    for (const id of ['t', 'b']) expect(rows.find((r) => r.id === id)).toMatchObject({ title: WITHHELD_PART, brief: '', status: expect.not.stringContaining(key) });
    expect(rows.find((r) => r.id === 't')!.status).not.toBe('Cannot start');
    expect(rows.find((r) => r.id === 's')).toMatchObject({ title: WITHHELD_PART, brief: '', status: 'Cannot start', state: 'cannot-start' });
    expect(rows.find((r) => r.id === 'n')).toMatchObject({ title: 'Part n', brief: 'plain' });
    expect(phone[0]!.outOfScope).toEqual(['Plain line']);
  });

  it('words a withheld part\'s news without its title or reason, and keeps a plain part\'s words (2026-12-17)', () => {
    const key = 'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123456789';
    let book: Fields = withQueued({}, 'lead', part('a'), 1);
    book = withQueued(book, 'lead', part('b', { brief: `with ${key}` }), 2);
    book = withProblem(withProblem(book, 'lead', 'a', { reason: `Token ${key} refused.`, at: 3 }, 3), 'lead', 'b', { reason: 'No room.', at: 4 }, 4);
    book = withQueued(book, 'lead', part('c'), 5);
    book = withProblem(book, 'lead', 'c', { reason: 'No room.', at: 6 }, 6);
    expect(scopeProblemNotices(scopesOf(book), () => 'Lead').map((n) => [n.partId, n.body])).toEqual([
      ['a', WITHHELD_CANNOT_START], ['b', WITHHELD_CANNOT_START], ['c', 'The queued part "Part c" cannot start: No room.'],
    ]);
  });
});

describe('a phone\'s edit of the lines out of scope (2026-12-17)', () => {
  const key = 'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123456789';
  const hidden = (n: number) => `Hidden ${n} ${key}`;
  it('keeps a line the phone was not shown', () => {
    expect(phoneOutOfScopeEdit(['A', hidden(1), 'B'], ['A', 'B', 'C'])).toEqual(['A', hidden(1), 'B', 'C']);
  });
  it('keeps two hidden lines in their places, each after the shown line before it, wherever that line moves', () => {
    const current = [hidden(0), 'A', hidden(1), 'B', hidden(2), 'C'];
    expect(phoneOutOfScopeEdit(current, ['A', 'B', 'C'])).toEqual(current);
    expect(phoneOutOfScopeEdit(current, ['C', 'B', 'A'])).toEqual([hidden(0), 'C', 'B', hidden(2), 'A', hidden(1)]);
  });
  it('removes only the shown line the phone removed; its hidden lines go to the nearest earlier kept line', () => {
    expect(phoneOutOfScopeEdit(['A', 'B', hidden(1), 'C'], ['A', 'C'])).toEqual(['A', hidden(1), 'C']);
    expect(phoneOutOfScopeEdit(['A', hidden(1), 'B'], ['B'])).toEqual([hidden(1), 'B']);
    expect(phoneOutOfScopeEdit(['A', 'A', hidden(1)], ['A'])).toEqual(['A', hidden(1)]);
  });
  it('is the list itself when nothing was hidden', () => {
    expect(phoneOutOfScopeEdit(['A', 'B'], ['B', 'X'])).toEqual(['B', 'X']);
  });
});

describe('news', () => {
  it('names each part that cannot start once, by its key', () => {
    const book = withProblem(queued('a', 'b'), 'lead', 'b', { reason: 'Refused.', at: 7 }, 7);
    const notices = scopeProblemNotices(scopesOf(book), (id) => (id === 'lead' ? 'Lead' : null));
    expect(notices).toEqual([{ key: 'lead|b|7', sessionId: 'lead', partId: 'b', title: 'Lead', body: 'The queued part "Part b" cannot start: Refused.' }]);
    expect(scopeProblemNotices(scopesOf(book), () => null)).toEqual([]);
  });
});

describe('an opened row', () => {
  const MIN = 60_000;
  it('says when, never its status again', () => {
    const facts: ScopeFacts = {
      sessions: [session('lead'), session('a', { hostId: 'lead', createdAt: 0, lastActivityAt: 20 * MIN }), session('b', { hostId: 'lead', state: 'running', createdAt: 25 * MIN })],
      links: [link('a'), link('b')],
    };
    const [a, b] = scopeView('lead', undefined, facts).rows;
    expect(a!.status).toBe('Handed back');
    expect(rowDetail(a!, 40 * MIN)).toBe('Handed back 20 minutes ago');
    expect(rowDetail(b!, 30 * MIN)).toBe('Started 5 minutes ago');
    expect(rowDetail({ state: 'waiting', startedAt: 0, at: 0 }, 2 * 3_600_000)).toBe('Last update 2 hours ago');
  });
});

describe('what a Scope of Work card says (scopeChanges)', () => {
  const p = (id: string, title = `Part ${id}`) => ({ id, title });
  const shape = (over: Partial<ScopeShape> = {}): ScopeShape => ({ started: [], queued: [], outOfScope: [], ...over });

  it('names the parts added, queued and removed, and the out-of-scope lines added and taken back', () => {
    const before = shape({ queued: [p('q1', 'Old')], outOfScope: ['Merges', 'Docs'] });
    const after = shape({ started: [p('c1', 'Stage editor')], queued: [p('q2', 'Notification channels')], outOfScope: ['Docs', 'Automatic merges'] });
    expect(scopeChanges(before, after)).toEqual([
      { action: 'added', subject: 'Stage editor' },
      { action: 'queued', subject: 'Notification channels' },
      { action: 'removed', subject: 'Old' },
      { action: 'out-of-scope', subject: 'Automatic merges' },
      { action: 'back-in-scope', subject: 'Merges' },
    ]);
  });

  it('says nothing for a queued part that started, a part handed back or any progress: none of them is a change of the plan', () => {
    const before = shape({ started: [p('c1')], queued: [p('q1', 'Write B')] });
    expect(scopeChanges(before, shape({ started: [p('c1'), p('c2', 'Write B')] }))).toEqual([]);
    expect(scopeChanges(before, before)).toEqual([]);
  });

  it('names a part moved in the queue by the way it went, and a restored part as restored', () => {
    const before = shape({ queued: [p('a'), p('b'), p('c')] });
    expect(scopeChanges(before, shape({ queued: [p('a'), p('c'), p('b')] }), { moved: 'c' })).toEqual([{ action: 'moved-earlier', subject: 'Part c' }]);
    expect(scopeChanges(before, shape({ queued: [p('a'), p('c'), p('b')] }), { moved: 'b' })).toEqual([{ action: 'moved-later', subject: 'Part b' }]);
    expect(scopeChanges(before, shape({ queued: [p('c'), p('a'), p('b')] }))).toEqual([{ action: 'moved-earlier', subject: 'Part c' }]);
    expect(scopeChanges(shape({ queued: [p('a')] }), shape({ queued: [p('a'), p('b')] }), { restored: ['b'] })).toEqual([{ action: 'restored', subject: 'Part b' }]);
  });

  it('measures one write on the book as it was and as it left it, and marks a part a phone does not see', () => {
    const key = 'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123456789';
    const withA = stampSet(queued('a'), { [outField('lead')]: ['A'] }, 2);
    expect(bookScopeChanges('lead', withA, withA)).toEqual([]);
    expect(bookScopeChanges('lead', withA, stampSet(withA, { [outField('lead')]: ['B'] }, 3))).toEqual([{ action: 'out-of-scope', subject: 'B' }, { action: 'back-in-scope', subject: 'A' }]);
    // Withheld by its brief: the whole row's decision, as `phoneScopesOf` makes it.
    const secret = withQueued(withA, 'lead', part('s', { title: 'Deploy', brief: `push with ${key}` }), 4);
    expect(bookScopeChanges('lead', withA, secret)).toEqual([{ action: 'queued', subject: 'Deploy', withheld: true }]);
    expect(scopeReceiptTravelling({ sessionId: 'lead', at: 4, changes: bookScopeChanges('lead', withA, secret) }, () => true).changes).toEqual([{ action: 'queued', subject: WITHHELD_CHANGE_PART }]);
    expect(bookScopeChanges('lead', queued('a', 'b', 'c'), withMoved(queued('a', 'b', 'c'), 'lead', 'c', -1, 5), { moved: 'c' })).toEqual([{ action: 'moved-earlier', subject: 'Part c' }]);
    // One operation's writes, listed by kind.
    expect(orderedScopeChanges([{ action: 'queued', subject: 'B' }, { action: 'added', subject: 'A' }, { action: 'queued', subject: 'C' }]).map((c) => c.subject)).toEqual(['A', 'B', 'C']);
  });

  it('leaves this computer with a title or line holding a key shape withheld, its action and place kept', () => {
    const key = 'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123456789';
    const receipt = { sessionId: 'lead', at: 5, changes: [
      { action: 'added' as const, subject: `Push with ${key}` }, { action: 'queued' as const, subject: 'Write B' }, { action: 'out-of-scope' as const, subject: `Never ${key}` },
    ] };
    const out = scopeReceiptTravelling(receipt, () => true);
    expect(out.changes).toEqual([{ action: 'added', subject: WITHHELD_CHANGE_PART }, { action: 'queued', subject: 'Write B' }, { action: 'out-of-scope', subject: WITHHELD_CHANGE_LINE }]);
    expect(JSON.stringify(out)).not.toContain(key);
    const plain = { sessionId: 'lead', at: 5, changes: [{ action: 'queued' as const, subject: 'Write B' }] };
    expect(scopeReceiptTravelling(plain, () => true)).toBe(plain);
    const messages = [{ id: 'm1', text: 'hi' }, { id: 'm2', scope: receipt }, { id: 'm3', scope: plain }];
    const travelling = scopeReceiptsTravelling(messages, () => true);
    expect(travelling[0]).toBe(messages[0]);
    expect(travelling[2]).toBe(messages[2]);
    expect(JSON.stringify(travelling)).not.toContain(key);
    // A part started directly into a session that is not shared off this computer is not named, nor is its session.
    const started = { sessionId: 'lead', at: 6, changes: [addedChange('Shared part', 'c1'), addedChange('Private part', 'c2')] };
    expect(scopeReceiptTravelling(started, (id) => id === 'c1').changes).toEqual([{ action: 'added', subject: 'Shared part', session: 'c1' }, { action: 'added', subject: WITHHELD_CHANGE_PART }]);
  });

  it('is measured on the rows of the one rule, not on where a part stands', () => {
    const facts: ScopeFacts = { sessions: [session('lead'), session('c1', { hostId: 'lead', state: 'running' })], links: [{ parentId: 'lead', childId: 'c1', kind: 'delegate' }] };
    const working = scopeShape(scopeView('lead', undefined, facts));
    const done = scopeShape(scopeView('lead', undefined, { ...facts, sessions: [session('lead'), session('c1', { hostId: 'lead', state: 'done' })] }));
    expect(working).toEqual(done);
    expect(scopeChangeCount(1)).toBe('1 change');
    expect(scopeChangeCount(4)).toBe('4 changes');
  });
});

describe('when the plan last changed, and the header button', () => {
  it('keeps the latest change only, and reads green until that change was seen', () => {
    let book = withChanged({}, 's', 5, 1);
    expect(scopeOf(book, 's').changedAt).toBe(5);
    expect(withChanged(book, 's', 3, 2)).toBe(book);
    book = withChanged(book, 's', 9, 3);
    expect(scopeOf(book, 's').changedAt).toBe(9);
    expect(scopeChangedUnseen(scopeOf(book, 's'), undefined)).toBe(true);
    expect(scopeChangedUnseen(scopeOf(book, 's'), 5)).toBe(true);
    expect(scopeChangedUnseen(scopeOf(book, 's'), 9)).toBe(false);
    expect(scopeChangedUnseen(scopeOf({}, 's'), undefined)).toBe(false);
  });

  it('names the part that waits on the user, which wins over new changes', () => {
    const facts = (state: ScopeSession['state']): ScopeFacts => ({ sessions: [session('lead'), session('c1', { title: 'Stage editor', hostId: 'lead', state })], links: [{ parentId: 'lead', childId: 'c1', kind: 'delegate' }] });
    const data = { sessionId: 'lead', queued: [], problems: {}, roles: { c1: 'design' }, outOfScope: [] };
    const waiting = scopeView('lead', data, facts('attention'));
    expect(scopeButtonLabel(waiting, false, true)).toBe('Show Scope of Work · Stage editor needs your approval');
    const working = scopeView('lead', data, facts('running'));
    expect(scopeButtonLabel(working, false, true)).toBe('Show Scope of Work · New changes');
    expect(scopeButtonLabel(working, true, false)).toBe('Hide Scope of Work');
    expect(scopeView('lead', { ...data, roles: {} }, facts('attention')).rows[0]!.dot).toBe('amber');
    expect(scopeButtonLabel(scopeView('lead', { ...data, roles: {} }, facts('attention')), false, false)).toBe('Show Scope of Work · Stage editor needs you');
  });
});
