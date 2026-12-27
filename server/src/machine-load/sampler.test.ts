import { describe, expect, it } from 'vitest';
import type { Platform } from '@kestrel/agent-contract/core';
import { leastBusyFirst } from '../load-routing/route.ts';
import { CPU_SETTLE_MS, LoadSampler, meminfoAvailable, vmStatAvailable, type CpuTimes, type SamplerSystem } from './sampler.ts';

const GB = 1024 ** 3;

const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                    10000.
Pages active:                                 300000.
Pages inactive:                               200000.
Pages speculative:                             5000.
Pages throttled:                                   0.
Pages wired down:                             100000.
Pages purgeable:                                6685.
`;

const MEMINFO = `MemTotal:       16303428 kB
MemFree:          812344 kB
MemAvailable:    9876543 kB
Buffers:          123456 kB
`;

const core = (busy: number, idle: number): { times: CpuTimes } => ({ times: { user: busy, nice: 0, sys: 0, idle, irq: 0 } });

/** A system whose CPU times are set by the test between samples. */
function fakeSystem(platform: Platform, over: Partial<SamplerSystem> = {}) {
  const state = { cpus: [core(100, 900), core(100, 900)] };
  const system: SamplerSystem = {
    platform,
    cpus: () => state.cpus,
    cgroup: () => null,
    cgroupMemory: () => null,
    clockUs: () => 0,
    loadavg: () => [1.5, 1, 0.5],
    ownLoad: () => ({ value: () => null, close: () => undefined }),
    totalmem: () => 16 * GB,
    freemem: () => 1 * GB,
    vmStat: async () => VM_STAT,
    meminfo: async () => MEMINFO,
    sleep: async () => undefined,
    ...over,
  };
  return { system, state };
}

describe('LoadSampler', () => {
  it('a first sample with no elapsed CPU time waits for a short interval instead of reporting 0% (review, finding 1)', async () => {
    const { system, state } = fakeSystem('linux');
    const waits: number[] = [];
    // The computer is busy: during the settle wait both cores run flat out.
    system.sleep = async (ms) => {
      waits.push(ms);
      state.cpus = [core(200, 900), core(200, 900)];
    };
    const sampler = new LoadSampler(system);
    expect((await sampler.sample())?.cpu).toBe(1);
    expect(waits).toEqual([CPU_SETTLE_MS]);
    // The next beat has its own interval since then: no wait.
    state.cpus = [core(300, 1000), core(250, 1050)];
    expect((await sampler.sample())?.cpu).toBeCloseTo(150 / 400);
    expect(waits).toHaveLength(1);
  });

  it('measures CPU as busy time between samples across all cores, not since boot', async () => {
    const { system, state } = fakeSystem('linux');
    const sampler = new LoadSampler(system);
    // Since the first reading: core one 300 busy of 400, core two 100 of 400.
    state.cpus = [core(400, 1000), core(200, 1200)];
    expect((await sampler.sample())?.cpu).toBeCloseTo(400 / 800);
    // Then idle only.
    state.cpus = [core(400, 1400), core(200, 1600)];
    expect((await sampler.sample())?.cpu).toBe(0);
  });

  it('Linux in a container: its own CPU over the cores it may use, not its neighbours’ on them, and no load average until its own is known', async () => {
    const group = { usedUs: 0, cores: 2, contained: true };
    let clock = 0;
    const { system, state } = fakeSystem('linux', { cgroup: () => ({ ...group }), clockUs: () => clock });
    const sampler = new LoadSampler(system);
    // The cores run flat out for others; the container used half a second of its two cores' ten.
    state.cpus = [core(1100, 900), core(1100, 900)];
    clock = 5_000_000;
    group.usedUs = 500_000;
    expect(await sampler.sample()).toMatchObject({ cpu: 0.05, cores: 2, load1: null });
  });

  it('Linux in a container: its own load average, never the host’s, measured until it is closed', async () => {
    let own: number | null = null;
    let started = 0;
    let closed = 0;
    let clock = 0;
    const { system } = fakeSystem('linux', {
      cgroup: () => ({ usedUs: 0, cores: 2, contained: true }),
      clockUs: () => (clock += 1_000_000),
      loadavg: () => [27, 27, 27],
      ownLoad: () => (started++, { value: () => own, close: () => void closed++ }),
    });
    const sampler = new LoadSampler(system);
    expect((await sampler.sample())?.load1).toBeNull();
    own = 0.4;
    expect((await sampler.sample())?.load1).toBe(0.4);
    expect(started).toBe(1);
    sampler.close();
    expect(closed).toBe(1);
  });

  it.each(['mac', 'windows', 'linux'] as const)('%s, not in a container: its own processes are never counted', async (platform) => {
    const { system } = fakeSystem(platform, { ownLoad: () => { throw new Error('counted'); }, cgroup: () => (platform === 'linux' ? { usedUs: 0, cores: null, contained: false } : null) });
    let clock = 0;
    system.clockUs = () => (clock += 1_000_000);
    expect((await new LoadSampler(system).sample())?.load1).toBe(platform === 'windows' ? null : 1.5);
  });

  it('Linux on a computer of its own: the cgroup root is the whole computer, and the load average is its own', async () => {
    let clock = 0;
    let usedUs = 0;
    const { system } = fakeSystem('linux', { cgroup: () => ({ usedUs, cores: null, contained: false }), clockUs: () => clock });
    const sampler = new LoadSampler(system);
    clock = 1_000_000;
    usedUs = 1_000_000;
    expect(await sampler.sample()).toMatchObject({ cpu: 0.5, cores: 2, load1: 1.5 });
  });

  it('measures over a short interval when the cores it may use changed since the last beat', async () => {
    const group = { usedUs: 0, cores: 4, contained: true };
    let clock = 1_000_000;
    const { system } = fakeSystem('linux', { cgroup: () => ({ ...group }), clockUs: () => clock, sleep: async () => { clock += 1_000_000; group.usedUs += 1_000_000; } });
    const sampler = new LoadSampler(system);
    group.cores = 2;
    clock = 2_000_000;
    expect((await sampler.sample())?.cpu).toBeCloseTo(0.5);
  });

  it('skips a beat whose source changes back during the short wait, and measures the next from there', async () => {
    let clock = 1_000_000;
    let usedUs = 0;
    let readable = true;
    const { system } = fakeSystem('linux', { cgroup: () => (readable ? { usedUs, cores: 2, contained: true } : null), clockUs: () => clock, sleep: async () => void (readable = true) });
    const sampler = new LoadSampler(system);
    readable = false;
    clock = 2_000_000;
    expect(await sampler.sample()).toBeNull();
    clock = 3_000_000;
    usedUs = 500_000;
    expect((await sampler.sample())?.cpu).toBeCloseTo(0.25);
  });

  it('macOS: available memory from vm_stat (free + inactive + speculative), not os.freemem', async () => {
    const { system } = fakeSystem('mac');
    const load = await new LoadSampler(system).sample();
    expect(load).toMatchObject({ v: 1, cores: 2, load1: 1.5, memTotal: 16 * GB, memAvailable: (10000 + 200000 + 5000) * 16384 });
  });

  it('macOS: falls back to os.freemem when vm_stat cannot be read', async () => {
    const { system } = fakeSystem('mac', { vmStat: async () => Promise.reject(new Error('no vm_stat')) });
    expect((await new LoadSampler(system).sample())?.memAvailable).toBe(1 * GB);
  });

  it('Linux: available memory is MemAvailable from /proc/meminfo', async () => {
    const { system } = fakeSystem('linux');
    expect(await new LoadSampler(system).sample()).toMatchObject({ load1: 1.5, memAvailable: 9876543 * 1024 });
  });

  it('Linux in a container: at most its own limit and what is left under it, however roomy the host', async () => {
    const { system } = fakeSystem('linux', { cgroupMemory: () => ({ limit: 4 * GB, available: 0.1 * GB }) });
    const full = (await new LoadSampler(system).sample())!;
    expect(full).toMatchObject({ memTotal: 4 * GB, memAvailable: Math.round(0.1 * GB) });
    // So work goes to the computer with room, though its CPU is busier.
    const roomy = { ...full, cpu: 0.9, memTotal: 32 * GB, memAvailable: 16 * GB };
    const on = (id: string, load: typeof full) => ({ id, status: { load, at: 0, live: true } });
    expect(leastBusyFirst([on('container', full), on('roomy', roomy)]).map((c) => c.id)).toEqual(['roomy', 'container']);
  });

  it('Linux in a container: the host’s figures still bound it when the host has less left', async () => {
    const { system } = fakeSystem('linux', { cgroupMemory: () => ({ limit: 64 * GB, available: 60 * GB }) });
    expect(await new LoadSampler(system).sample()).toMatchObject({ memTotal: 16 * GB, memAvailable: 9876543 * 1024 });
  });

  it('Linux: falls back to os.freemem without MemAvailable', async () => {
    const { system } = fakeSystem('linux', { meminfo: async () => 'MemTotal: 1 kB\n' });
    expect((await new LoadSampler(system).sample())?.memAvailable).toBe(1 * GB);
  });

  it('Windows: os.freemem (available physical memory), and no load average', async () => {
    let read = false;
    const { system } = fakeSystem('windows', {
      loadavg: () => [0, 0, 0],
      vmStat: async () => ((read = true), VM_STAT),
      meminfo: async () => ((read = true), MEMINFO),
    });
    expect(await new LoadSampler(system).sample()).toMatchObject({ load1: null, memAvailable: 1 * GB, cores: 2 });
    expect(read).toBe(false);
  });

  it('never says more is available than there is, and gives null with no CPUs', async () => {
    const { system } = fakeSystem('windows', { freemem: () => 64 * GB });
    expect((await new LoadSampler(system).sample())?.memAvailable).toBe(16 * GB);
    const none = fakeSystem('linux', { cpus: () => [] });
    expect(await new LoadSampler(none.system).sample()).toBeNull();
  });
});

describe('memory sources', () => {
  it('parses vm_stat and /proc/meminfo, null when they do not say', () => {
    expect(vmStatAvailable(VM_STAT)).toBe(215000 * 16384);
    expect(vmStatAvailable('Pages free: 1.\n')).toBeNull();
    expect(meminfoAvailable(MEMINFO)).toBe(9876543 * 1024);
    expect(meminfoAvailable('MemFree: 1 kB\n')).toBeNull();
  });
});
