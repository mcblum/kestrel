import { describe, expect, it } from 'vitest';
import type { SessionView } from '@kestrel/agent-contract/core';
import { activityGarden, overviewSection, overviewSections } from './overview.ts';

type Row = Pick<SessionView, 'id' | 'state' | 'note' | 'landedIn' | 'request' | 'updatedAt'> & { lastActivityAt?: number };
const row = (id: string, over: Partial<Row> = {}): Row => ({ id, state: 'done', note: '', landedIn: null, request: null, updatedAt: 10, ...over });

describe('which Overview section a session is in', () => {
  it('puts a finished session the user has not looked at under Unread', () => {
    expect(overviewSection(row('a', { updatedAt: 10 }), { a: 5 })).toBe('unread');
    expect(overviewSection(row('a', { updatedAt: 10 }), {})).toBe('unread');
  });

  it('moves it to Recently done once it was looked at', () => {
    expect(overviewSection(row('a', { updatedAt: 10 }), { a: 10 })).toBe('done');
  });

  it('counts nothing unread before the first run has recorded what exists', () => {
    expect(overviewSection(row('a'), null)).toBe('done');
  });

  it('keeps waiting and running sessions in their own sections, looked at or not', () => {
    expect(overviewSection(row('a', { state: 'attention' }), {})).toBe('needs-you');
    expect(overviewSection(row('a', { state: 'attention', note: 'Failed · boom' }), {})).toBe('needs-you');
    expect(overviewSection(row('a', { state: 'running' }), {})).toBe('working');
  });

  it('lists unread work to review, or interrupted, under Unread; read, under its own status', () => {
    expect(overviewSection(row('a', { request: 'open' }), {})).toBe('unread');
    expect(overviewSection(row('a', { request: 'open' }), { a: 10 })).toBe('review');
    expect(overviewSection(row('a', { state: 'interrupted' }), {})).toBe('unread');
    expect(overviewSection(row('a', { state: 'interrupted' }), { a: 10 })).toBe('interrupted');
  });

  it('lists a read session whose work changed something but whose request is not open under Recently done', () => {
    expect(overviewSection(row('a', { landedIn: 'p' }), { a: 10 })).toBe('done');
    for (const request of ['merged', 'closed', 'draft'] as const) expect(overviewSection(row('a', { landedIn: 'p', request }), { a: 10 })).toBe('done');
  });
});

describe('the Overview sections', () => {
  it('lists each session once, needs you longest waiting first, the rest newest first', () => {
    const sessions = [row('n1', { state: 'attention', updatedAt: 5 }), row('n2', { state: 'attention', updatedAt: 1 }), row('u1', { updatedAt: 3 }), row('u2', { updatedAt: 8 }), row('d1', { updatedAt: 4 }), row('w', { state: 'running' })];
    const { rows, counts } = overviewSections(sessions, { d1: 4, u1: 1, u2: 2 });
    expect(rows['needs-you'].map((s) => s.id)).toEqual(['n2', 'n1']);
    expect(rows.unread.map((s) => s.id)).toEqual(['u2', 'u1']);
    expect(rows.done.map((s) => s.id)).toEqual(['d1']);
    expect(rows.working.map((s) => s.id)).toEqual(['w']);
    expect(counts).toEqual({ 'needs-you': 2, unread: 2, working: 1, review: 0, interrupted: 0, done: 1 });
  });

  it('orders working sessions by their latest activity, by the one rule of recency (issue 83)', () => {
    const { rows } = overviewSections([row('w-old', { state: 'running', updatedAt: 9, lastActivityAt: 2 }), row('w-new', { state: 'running', updatedAt: 1, lastActivityAt: 8 })], null);
    expect(rows.working.map((s) => s.id)).toEqual(['w-new', 'w-old']);
  });

  it('lists every finished session, newest first', () => {
    const done = Array.from({ length: 40 }, (_, i) => row(`d${i}`, { updatedAt: i }));
    const { rows, counts } = overviewSections(done, Object.fromEntries(done.map((s) => [s.id, s.updatedAt])));
    expect(rows.done).toHaveLength(40);
    expect(rows.done[0]!.id).toBe('d39');
    expect(counts.done).toBe(40);
  });
});

