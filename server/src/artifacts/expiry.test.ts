// Expiry (docs/designs/kestrel-artifacts.md, "Additions after approval", 2026-12-22): an optional time at which an
// artifact moves to Removed by itself, the account's like every stamped field, swept by whichever computer notices first.
import { mkdirSync, mkdtempSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { Refused } from '@kestrel/agent-contract/core';
import {
  artifactExpiryFrom,
  expiresAt,
  expiryRemoval,
  isRemoved,
  mergeArtifacts,
  removedAt,
  withField,
  type ArtifactMaker,
  type ArtifactRecord,
} from '@kestrel/agent-contract/artifacts';
import { artifactsKey } from './key.ts';
import { ArtifactStore } from './store.ts';
import { ArtifactTools, type ArtifactSession } from './tools.ts';
import { ArtifactUpkeep } from './upkeep.ts';
import type { Timers } from '../background/runner.ts';

const by: ArtifactMaker = { kind: 'session', session: 's1', agent: 'codex', title: 'Weekly report' };
const account = { kind: 'account' } as const;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2026, 11, 22, 12);

function store(clock: { now: number }) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-artifact-expiry-')));
  return { dir, store: new ArtifactStore(memoryPersistence(), dir, artifactsKey(dir, null), () => clock.now) };
}

describe('an expiry read from what an agent says', () => {
  it('takes a zoned date-time, a bare date as the end of that day, and days and hours from now', () => {
    expect(artifactExpiryFrom({}, T0)).toEqual({ none: true });
    expect(artifactExpiryFrom({ expires_at: '2027-01-15T17:00:00Z' }, T0)).toEqual({ at: Date.UTC(2027, 0, 15, 17) });
    expect(artifactExpiryFrom({ expires_at: '2027-01-15T09:30-08:00' }, T0)).toEqual({ at: Date.UTC(2027, 0, 15, 17, 30) });
    expect(artifactExpiryFrom({ expires_at: '2027-01-15' }, T0)).toEqual({ at: new Date(2027, 0, 15, 23, 59, 59, 999).getTime() });
    expect(artifactExpiryFrom({ expires_in_days: 7 }, T0)).toEqual({ at: T0 + 7 * DAY });
    expect(artifactExpiryFrom({ expires_in_days: 1, expires_in_hours: 6 }, T0)).toEqual({ at: T0 + 30 * HOUR });
    expect(artifactExpiryFrom({ expires_in_hours: '12' }, T0)).toEqual({ at: T0 + 12 * HOUR });
  });

  it('refuses with a reason: past, no zone, not a real date, both forms, nonsense numbers, too far', () => {
    const problem = (input: Parameters<typeof artifactExpiryFrom>[0]) => {
      const answer = artifactExpiryFrom(input, T0);
      return 'problem' in answer ? answer.problem : null;
    };
    expect(problem({ expires_at: '2026-12-01T00:00:00Z' })).toMatch(/already passed/);
    expect(problem({ expires_at: '2027-01-15T17:00:00' })).toMatch(/with a zone or offset/);
    expect(problem({ expires_at: '2027-02-30' })).toMatch(/not a real date/);
    expect(problem({ expires_at: '2027-02-30T10:00:00Z' })).toMatch(/not a real date/);
    expect(problem({ expires_at: '2027-01-15T25:00:00Z' })).toMatch(/not a real date/);
    expect(problem({ expires_at: 'next tuesday' })).toMatch(/ISO 8601/);
    expect(problem({ expires_at: 20270115 })).toMatch(/ISO 8601/);
    expect(problem({ expires_at: '2027-01-15', expires_in_days: 2 })).toMatch(/not both/);
    expect(problem({ expires_in_days: 0 })).toMatch(/greater than 0/);
    expect(problem({ expires_in_days: -1 })).toMatch(/greater than 0/);
    expect(problem({ expires_in_hours: Number.NaN })).toMatch(/greater than 0/);
    expect(problem({ expires_in_days: 'soon' })).toMatch(/greater than 0/);
    expect(problem({ expires_in_days: 5000 })).toMatch(/ten years/);
  });
});

