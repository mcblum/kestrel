import { describe, expect, it } from 'vitest';
import type { Link, SessionState } from '@kestrel/agent-contract/core';
import { nextToAsk, readAlong, readAlongMany, readOnOpen, SEEN_BATCH, seenBatches, settledLooks, unreadAlong, unreadOf } from './read-along.ts';

const link = (parentId: string, childId: string, kind: Link['kind'] = 'delegate'): Link => ({ id: `${parentId}-${childId}`, parentId, childId, kind });
const session = (id: string, activity: number, state: SessionState = 'done') => ({ id, state, updatedAt: activity, lastActivityAt: activity });

describe('what a session row’s Mark as read takes along', () => {
  const links = [link('top', 'a'), link('a', 'a1'), link('top', 'moved', 'handoff'), link('top', 'forked', 'fork')];

  it('is the session and its delegate subtree, never a handoff or a fork', () => {
    expect(readAlong('top', { links, workstreams: [] })).toEqual(['top', 'a', 'a1']);
    expect(readAlong('a', { links, workstreams: [] })).toEqual(['a', 'a1']);
    expect(readAlong('a1', { links, workstreams: [] })).toEqual(['a1']);
  });

  it('for a workstream’s lead, every session of the workstream and what is under each', () => {
    const workstreams = [{ sessionIds: ['top', 'other', 'third'] }];
    const withOther = [...links, link('other', 'o1')];
    expect(readAlong('top', { links: withOther, workstreams })).toEqual(['top', 'a', 'a1', 'other', 'o1', 'third']);
    // A member that does not lead takes only its own subtree.
    expect(readAlong('other', { links: withOther, workstreams })).toEqual(['other', 'o1']);
  });

  it('visits overlapping project roots and nested workstreams once, even through cycles', () => {
    expect(readAlongMany(['top', 'a', 'second'], {
      links: [...links, link('remote', 'deep'), link('deep', 'top')],
      workstreams: [{ sessionIds: ['a1', 'remote'] }],
    })).toEqual(['top', 'a', 'a1', 'remote', 'deep', 'second']);
  });

  it('opening a session reads it and the unread sessions under it, but not one held unread by hand', () => {
    const sessions = [session('top', 10, 'running'), session('a', 20), session('a1', 30), session('busy', 40, 'running')];
    const input = { sessions, links: [...links, link('top', 'busy')], workstreams: [] };

    // The lead was read already: only what is under it is asked for.
    expect(readOnOpen('top', input, { top: 10, a: 5 })).toEqual(['a', 'a1']);
    // Working, the lead is still looked at up to now.
    expect(readOnOpen('top', input, { top: 5, a: 20, a1: 30 })).toEqual(['top']);
    expect(readOnOpen('top', input, { top: 10, a: 5 }, new Set(['a1']))).toEqual(['a']);
    // Each one marked unread by hand stays, not only the last.
    expect(readOnOpen('top', input, { top: 10, a: 5 }, new Set(['a', 'a1']))).toEqual([]);
    // Held itself, the open session stays unread; what is under it is still read.
    expect(readOnOpen('top', input, { top: 5, a: 20 }, new Set(['top']))).toEqual(['a1']);
    expect(readOnOpen('a1', input, { a1: 30 })).toEqual([]);
    expect(readOnOpen('gone', input, {})).toEqual([]);
  });

  it('never asks twice for a session whose request is still out, whatever changes meanwhile', () => {
    const sessions = Array.from({ length: SEEN_BATCH + 2 }, (_, n) => session(`s${n}`, 10));
    const ids = sessions.map((s) => s.id);
    const asked = new Set<string>();

    const first = nextToAsk(ids, sessions, asked);
    for (const key of first.keys) asked.add(key);
    // Before the answer: the lead did something more, and the window is told.
    const later = sessions.map((s) => (s.id === 's0' ? session('s0', 20) : s));
    const second = nextToAsk(ids, later, asked);
    for (const key of second.keys) asked.add(key);

    expect(first.ids).toEqual(ids.slice(0, SEEN_BATCH));
    // Only the lead's new activity and what the first request had no room for.
    expect(second.ids).toEqual(['s0', `s${SEEN_BATCH}`, `s${SEEN_BATCH + 1}`]);
    expect(nextToAsk(ids, later, asked).ids).toEqual([]);
    // A failed request is forgotten, and asked for again.
    for (const key of second.keys) asked.delete(key);
    expect(nextToAsk(ids, later, asked).ids).toEqual(second.ids);
  });

  it('reads a session again when another device marked it unread and it is reopened with no new activity', () => {
    const sessions = [session('top', 10), session('a', 20)];
    const input = { sessions, links: [link('top', 'a')], workstreams: [] };
    const asked = new Set<string>();
    const open = (seen: Record<string, number>) => {
      for (const key of settledLooks(asked, sessions, seen)) asked.delete(key);
      const next = nextToAsk(readOnOpen('top', input, seen), sessions, asked);
      for (const key of next.keys) asked.add(key);
      return next.ids;
    };

    // Opened and asked for; until the record answers, nothing is asked twice.
    expect(open({})).toEqual(['top', 'a']);
    expect(open({})).toEqual([]);
    // The record takes both, and the looks are forgotten.
    expect(open({ top: 10, a: 20 })).toEqual([]);
    expect([...asked]).toEqual([]);
    // Another device marks the lead, then the child, unread: reopening reads each again.
    expect(open({ top: 0, a: 20 })).toEqual(['top']);
    expect(open({ top: 10, a: 0 })).toEqual(['a']);
    // A look at activity the session has moved on from, or at a session that is gone, is forgotten too.
    expect(settledLooks(new Set(['top:5', 'gone:1']), sessions, {})).toEqual(['top:5', 'gone:1']);
  });

  it('asks for a large stack in batches the server takes', () => {
    const ids = Array.from({ length: SEEN_BATCH * 2 + 1 }, (_, n) => `s${n}`);

    const batches = seenBatches(ids);

    expect(batches.map((batch) => batch.length)).toEqual([SEEN_BATCH, SEEN_BATCH, 1]);
    expect(batches.flat()).toEqual(ids);
    expect(seenBatches([])).toEqual([]);
  });

  it('marks only those unread now, in sight, and nothing before the first run', () => {
    const sessions = [session('top', 10), session('a', 20), session('a1', 30), session('busy', 40, 'running'), session('asks', 50, 'attention')];
    const seen = { top: 10, a: 5 };
    expect(unreadAlong('top', { sessions, links, workstreams: [] }, seen)).toEqual(['a', 'a1']);
    expect(unreadOf(['top', 'a', 'gone', 'busy', 'asks'], sessions, seen)).toEqual(['a']);
    expect(unreadAlong('top', { sessions, links, workstreams: [] }, null)).toEqual([]);
  });
});
