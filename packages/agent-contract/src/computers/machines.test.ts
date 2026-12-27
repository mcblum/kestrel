// What another machine sends is read through these parsers only (machines.ts), and the line a remote
// conversation shows when its copy is behind and its machine did not answer.
import { describe, expect, it } from 'vitest';
import { asOpenCards, asHeadRecord, chunksToRead, conversationStamp, asRemotePage, asRemotePatch, notAnsweredText, notReachedSettings, paneOnItsOwnScreen } from './machines.ts';

describe('notAnsweredText', () => {
  const at = new Date(2026, 10, 25, 14, 2).getTime();
  const time = new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  it('says as of when this computer last read it, naming the day when it was not today', () => {
    expect(notAnsweredText('Mac mini', at, at + 60_000)).toBe(`Mac mini did not answer. Shown as of ${time}; anything newer is still on Mac mini.`);
    expect(notAnsweredText('Mac mini', at, at + 2 * 86_400_000)).toMatch(new RegExp(`^Mac mini did not answer\\. Shown as of .+, ${time}; anything newer is still on Mac mini\\.$`));
    expect(notAnsweredText('Mac mini', null)).toBe('Mac mini did not answer. Anything newer than what is shown is still on Mac mini.');
    expect(notAnsweredText('Mac mini', at, at)).not.toMatch(/asleep/);
  });
});

describe('what another machine sends', () => {
  it('a page keeps only messages, and is refused when it is not a page', () => {
    expect(asRemotePage({ messages: [{ id: 'm1', author: 'agent', time: '', text: 'hi' }, { author: 'robot', text: 'x' }, 'junk'], before: null, total: 1 })).toEqual({ messages: [{ id: 'm1', author: 'agent', time: '', text: 'hi' }], before: null, total: 1 });
    expect(asRemotePage({ messages: [], before: 7, total: 1 })).toBeNull();
    expect(asRemotePage(null)).toBeNull();
  });

  it('a live patch keeps what a window draws of the session, drops what does not read as it, and never the agent’s raw output', () => {
    expect(asRemotePatch({ messages: [{ id: 'm1', author: 'agent', time: '', text: 'hi' }], status: 'Thinking…', files: [{ path: 'no-status' }], agentOutput: 'x', removedMessages: ['m0', 3] })).toEqual({ messages: [{ id: 'm1', author: 'agent', time: '', text: 'hi' }], status: 'Thinking…', files: [], removedMessages: ['m0'] });
    expect(asRemotePatch({ files: [] })).toEqual({ files: [] });
    expect(asRemotePatch({ agentOutput: 'x' })).toBeNull();
  });
});