describe('the sweep', () => {
  it('moves an artifact to Removed at its time, not before, and a second sweep changes nothing', async () => {
    const clock = { now: T0 };
    const { store: s } = store(clock);
    const a = await s.save({ scope: account, name: 'weekly.md', bytes: Buffer.from('# Week'), by, expires: T0 + 2 * HOUR });
    const never = await s.save({ scope: account, name: 'kept.md', bytes: Buffer.from('# Kept'), by });
    expect(await s.nextExpiry()).toBe(T0 + 2 * HOUR);
    clock.now = T0 + 2 * HOUR - 1;
    expect(await s.expireDue()).toBe(0);
    expect(isRemoved((await s.get(a.record.id))!)).toBe(false);
    clock.now = T0 + 2 * HOUR;
    expect(await s.expireDue()).toBe(1);
    const moved = (await s.get(a.record.id))!;
    expect(removedAt(moved)).toBe(T0 + 2 * HOUR);
    expect(expiresAt(moved)).toBe(T0 + 2 * HOUR);
    clock.now += HOUR;
    expect(await s.expireDue()).toBe(0);
    expect(await s.get(a.record.id)).toEqual(moved);
    expect(isRemoved((await s.get(never.record.id))!)).toBe(false);
    expect(await s.nextExpiry()).toBeNull();
    // Kept 30 days from the expiry, as a removal is, then purged.
    clock.now = T0 + 2 * HOUR + 30 * DAY;
    expect(await s.purgeExpired()).toBe(1);
  });

  it('is written the same by two computers that both notice, so their copies merge to either one', () => {
    const base: ArtifactRecord = {
      v: 1, id: 'a1', scope: account, createdAt: T0, dropped: [],
      fields: { name: [T0, 'weekly.md'], expires: [T0 + 5, T0 + HOUR] },
      versions: [{ id: 'v1', at: T0, size: 1, mediaType: 'text/markdown', sha256: 'x', chunks: 1, by }],
    };
    const here = expiryRemoval(base, T0 + 2 * HOUR)!;
    const there = expiryRemoval(base, T0 + 9 * HOUR)!;
    expect(here).toEqual(there);
    expect(mergeArtifacts(here, there)).toEqual(mergeArtifacts(there, here));
    expect(expiryRemoval(here, T0 + 10 * HOUR)).toBeNull();
    // A restore on a third computer, later, wins over a late sweep's copy of the removal.
    const restored = withField(withField(here, 'removed', null, T0 + 3 * HOUR), 'expires', null, T0 + 3 * HOUR);
    expect(isRemoved(mergeArtifacts(there, restored))).toBe(false);
    expect(expiryRemoval(mergeArtifacts(there, restored), T0 + 10 * HOUR)).toBeNull();
  });

  it('carries an expiry set on one computer to another through the record merge, and both sweep it alike', async () => {
    const clock = { now: T0 };
    const { store: s } = store(clock);
    const a = await s.save({ scope: account, name: 'weekly.md', bytes: Buffer.from('# Week'), by });
    clock.now += 10;
    const set = await s.setExpiry(a.record.id, T0 + DAY);
    // An older copy (no expiry) merged with the new one keeps the expiry; a JSON round trip keeps it too.
    const merged = mergeArtifacts(a.record, JSON.parse(JSON.stringify(set)) as ArtifactRecord);
    expect(expiresAt(merged)).toBe(T0 + DAY);
    clock.now += 10;
    const cleared = await s.setExpiry(a.record.id, null);
    expect(expiresAt(mergeArtifacts(set, cleared))).toBeNull();
    expect(expiresAt(mergeArtifacts(cleared, set))).toBeNull();
  });

  it('keeps the expiry on a new version unless one is given, refuses a past time, and clears an elapsed one on restore', async () => {
    const clock = { now: T0 };
    const { store: s } = store(clock);
    const a = await s.save({ scope: account, name: 'weekly.md', bytes: Buffer.from('1'), by, expires: T0 + DAY });
    clock.now += HOUR;
    const second = await s.save({ scope: account, name: 'weekly.md', bytes: Buffer.from('2'), by });
    expect(second.record.id).toBe(a.record.id);
    expect(expiresAt(second.record)).toBe(T0 + DAY);
    clock.now += HOUR;
    const third = await s.save({ scope: account, name: 'weekly.md', bytes: Buffer.from('3'), by, expires: T0 + 3 * DAY });
    expect(expiresAt(third.record)).toBe(T0 + 3 * DAY);
    await expect(s.setExpiry(a.record.id, clock.now - 1)).rejects.toThrow(/already passed/);
    clock.now = T0 + 3 * DAY;
    expect(await s.expireDue()).toBe(1);
    await expect(s.setExpiry(a.record.id, clock.now + DAY)).rejects.toThrow(/Restore it before changing when it expires/);
    clock.now += HOUR;
    const back = await s.restore(a.record.id);
    expect(isRemoved(back)).toBe(false);
    expect(expiresAt(back)).toBeNull();
    // A second sweep with nothing new leaves the restored artifact alone.
    expect(await s.expireDue()).toBe(0);
    expect(isRemoved((await s.get(a.record.id))!)).toBe(false);
  });
});

