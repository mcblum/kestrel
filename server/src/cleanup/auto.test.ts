import { describe, expect, it } from 'vitest';
import { DEFAULT_AUTO_REMOVAL, type AutoRemoval } from '@kestrel/settings';
import { DISK_URGENT_BYTES, DISK_WARN_BYTES, type DiskNotice } from '@kestrel/agent-contract/computers';
import { sizeText } from '@kestrel/agent-contract/computers';
import { KEPT_FOR_RETRY, type AutoFacts } from '@kestrel/agent-contract/delegation';
import { AutoCleanup, type CleanupOutcome } from './auto.ts';
import { cleanupWords, DiskWatch } from './disk-watch.ts';

const DAY = 24 * 60 * 60 * 1000;
const NOW = 100 * DAY;
const GB = 1024 ** 3;
const fact = (sessionId: string, over: Partial<AutoFacts> = {}): AutoFacts => ({ sessionId, state: 'done', merged: false, archived: true, lastActivityAt: NOW - 2 * DAY, uncommitted: 0, unpushed: 0, guestWriting: false, reviewOpen: false, workflowRunning: false, foreman: false, mergeRemoves: false, ...over });

function world(opts: { auto?: Partial<AutoRemoval>; kind?: 'app' | 'node'; facts?: AutoFacts[]; free?: number[] } = {}) {
  const removed: string[] = [];
  let free = opts.free ?? [];
  const cleanup = new AutoCleanup({
    kind: opts.kind ?? 'node',
    auto: async () => ({ ...DEFAULT_AUTO_REMOVAL, ...opts.auto }),
    facts: async () => opts.facts ?? [],
    remove: async (id) => {
      if (id === 'fails') throw new Error('It is still working.');
      removed.push(id);
      free = free.slice(1);
    },
    freeBytes: () => free[0] ?? null,
    now: () => NOW,
    log: () => undefined,
    registry: null,
  });
  return { cleanup, removed };
}

describe('the automatic removal', () => {
  it('on a node by default, removes what is safe and keeps what is not, saying why', async () => {
    const { cleanup, removed } = world({ facts: [fact('a'), fact('b', { unpushed: 2 }), fact('fails')] });
    const outcome = await cleanup.now({ ignoreIdle: false, force: false, untilFree: false });
    expect(removed).toEqual(['a']);
    expect(outcome.kept).toEqual([{ sessionId: 'b', reason: 'archived', why: 'Kept: 2 commits on its branch were never pushed.' }]);
    expect(outcome.failed).toEqual([{ sessionId: 'fails', reason: 'It is still working.' }]);
    await cleanup.close();
  });

  it('on a desktop with both switches off, takes only what the user asked for: Complete, Archive, a merge clean-up’s removal', async () => {
    const idle = fact('idle', { archived: false, lastActivityAt: NOW - 30 * DAY });
    const merged = fact('merged', { archived: false, merged: true });
    const asked = [fact('archived'), fact('complete', { archived: false, complete: true, lastActivityAt: NOW - 60_000 }), fact('policy', { archived: false, merged: true, mergeRemoves: true })];
    const off = world({ kind: 'app', auto: { idle: false }, facts: [idle, merged, ...asked] });
    const outcome = await off.cleanup.now({ ignoreIdle: false, force: false, untilFree: false });
    expect(outcome.off).toBe(true);
    expect(off.removed.sort()).toEqual(['archived', 'complete', 'policy']);
    await off.cleanup.close();
    // A low disk does not widen it there either.
    const low = world({ kind: 'app', auto: { idle: false }, facts: [fact('fresh', { archived: false, lastActivityAt: NOW - 60_000 }), idle] });
    expect((await low.cleanup.now({ ignoreIdle: true, force: false, untilFree: false })).removed).toEqual([]);
    expect(cleanupWords(await low.cleanup.now({ ignoreIdle: true, force: false, untilFree: false }), sizeText)).toBe('Kestrel does not remove worktrees for a low disk on this computer (Settings → Git).');
    await low.cleanup.close();
    // Forced, or with the switch on, idle and merged go too.
    const forced = world({ kind: 'app', auto: { idle: false }, facts: [idle, merged] });
    expect((await forced.cleanup.now({ ignoreIdle: false, force: true, untilFree: false })).removed.sort()).toEqual(['idle', 'merged']);
    await forced.cleanup.close();
    const on = world({ kind: 'app', auto: { desktop: true, idle: true }, facts: [idle, merged] });
    expect((await on.cleanup.now({ ignoreIdle: false, force: false, untilFree: false })).removed.sort()).toEqual(['idle', 'merged']);
    await on.cleanup.close();
  });

  it('removes idle worktrees on every computer by their own switch, never one a failed run keeps for a retry', async () => {
    const old = { archived: false, lastActivityAt: NOW - 8 * DAY };
    const facts = [fact('idle', old), fact('changed', { ...old, uncommitted: 1 }), fact('retry', { ...old, keptForRetry: true }), fact('recent', { archived: false, lastActivityAt: NOW - 6 * DAY })];
    const ask = { ignoreIdle: false, force: false, untilFree: false };
    for (const kind of ['app', 'node'] as const) {
      const on = world({ kind, facts });
      expect((await on.cleanup.now(ask)).kept).toEqual([
        { sessionId: 'changed', reason: 'idle', why: 'Kept: 1 file in it is not committed.' },
        { sessionId: 'retry', reason: 'idle', why: KEPT_FOR_RETRY },
      ]);
      expect(on.removed).toEqual(['idle']);
      await on.cleanup.close();
      const off = world({ kind, auto: { idle: false }, facts });
      expect((await off.cleanup.now(ask)).removed).toEqual([]);
      await off.cleanup.close();
    }
  });

  it('a dry run removes nothing', async () => {
    const { cleanup, removed } = world({ facts: [fact('a')] });
    expect((await cleanup.now({ ignoreIdle: false, force: true, untilFree: false, dryRun: true })).removed).toEqual(['a']);
    expect(removed).toEqual([]);
    await cleanup.close();
  });

  it('on low disk stops once the disk is above the warn line, oldest first', async () => {
    const { cleanup, removed } = world({ facts: [fact('new', { lastActivityAt: NOW - DAY }), fact('old', { lastActivityAt: NOW - 9 * DAY }), fact('mid', { lastActivityAt: NOW - 5 * DAY })], free: [GB, 2 * GB, DISK_WARN_BYTES, DISK_WARN_BYTES] });
    const outcome = await cleanup.now({ ignoreIdle: true, force: false, untilFree: true });
    expect(removed).toEqual(['old', 'mid']);
    expect(outcome.freedBytes).toBe(DISK_WARN_BYTES - GB);
    await cleanup.close();
  });
});

