import { describe, expect, it } from 'vitest';
import {
  byClusterOrder, clusterComputers, clusterCounts, clusterFootnote, clusterState, computerFacts, coresInUse, countsLine, mapLine, reportAge, toneOf,
} from './cluster.ts';
import type { ConnectDevice } from '../connect/connect.ts';
import type { MachineLoad, MachineStatus } from '../connect/machine-load.ts';
import { takesWorkOf } from '../delegation/delegate-computers.ts';
import type { RemoteStartChoices } from './machine-offers.ts';

const GB = 2 ** 30;
const NOW = 1_800_000_000_000;
const load = (cpu: number, memUsed: number, extra: Partial<MachineLoad> = {}): MachineLoad => ({
  v: 1, cpu, cores: 8, load1: 1.25, memTotal: 16 * GB, memAvailable: Math.round(16 * GB * (1 - memUsed)), ...extra,
});
const beat = (cpu: number, memUsed: number, live = true, extra: Partial<MachineLoad> = {}): MachineStatus => ({ load: load(cpu, memUsed, extra), at: NOW - 5000, live });
const device = (id: string, name: string, extra: Partial<ConnectDevice> = {}): ConnectDevice => ({ id, name, kind: 'desktop', inAccount: true, connected: true, here: false, ...extra });

describe('clusterState', () => {
  it('is no status with no report, and offline with one that is not recent', () => {
    expect(clusterState(null, 0)).toBe('no-status');
    expect(clusterState(undefined, 3)).toBe('no-status');
    expect(clusterState(beat(0.95, 0.95, false), 0)).toBe('offline');
  });

  it('is high at 90% CPU or memory, CPU first, and high takes priority over idle', () => {
    expect(clusterState(beat(0.9, 0.2), 0)).toBe('high-cpu');
    expect(clusterState(beat(0.89, 0.2), 1)).toBe('online');
    expect(clusterState(beat(0.95, 0.95), 0)).toBe('high-cpu');
    expect(clusterState(beat(0.05, 0.9), 0)).toBe('high-memory');
    expect(clusterState(beat(0.05, 0.899), 0)).toBe('idle');
  });

  it('is idle under 10% CPU with no running session, and online otherwise', () => {
    expect(clusterState(beat(0.099, 0.3), 0)).toBe('idle');
    expect(clusterState(beat(0.1, 0.3), 0)).toBe('online');
    expect(clusterState(beat(0.05, 0.3), 1)).toBe('online');
  });

  it('tones pressure, recent and silent states', () => {
    expect(toneOf('high-cpu')).toBe('high');
    expect(toneOf('high-memory')).toBe('high');
    expect(toneOf('idle')).toBe('live');
    expect(toneOf('online')).toBe('live');
    expect(toneOf('offline')).toBe('quiet');
    expect(toneOf('no-status')).toBe('quiet');
  });
});

describe('clusterComputers', () => {
  const devices: ConnectDevice[] = [
    device('w', 'windows PC', { beat: beat(0.12, 0.41, true, { load1: null }) }),
    device('here', 'Studio', { here: true, beat: beat(0.38, 0.58), takesWork: true }),
    device('phone', 'Phone', { kind: 'phone' }),
    device('a2', 'Atlas', { kind: 'node', beat: beat(0.06, 0.24) }),
    device('a1', 'atlas', { kind: 'node' }),
    device('new', 'Waiting', { inAccount: false }),
    device('n10', 'node 10', { kind: 'node' }),
    device('n9', 'node 9', { kind: 'node' }),
  ];
  const rows = clusterComputers({ devices, running: new Map([['here', 2]]), takesWork: (d) => (d.here ? d.takesWork ?? 'unknown' : d.id === 'w' ? false : 'unknown') });

  it('lists computers in the keyring only, never a phone, by name the same everywhere, never promoting this one', () => {
    expect(rows.map((r) => r.id)).toEqual(['a1', 'a2', 'n9', 'n10', 'here', 'w']);
    expect(byClusterOrder({ id: 'b', name: 'Atlas' }, { id: 'a', name: 'atlas' })).toBeGreaterThan(0);
  });

  it('carries readings in whole percentages, a dash (null) for what is missing, and the sessions and takes work given', () => {
    const studio = rows.find((r) => r.id === 'here')!;
    expect(studio).toMatchObject({ state: 'online', cpu: 38, memory: 58, cores: 8, coresBusy: 3, memoryGB: 16, sessions: 2, takesWork: true, here: true });
    const windows = rows.find((r) => r.id === 'w')!;
    expect(coresInUse(windows)).toBe('1 of 8'); // Known without a load average (Windows).
    expect(windows.takesWork).toBe(false);
    const silent = rows.find((r) => r.id === 'a1')!;
    expect(silent).toMatchObject({ state: 'no-status', cpu: null, memory: null, cores: null, coresBusy: null, at: null, sessions: 0 });
  });

  it('counts and words the states', () => {
    const counts = clusterCounts(rows);
    expect(counts).toEqual({ total: 6, online: 3, offline: 0, noStatus: 3 });
    expect(countsLine(counts)).toBe('3 online · 3 without status');
    expect(countsLine({ total: 2, online: 1, offline: 1, noStatus: 0 })).toBe('1 online · 1 offline');
    expect(clusterFootnote(counts, 15_000)).toBe('Reports every 15 seconds. No status means no report has arrived.');
    expect(clusterFootnote({ total: 2, online: 1, offline: 1, noStatus: 1 }, 15_000)).toBe('Reports every 15 seconds. Offline computers show their last readings. No status means no report has arrived.');
  });
});