describe('the upkeep wakes at the expiry', () => {
  it('sweeps at the chosen time, and moves its wake when the expiry changes', async () => {
    const clock = { now: T0 };
    const timers: { at: number; fire: () => void; id: number }[] = [];
    let next = 0;
    const fake: Timers = {
      now: () => clock.now,
      set: (fire, ms) => {
        const timer = { at: clock.now + ms, fire, id: next++ };
        timers.push(timer);
        return timer.id;
      },
      clear: (id) => {
        const at = timers.findIndex((t) => t.id === id);
        if (at >= 0) timers.splice(at, 1);
      },
    };
    const advance = async (to: number) => {
      clock.now = to;
      for (const t of timers.filter((x) => x.at <= to)) {
        timers.splice(timers.indexOf(t), 1);
        t.fire();
      }
      for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    };
    const { store: s } = store(clock);
    const upkeep = new ArtifactUpkeep(s, null, fake);
    upkeep.start();
    await advance(T0);
    const a = await s.save({ scope: account, name: 'weekly.md', bytes: Buffer.from('1'), by, expires: T0 + 2 * HOUR });
    await advance(T0 + 1);
    await s.setExpiry(a.record.id, T0 + 3 * HOUR);
    await advance(T0 + 2 * HOUR + 5_000);
    expect(isRemoved((await s.get(a.record.id))!)).toBe(false);
    await advance(T0 + 3 * HOUR + 5_000);
    expect(isRemoved((await s.get(a.record.id))!)).toBe(true);
    await upkeep.close();
  });

  it('reports a failed lookup after a change instead of leaving it unhandled, and its retry plans the expiry wake', async () => {
    const clock = { now: T0 };
    const pending: { at: number; fire: () => void; id: number }[] = [];
    let next = 0;
    const fake: Timers = {
      now: () => clock.now,
      set: (fire, ms) => (pending.push({ at: clock.now + ms, fire, id: next++ }), next - 1),
      clear: (id) => {
        const at = pending.findIndex((t) => t.id === id);
        if (at >= 0) pending.splice(at, 1);
      },
    };
    const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    const errors: unknown[] = [];
    const realError = console.error;
    console.error = (...args: unknown[]) => void errors.push(args);
    try {
      const { store: s } = store(clock);
      const upkeep = new ArtifactUpkeep(s, null, fake);
      // Fire what is due now, as often as passes keep queueing more.
      const fireDue = async () => {
        for (let round = 0; round < 10; round++) {
          const due = pending.filter((x) => x.at <= clock.now);
          if (!due.length) return;
          for (const t of due) { pending.splice(pending.indexOf(t), 1); t.fire(); }
          await settle();
        }
      };
      upkeep.start();
      await settle();
      // The startup pass runs first, before anything fails, so it cannot be what sweeps the artifact later.
      await fireDue();
      const real = s.nextExpiry.bind(s);
      let failOnce = true;
      s.nextExpiry = async () => {
        if (failOnce) { failOnce = false; throw new Error('database is busy'); }
        return real();
      };
      const a = await s.save({ scope: account, name: 'weekly.md', bytes: Buffer.from('1'), by, expires: T0 + HOUR });
      await settle();
      expect(unhandled).toEqual([]);
      expect(errors.some((e) => String(e).includes('could not plan the next artifact expiry'))).toBe(true);
      expect(failOnce).toBe(false);
      // Nothing yet waits for the expiry: the failed lookup planned no wake.
      const expiryWake = () => pending.find((t) => t.at >= T0 + HOUR && t.at < T0 + 2 * HOUR);
      expect(expiryWake()).toBeUndefined();
      // The retry the failure asked for runs while the clock is still before the expiry, and plans the wake.
      await fireDue();
      expect(clock.now).toBeLessThan(T0 + HOUR);
      const wake = expiryWake();
      expect(wake).toBeDefined();
      expect(isRemoved((await s.get(a.record.id))!)).toBe(false);
      // At that wake the artifact moves to Removed.
      clock.now = wake!.at;
      await fireDue();
      expect(isRemoved((await s.get(a.record.id))!)).toBe(true);
      await upkeep.close();
    } finally {
      process.off('unhandledRejection', onUnhandled);
      console.error = realError;
    }
  });
});