describe('unread parts of a delegation', () => {
  const delegate = (parentId: string, childId: string) => ({ parentId, childId, kind: 'delegate' as const });
  const unread = (sessions: Row[], links: Parameters<typeof overviewSections>[3], seen = {}) => {
    const { rows, counts } = overviewSections(sessions, seen, undefined, links);
    expect(counts.unread).toBe(rows.unread.length);
    return rows.unread.map((s) => s.id);
  };

  it('lists only the session at the top when it is unread too, however deep the parts are', () => {
    expect(unread([row('lead', { updatedAt: 12 }), row('part'), row('deep'), row('other')], [delegate('lead', 'part'), delegate('part', 'deep')])).toEqual(['lead', 'other']);
    expect(unread([row('lead'), row('part'), row('deep')], [delegate('lead', 'part'), delegate('part', 'deep')])).toEqual(['lead']);
    expect(unread([row('lead'), row('part', { state: 'running' }), row('deep')], [delegate('lead', 'part'), delegate('part', 'deep')])).toEqual(['lead']);
  });

  it('lists an unread part whose lead is read, at work, waiting or not listed', () => {
    const links = [delegate('lead', 'part')];
    expect(unread([row('lead'), row('part')], links, { lead: 10 })).toEqual(['part']);
    expect(unread([row('lead', { state: 'running' }), row('part')], links)).toEqual(['part']);
    expect(unread([row('lead', { state: 'attention' }), row('part')], links)).toEqual(['part']);
    expect(unread([row('part')], links)).toEqual(['part']);
  });

  it('keeps a part that waits on the user under Needs you', () => {
    const { rows } = overviewSections([row('lead'), row('part', { state: 'attention' })], {}, undefined, [delegate('lead', 'part')]);
    expect(rows['needs-you'].map((s) => s.id)).toEqual(['part']);
  });

  it('goes by delegations alone, and loses nothing to links that lead in a circle', () => {
    expect(unread([row('a'), row('b')], [{ parentId: 'a', childId: 'b', kind: 'handoff' }])).toHaveLength(2);
    expect(unread([row('a'), row('b')], [delegate('a', 'b'), delegate('b', 'a')])).toHaveLength(2);
  });
});

describe('activity garden', () => {
  it('keeps exactly thirty local days ending today, including empty days', () => {
    const now = new Date(2026, 10, 18, 12);
    const { days, peak } = activityGarden([], now);
    expect(peak).toBe(0);
    expect(days).toHaveLength(30);
    expect(days[0]!.key).toBe('2026-10-20');
    expect(days[29]!.key).toBe('2026-11-18');
    expect(new Set(days.map(d => d.key)).size).toBe(30);
  });

  it('counts a completed session once, excludes missing and future timestamps, and separates local days', () => {
    const now = new Date(2026, 10, 18, 12);
    const a = { id: 'a', completedAt: new Date(2026, 10, 18, 0, 1).getTime() };
    const { days, total, peak } = activityGarden([a, a, { id: 'b', completedAt: new Date(2026, 10, 17, 23, 59).getTime() }, { id: 'running' }, { id: 'future', completedAt: now.getTime() + 1 }, { id: 'old', completedAt: new Date(2026, 9, 19).getTime() }], now);
    expect(total).toBe(2);
    expect(peak).toBe(1);
    expect(days.find(d => d.key === '2026-11-18')?.sessions.map(s => s.id)).toEqual(['a']);
    expect(days.find(d => d.key === '2026-11-17')?.sessions.map(s => s.id)).toEqual(['b']);
    expect(days.find(d => d.key === '2026-10-19')).toBeUndefined();
  });
});