describe('words', () => {
  const row = (state: Parameters<typeof clusterState>[0], running = 0, takesWork: boolean | 'unknown' = true) =>
    clusterComputers({ devices: [device('x', 'X', { beat: state })], running: new Map([['x', running]]), takesWork: () => takesWork })[0]!;

  it('ages reports in seconds, minutes, hours and days, and never', () => {
    expect(reportAge(null, NOW)).toBe('Never');
    expect(reportAge(NOW - 3_400, NOW)).toBe('3s ago');
    expect(reportAge(NOW + 2_000, NOW)).toBe('0s ago');
    expect(reportAge(NOW - 18 * 60_000, NOW)).toBe('18m ago');
    expect(reportAge(NOW - 3 * 3_600_000, NOW)).toBe('3h ago');
    expect(reportAge(NOW - 2 * 86_400_000, NOW)).toBe('2d ago');
  });

  it('says the map line for each state', () => {
    expect(mapLine(row(beat(0.06, 0.2)), NOW)).toBe('Idle · 6% CPU');
    expect(mapLine(row(beat(0.96, 0.2), 5), NOW)).toBe('High CPU · 96% CPU');
    expect(mapLine(row(beat(0.2, 0.93), 1), NOW)).toBe('High memory · 93%');
    expect(mapLine(row(beat(0.38, 0.5), 2), NOW)).toBe('Online · 38% CPU');
    expect(mapLine(row(beat(0.12, 0.5), 1, false), NOW)).toBe('Not taking work · 12% CPU');
    expect(mapLine(row({ ...beat(0.3, 0.6, false), at: NOW - 18 * 60_000 }), NOW)).toBe('Offline · 18m ago');
    expect(mapLine(row(null), NOW)).toBe('No status');
  });

  it('says how many cores are busy, rounded, and all of them only when CPU is high', () => {
    const words = (cpu: number, cores: number) => coresInUse(row(beat(cpu, 0.1, true, { cores })));
    expect(words(0.5, 4)).toBe('2 of 4');
    expect(words(0.05, 4)).toBe('<1 of 4');
    expect(words(0, 4)).toBe('<1 of 4');
    expect(words(0.89, 4)).toBe('3 of 4');
    expect(words(0.9, 4)).toBe('4 of 4');
    expect(words(0.5, 1)).toBe('<1 of 1');
    expect(words(0.8, 2)).toBe('1 of 2');
    // Many cores: no jump to a full count where CPU becomes high.
    expect(words(0.8999, 64)).toBe('58 of 64');
    expect(words(0.9, 64)).toBe('58 of 64');
    expect(words(1, 64)).toBe('64 of 64');
    expect(coresInUse(row(null))).toBeNull();
  });

  it('says what a computer is, with its size once it has reported', () => {
    expect(computerFacts(row(beat(0.1, 0.1)))).toBe('Desktop · 8 cores · 16 GB');
    expect(computerFacts({ ...row(null), kind: 'node' })).toBe('Worker');
  });
});

describe('takesWorkOf', () => {
  const choices = (over: Partial<RemoteStartChoices>): RemoteStartChoices => ({ here: 'Atlas', allowed: true, agents: ['claude'], presets: [], providers: [{ agent: 'claude' }], missing: [], projects: [], ...over } as unknown as RemoteStartChoices);

  it('is unknown before a computer has published, yes when it takes sessions, and no with why when it does not', () => {
    expect(takesWorkOf('Atlas', null)).toEqual({ takesWork: 'unknown' });
    expect(takesWorkOf('Atlas', choices({}))).toEqual({ takesWork: true });
    const off = takesWorkOf('Atlas', choices({ allowed: false }));
    expect(off.takesWork).toBe(false);
    expect(off.why).toMatch(/Atlas/);
  });
});
