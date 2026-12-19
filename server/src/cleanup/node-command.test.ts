import { describe, expect, test } from 'vitest';
import { parseNodeCleanup } from '@kestrel/agent-contract/shared/node-commands';
import type { CleanupOutcome } from './auto.ts';
import { artifactsLine, cleanupReport } from './node-command.ts';

const DAY = 24 * 60 * 60 * 1000;
const NOW = 100 * DAY;
const outcome = (o: Partial<CleanupOutcome>): CleanupOutcome => ({ off: false, removed: [], kept: [], failed: [], freedBytes: null, ...o });
const title = (id: string) => `Session ${id}`;
const size = (b: number) => `${b} B`;
const row = (sessionId: string, reason: 'merged' | 'complete' | 'idle' | null, bytes: number | null = 1000) => ({ sessionId, title: `Work ${sessionId}`, bytes, reason, lastActivityAt: NOW - 20 * DAY });

describe('kestrel node cleanup', () => {
  test('a dry run lists every worktree with its size and reason, what would go, what is kept and why', () => {
    const text = cleanupReport(outcome({ removed: ['a'], kept: [{ sessionId: 'b', reason: 'complete', why: 'Kept: 2 commits on its branch were never pushed.' }] }), { yes: false, allSafe: false }, [row('a', 'merged'), row('b', 'complete'), row('c', null, null)], title, size, NOW);
    expect(text).toContain('Work a (1000 B, Its pull request is merged): would be removed.');
    expect(text).toContain('Work b (1000 B, Its session is marked complete): Kept: 2 commits on its branch were never pushed.');
    expect(text).toContain('Work c: Kept: it was used recently.');
    expect(text).toContain('Nothing was removed. Run "kestrel node cleanup --yes"');
  });

  test('--yes says what went, what failed and what was freed', () => {
    const text = cleanupReport(outcome({ removed: ['a'], failed: [{ sessionId: 'c', reason: 'It is locked.' }], freedBytes: 2048 }), { yes: true, allSafe: false }, [row('a', 'merged')], title, size, NOW);
    expect(text).toContain('Work a (1000 B, Its pull request is merged): removed.');
    expect(text).toContain('Session c: could not be removed. It is locked.');
    expect(text).toContain('Freed 2048 B.');
    expect(text).not.toContain('Nothing was removed');
  });

  test('nothing to list, and nothing safe', () => {
    expect(cleanupReport(outcome({}), { yes: false, allSafe: false }, [], title, size, NOW)).toBe('There are no worktrees on this node.');
    expect(cleanupReport(outcome({}), { yes: false, allSafe: true }, [row('c', null)], title, size, NOW)).toContain('No worktree here is safe to remove.');
  });

  test('the socket takes only its two flags', () => {
    expect(parseNodeCleanup(undefined)).toEqual({ yes: false, allSafe: false });
    expect(parseNodeCleanup({ yes: true, allSafe: false })).toEqual({ yes: true, allSafe: false });
    expect(parseNodeCleanup({ yes: 'yes', allSafe: false })).toBeNull();
    expect(parseNodeCleanup(['--nope'])).toBeNull();
  });

  test('says which artifact files the low-disk pass would drop first, and nothing when there are none', () => {
    expect(artifactsLine({ versions: 2, bytes: 4096 }, size)).toBe('Artifacts: 2 artifact versions (4096 B) here are also on Kestrel Connect. When the disk is very low Kestrel drops these first and downloads them again when they are opened; nothing that is only here is dropped.');
    expect(artifactsLine({ versions: 0, bytes: 0 }, size)).toBeNull();
    expect(artifactsLine(null, size)).toBeNull();
  });
});
