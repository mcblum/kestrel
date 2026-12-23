import { describe, expect, test } from 'vitest';
import { owedSessions, readableSessions, type Candidate } from './owed.ts';

const MINUTE = 60_000;
const s = (id: string, at: number, extra: Partial<Candidate> = {}): Candidate => ({ id, state: 'done', startedIn: null, landedIn: null, updatedAt: at, lastActivityAt: at, ...extra });
const none = { links: [], keptOff: [], includeImported: false };

describe('what Bearings owes', () => {
  test('in scope, past its mark, not working and quiet: newest first; the rest pending', () => {
    const owed = owedSessions({
      ...none,
      sessions: [s('old', 50), s('a', 100), s('b', 200), s('read', 300), s('busy', 400, { state: 'attention' }), s('fresh', 10 * MINUTE)],
      marks: new Map([['read', { through: 300 }]]),
      since: 100,
      now: 10 * MINUTE + 1,
      quietMs: 5 * MINUTE,
    });
    expect(owed.due).toEqual(['b', 'a']);
    expect(owed.pending.map((p) => p.id)).toEqual(['fresh', 'busy', 'b', 'a']);
  });

  test('a session active again after its reading is owed again', () => {
    const owed = owedSessions({ ...none, sessions: [s('x', 500)], marks: new Map([['x', { through: 300 }]]), since: 0, now: 1e9, quietMs: 0 });
    expect(owed.due).toEqual(['x']);
  });

  test('a delegate child is read only when its parent is not', () => {
    const sessions = [s('parent', 1), s('child', 1), s('rev', 1, { review: { key: 'k' } as never }), s('revchild', 1)];
    const links = [
      { parentId: 'parent', childId: 'child', kind: 'delegate' as const },
      { parentId: 'rev', childId: 'revchild', kind: 'delegate' as const },
    ];
    expect(readableSessions({ sessions, links, keptOff: [], includeImported: false }).map((c) => c.id)).toEqual(['parent', 'rev', 'revchild']);
  });

  test('scripted onboarding conversations stay out until the user starts chatting', () => {
    const sessions = [s('sample', 1, { purpose: 'onboarding' }), s('live', 2, { purpose: 'onboarding-live' })];
    expect(readableSessions({ ...none, includeImported: true, sessions }).map(s => s.id)).toEqual(['live']);
  });

  test('a handoff is not a child: both are read', () => {
    const sessions = [s('from', 1), s('to', 1)];
    expect(readableSessions({ sessions, links: [{ parentId: 'from', childId: 'to', kind: 'handoff' }], keptOff: [], includeImported: false }).map((c) => c.id)).toEqual(['from', 'to']);
  });

  test('kept off: a project kept off, and "none" for sessions with no project', () => {
    const sessions = [s('p', 1, { startedIn: 'p1' }), s('landed', 1, { startedIn: 'p2', landedIn: 'p1' }), s('loose', 1), s('kept', 1, { startedIn: 'p2' })];
    expect(readableSessions({ sessions, links: [], keptOff: ['p1', 'none'], includeImported: false }).map((c) => c.id)).toEqual(['kept']);
  });

  test('an imported session is read once carried on, or when included', () => {
    const imported = { origin: 'Codex', id: 'x', at: 1, importId: 'i' } as never;
    const sessions = [s('imp', 1, { importedFrom: imported }), s('carried', 1, { importedFrom: { ...(imported as object), continuedAt: 2 } as never })];
    expect(readableSessions({ sessions, links: [], keptOff: [], includeImported: false }).map((c) => c.id)).toEqual(['carried']);
    expect(readableSessions({ sessions, links: [], keptOff: [], includeImported: true }).map((c) => c.id)).toEqual(['imp', 'carried']);
  });
});