describe('the disk watch', () => {
  const outcome = (over: Partial<CleanupOutcome> = {}): CleanupOutcome => ({ off: false, removed: [], kept: [], failed: [], freedBytes: null, ...over });

  it('publishes a notice once per rise, runs the clean-up at urgent, and clears it when the disk is fine', async () => {
    let free = 50 * GB;
    const published: (DiskNotice | null)[] = [];
    let urgent = 0;
    let changes = 0;
    const watch = new DiskWatch({ freeBytes: () => free, machine: () => 'Worker node 1', running: () => false, urgent: async () => (urgent++, outcome({ removed: ['a'], freedBytes: 3 * GB })), publish: (n) => published.push(n) }, sizeText);
    watch.onLevelChange(() => changes++);
    await watch.check();
    expect(published).toEqual([]);
    free = 10 * GB;
    await watch.check();
    await watch.check();
    expect(published).toEqual([{ key: '1', machine: 'Worker node 1', level: 'warn', freeBytes: 10 * GB, cleanup: '' }]);
    free = DISK_URGENT_BYTES - 1;
    await watch.check();
    expect(urgent).toBe(1);
    expect(published.at(-1)).toMatchObject({ key: '2', level: 'urgent', cleanup: 'Kestrel removed 1 worktree whose work is safe elsewhere and freed 3.0 GB.' });
    free = 50 * GB;
    await watch.check();
    expect(published.at(-1)).toBeNull();
    expect(changes).toBe(3);
    watch.close();
  });

  it('says why the clean-up could not help', () => {
    expect(cleanupWords(outcome({ off: true }), sizeText)).toMatch(/does not remove worktrees for a low disk/);
    expect(cleanupWords(outcome({ kept: [{ sessionId: 'a', reason: 'idle', why: '' }] }), sizeText)).toBe('No worktree could be removed: 1 holds work that lives nowhere else.');
    expect(cleanupWords(outcome(), sizeText)).toBe('No worktree could be removed: none is safe to remove.');
  });

  it('says what it freed of artifacts first, and of worktrees only when it looked at them', () => {
    const artifacts = { versions: 2, bytes: 3 * GB };
    expect(cleanupWords(outcome({ artifacts }), sizeText)).toBe('Kestrel freed 3.0 GB of artifact files that are also on Kestrel Connect; they download again when opened.');
    expect(cleanupWords(outcome({ artifacts, removed: ['a'] }), sizeText)).toMatch(/^Kestrel freed 3\.0 GB of artifact files .* Kestrel removed 1 worktree/);
  });
});