describe('a remote session’s open cards', () => {
  const head = { id: 'child', title: 'Build', agent: 'codex', state: 'attention', createdAt: 1, updatedAt: 2 };
  const read = (extra: object) => asHeadRecord({ kind: 'head', machine: { id: 'worker' }, session: { ...head, ...extra } })!.head;

  it('carries the scheduled workspace marker without accepting other purposes', () => {
    expect(read({ scheduledWorkspace: true }).scheduledWorkspace).toBe(true);
    expect(read({ scheduledWorkspace: 'yes' }).scheduledWorkspace).toBeUndefined();
  });

  it('keeps only valid references and never redirects a placed card to its holder', () => {
    const openCards = {
      suggestions: [{ id: 'tag', payload: {} }, { id: 'gate', kind: 'factory-gate' }, { id: 'odd', kind: 'Not a kind' }, { id: 'design', about: 'secret' }, { id: 'bad', about: 4 }],
      reviews: [{ reviewerId: 'r', cardId: 'round', findings: [] }, { reviewerId: 'secret', cardId: 'other' }, { reviewerId: 'r2', endMark: 7 }],
      next: [], todos: 'tasks',
    };
    expect(asOpenCards(openCards, new Set(['r']))).toEqual({
      suggestions: [{ id: 'tag' }, { id: 'gate', kind: 'factory-gate' }, { id: 'odd' }], reviews: [{ reviewerId: 'r', cardId: 'round' }], todos: 'tasks',
    });
    expect(read({ pendingInputIds: [false, 'ask', ''] }).pendingInputIds).toEqual(['ask']);
  });

  it('keeps the other sessions of a card, and those it settled, only where they are published', () => {
    const openCards = { suggestions: [{ id: 's', about: 'a', also: ['b', 'secret', 4] }, { id: 't', also: ['secret'] }], settled: [{ about: 'a', through: 5 }, { about: 'secret', through: 5 }, { about: 'b', through: 'soon' }] };
    expect(asOpenCards(JSON.parse(JSON.stringify(openCards)), new Set(['a', 'b']))).toEqual({ suggestions: [{ id: 's', about: 'a', also: ['b'] }, { id: 't' }], settled: [{ about: 'a', through: 5 }] });
    expect(asOpenCards({ settled: [{ about: 'a', through: 5 }] })).toEqual({ settled: [{ about: 'a', through: 5 }] });
  });

  it('reads where an import came from, and drops one that does not read as it', () => {
    const importedFrom = { origin: 'Codex', at: 5, continuedAt: 6, filedAt: 7 };
    expect(read(JSON.parse(JSON.stringify({ importedFrom }))).importedFrom).toEqual(importedFrom);
    expect(read({ importedFrom: { origin: 'Codex', at: 5, continuedAt: 'soon', folder: '/x' } }).importedFrom).toEqual({ origin: 'Codex', at: 5 });
    for (const bad of [undefined, 'Codex', { origin: 'Codex' }, { at: 5 }, { origin: 4, at: 5 }]) expect(read({ importedFrom: bad })).not.toHaveProperty('importedFrom');
  });

  it('reads how its last reply ended and its newest request, and drops what is neither', () => {
    const lastReply = { id: 'm9', text: 'Which database?' };
    const requestRef = { host: 'gitlab', number: 12, url: 'https://git.example.test/shop/-/merge_requests/12' };
    expect(read(JSON.parse(JSON.stringify({ lastReply, requestRef })))).toMatchObject({ lastReply, requestRef });
    const old = read({});
    expect([old.lastReply, old.requestRef]).toEqual([undefined, undefined]);
    expect(read({ archived: true, lastReply, requestRef })).toMatchObject({ requestRef });
    expect(read({ archived: true, lastReply, requestRef })).not.toHaveProperty('lastReply');
    for (const bad of ['x', { ...requestRef, url: 'javascript:alert(1)' }, { ...requestRef, number: 0 }, { ...requestRef, host: 'other' }]) expect(read({ requestRef: bad })).not.toHaveProperty('requestRef');
    expect(read({ lastReply: { id: 'm9' } })).not.toHaveProperty('lastReply');
  });

  it('keeps archived and older heads free of decision references', () => {
    const archived = read({ archived: true, openCards: { next: 'next' }, pendingInputIds: ['approval'] });
    for (const row of [read({}), archived]) {
      expect(row.openCards).toBeUndefined();
      expect(row.pendingInputIds).toBeUndefined();
    }
  });
});

describe('a head’s model and mode (issue 79)', () => {
  const head = { id: 's1', title: 'Fix it', agent: 'codex', state: 'done', createdAt: 1, updatedAt: 2 };
  const record = (session: Record<string, unknown>) => asHeadRecord({ kind: 'head', machine: { id: 'mini-1', name: 'Mac mini' }, session });

  it('keeps them when they read as a model and a mode, effort and fast mode included', () => {
    expect(record({ ...head, settings: { model: 'gpt-5', permission: 'bypass', effort: 'high', fast: true } })!.head.settings).toEqual({ model: 'gpt-5', permission: 'bypass', effort: 'high', fast: true });
  });

  it('leaves them out when they do not, or when an older machine never said them', () => {
    expect(record({ ...head, settings: { model: 'gpt-5', permission: 'everything' } })!.head).not.toHaveProperty('settings');
    expect(record({ ...head, settings: 'auto' })!.head).not.toHaveProperty('settings');
    expect(record(head)!.head).not.toHaveProperty('settings');
  });

  it('says why they cannot be changed while their computer cannot be reached', () => {
    expect(notReachedSettings('Mac mini')).toBe("Mac mini cannot be reached, so this session's model and mode cannot be changed from here now. Try again when it is back.");
  });
});