describe('artifact_save with an expiry', () => {
  function tools() {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-artifact-expiry-tools-')));
    const work = join(dir, 'work');
    mkdirSync(work);
    const s = new ArtifactStore(memoryPersistence(), dir, artifactsKey(dir, null));
    const session: ArtifactSession = { sessionId: 's1', title: 'Weekly', agent: 'claude', othersReview: false, readsOnly: false, project: null, factories: [{ id: 'f1', name: 'Ops' }], stage: null, factoriesOn: true };
    const t = new ArtifactTools({
      store: s,
      session: async () => session,
      fileFor: async (_id, path) => {
        const full = join(work, path);
        try {
          return { path: full, size: statSync(full).size };
        } catch {
          throw new Refused(`No such file: ${full}`);
        }
      },
      attachmentsDir: () => join(dir, 'attachments'),
      hasCard: () => false,
      showCard: () => undefined,
      scopeName: async () => 'Account',
    });
    writeFileSync(join(work, 'report.md'), '# Week 51\n');
    return { store: s, host: t.hostFor('s1') };
  }

  it('keeps the expiry, reports it in artifact_list, keeps it on a version that gives none, and refuses a bad one', async () => {
    const { host, store: s } = tools();
    const at = new Date(Date.now() + 7 * DAY);
    const saved = await host.artifactSave({ path: 'report.md', name: 'reports/week.md', expires_at: at.toISOString() });
    expect(saved.isError).toBeFalsy();
    expect(saved.text).toContain(`Removed at ${at.toISOString()}`);
    const listed = JSON.parse((await host.artifactList({})).text) as { artifacts: { name: string; expires?: string }[] };
    expect(listed.artifacts[0]).toMatchObject({ name: 'reports/week.md', expires: at.toISOString() });
    expect((await host.artifactSave({ path: 'report.md', name: 'reports/week.md' })).isError).toBeFalsy();
    expect(expiresAt((await s.list())[0]!)).toBe(at.getTime());
    const bad = await host.artifactSave({ path: 'report.md', name: 'reports/other.md', expires_at: '2020-01-01T00:00:00Z' });
    expect(bad).toMatchObject({ isError: true, text: expect.stringMatching(/already passed/) });
    expect(await s.named(account, 'reports/other.md')).toBeNull();
    expect(await host.artifactSave({ path: 'report.md', name: 'reports/other.md', expires_in_days: -2 })).toMatchObject({ isError: true });
  });

  it('refuses an expiry on what may be run, which only the user changes', async () => {
    const { host, store: s } = tools();
    await s.save({ scope: { kind: 'factory', factory: 'f1' }, name: 'check.sh', bytes: Buffer.from('echo ok\n'), by: { kind: 'user' }, runnable: true });
    const answer = await host.artifactSave({ path: 'report.md', name: 'check.sh', scope: 'Ops', expires_in_days: 3 });
    expect(answer).toMatchObject({ isError: true, text: expect.stringMatching(/only the user sets when it expires/) });
  });
});