describe('a head archived along with another (issue 123)', () => {
  const base = { id: 's1', title: 'Hi', agent: 'claude', state: 'done', project: null, repos: [], createdAt: 1, updatedAt: 2 };
  const record = (session: Record<string, unknown>) => asHeadRecord({ kind: 'head', machine: { id: 'mini-1', name: 'Mac mini' }, session })!.head;

  it('says which archive took it, only on an archived head and only as an id', () => {
    expect(record({ ...base, archived: true, archivedWith: 'top' })).toMatchObject({ archived: true, archivedWith: 'top' });
    expect(record({ ...base, archivedWith: 'top' })).not.toHaveProperty('archivedWith');
    expect(record({ ...base, archived: true, archivedWith: 7 })).not.toHaveProperty('archivedWith');
    expect(record({ ...base, archived: true })).not.toHaveProperty('archivedWith');
  });
});

describe('a head’s chunk marks (a message changed in place)', () => {
  const head = { id: 's1', title: 'Fix it', agent: 'codex', state: 'done', createdAt: 1, updatedAt: 2, lastActivityAt: 2, messages: 120, chunks: 3 };
  const record = (session: Record<string, unknown>) => asHeadRecord({ kind: 'head', machine: { id: 'mini-1', name: 'Mac mini' }, session })!.head;

  it('keeps one short mark per chunk, and nothing else', () => {
    expect(record({ ...head, marks: ['a1', 'b2', 'c3'] }).marks).toEqual(['a1', 'b2', 'c3']);
    expect(record({ ...head, marks: ['a1', 'b2'] })).not.toHaveProperty('marks');
    expect(record({ ...head, marks: ['a1', 'b|2', 'c3'] })).not.toHaveProperty('marks');
    expect(record(head)).not.toHaveProperty('marks');
  });

  it('counts in the stamp, which stays as it was for a head without them', () => {
    expect(conversationStamp(record(head))).toBe('2|120|3');
    expect(conversationStamp(record({ ...head, marks: ['a1', 'b2', 'c3'] }))).toBe('2|120|3|a1.b2.c3');
  });

  it('says which chunks to read again: the changed and the new, or as before without marks on both sides', () => {
    const marked = { chunks: 3, marks: ['a1', 'XX', 'c3'] };
    expect(chunksToRead({ stamp: '2|120|3|a1.b2.c3', chunks: 3 }, marked)).toEqual([1]);
    expect(chunksToRead({ stamp: '2|90|2|a1.b2', chunks: 2 }, marked)).toEqual([1, 2]);
    // Kept before heads had marks: an early chunk may have changed in place since, so all of it, once.
    expect(chunksToRead({ stamp: '2|90|2', chunks: 2 }, marked)).toEqual([0, 1, 2]);
    // A head from an older machine, with no marks: the last kept chunk and the new ones.
    expect(chunksToRead({ stamp: '2|120|3|a1.b2.c3', chunks: 3 }, { chunks: 3 })).toEqual([2]);
    // Nothing kept, a part read, or fewer chunks now: all of them.
    expect(chunksToRead(null, marked)).toEqual([0, 1, 2]);
    expect(chunksToRead({ stamp: '', chunks: 0 }, marked)).toEqual([0, 1, 2]);
    expect(chunksToRead({ stamp: '2|200|5', chunks: 5 }, marked)).toEqual([0, 1, 2]);
  });
});

describe('what stays on the computer a session runs on', () => {
  it('names the pane and the computer', () => {
    expect(paneOnItsOwnScreen('browser', 'Mac mini')).toBe('The browser pane is Mac mini’s own screen, which its agent drives, so it is not drawn on this one.');
    expect(paneOnItsOwnScreen('simulator', 'Mac mini')).toBe('The simulator is Mac mini’s own screen, which its agent drives, so it is not drawn on this one.');
  });
});
