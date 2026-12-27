// This computer's load for its status beat (connect/machine-load.ts; kestrel-connect.md, "A computer's status beat, as
// built"). Measured on all three platforms through `hostPlatform`:
//
// - CPU: the busy share of `os.cpus()` times between two samples, across every core. Never `os.loadavg()` alone, which
//   is always zero on Windows; `load1` is sent alongside, null on Windows.
//   - Linux: the CPU time the root of the cgroup tree in sight has used, over the cores it may use (cgroup.ts). On a
//     computer of its own that is everything it runs; in a container it is the container's. `os.cpus()` there counts
//     what every other container and the host do on the same cores. It is used only without cgroup v2.
//   - In a container the load average is the host's too, so `load1` is measured from the container's own processes
//     (own-load.ts), and null where that cannot be done, or not yet.
// - Memory available, not free pages:
//   - macOS: `os.freemem()` counts only free pages and badly overstates use, so `vm_stat` is read (once per sample) and
//     free + inactive + speculative pages count as available (the reclaimable cache). Falls back to `os.freemem()`
//     only when `vm_stat` cannot be read or parsed.
//   - Linux: `MemAvailable` from `/proc/meminfo` (the kernel's own estimate); `os.freemem()` when it is missing.
//     Under a memory limit (a container, a service) that may be the host's, so total and available are at most what the
//     cgroups this process is in allow.
//   - Windows: `os.freemem()`, which is `GlobalMemoryStatusEx`'s available physical memory (free plus standby).
import { runCommand } from '@kestrel/agent-host/commands';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import { hostPlatform } from '@kestrel/agent-host/host';
import { cgroupCpu, cgroupMemory, type CgroupCpu, type CgroupMemory } from './cgroup.ts';
import { OwnLoad, type OwnLoadSource } from './own-load.ts';
import type { Platform } from '@kestrel/agent-contract/core';
import { MACHINE_LOAD_VERSION, asMachineLoad, type MachineLoad } from '@kestrel/agent-contract/connect';

/** How long `vm_stat` may take before the sample uses `os.freemem()` instead. */
const VM_STAT_MS = 2_000;
/**
 * When no CPU time has passed since the last reading (the first beat right after the sampler was made, or two samples
 * back to back), the sample waits this long and reads again, so a busy computer never reports 0% for want of an interval.
 */
export const CPU_SETTLE_MS = 1_000;

export interface CpuTimes {
  user: number;
  nice: number;
  sys: number;
  idle: number;
  irq: number;
}

/** What the sampler reads of the system; the real one is `os`, the files and `vm_stat`. */
export interface SamplerSystem {
  platform: Platform;
  cpus(): { times: CpuTimes }[];
  /** What the cgroup in sight has used (Linux with cgroup v2), else null. */
  cgroup(): CgroupCpu | null;
  /** The tightest memory limit on this process and what is left (Linux with cgroup v2), else null. */
  cgroupMemory(): CgroupMemory | null;
  /** A steady clock, in microseconds. */
  clockUs(): number;
  loadavg(): number[];
  /** Starts measuring this container's own load average (Linux). */
  ownLoad(): OwnLoadSource;
  totalmem(): number;
  freemem(): number;
  /** `vm_stat`'s output (macOS). */
  vmStat(): Promise<string>;
  /** `/proc/meminfo` (Linux). */
  meminfo(): Promise<string>;
  /** Waits `ms` (a test passes one that does not). */
  sleep(ms: number): Promise<void>;
}

export const realSystem = (): SamplerSystem => ({
  platform: hostPlatform(),
  cpus: () => os.cpus(),
  cgroup: () => cgroupCpu(),
  cgroupMemory: () => cgroupMemory(),
  clockUs: () => performance.now() * 1_000,
  loadavg: () => os.loadavg(),
  ownLoad: () => new OwnLoad().start(),
  totalmem: () => os.totalmem(),
  freemem: () => os.freemem(),
  vmStat: async () => (await runCommand('vm_stat', [], { timeout: VM_STAT_MS })).stdout,
  meminfo: () => readFile('/proc/meminfo', 'utf8'),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref()),
});

interface Totals {
  busy: number;
  total: number;
  /** How many cores `total` counts. */
  cores: number;
  /** Read from a container's cgroup. */
  contained: boolean;
  source: 'cgroup' | 'cpus';
}

/** Two readings count the same thing: the same source over the same cores. */
const alike = (a: Totals, b: Totals): boolean => a.source === b.source && a.cores === b.cores;

function totalsOf(cpus: readonly { times: CpuTimes }[]): Totals {
  let busy = 0;
  let total = 0;
  for (const { times } of cpus) {
    const all = times.user + times.nice + times.sys + times.idle + times.irq;
    busy += all - times.idle;
    total += all;
  }
  return { busy, total, cores: cpus.length, contained: false, source: 'cpus' };
}

/** Available bytes from `vm_stat`'s output: free + inactive + speculative pages; null when it does not parse. */
export function vmStatAvailable(text: string): number | null {
  const size = /page size of (\d+) bytes/.exec(text);
  const pages = (name: string): number | null => {
    const m = new RegExp(`^${name}:\\s+(\\d+)\\.?\\s*$`, 'm').exec(text);
    return m ? Number(m[1]) : null;
  };
  const free = pages('Pages free');
  const inactive = pages('Pages inactive');
  const speculative = pages('Pages speculative');
  if (!size || free === null || inactive === null) return null;
  return (free + inactive + (speculative ?? 0)) * Number(size[1]);
}

/** `MemAvailable` from `/proc/meminfo`, in bytes; null when absent (kernels before 3.14). */
export function meminfoAvailable(text: string): number | null {
  const m = /^MemAvailable:\s+(\d+)\s*kB\s*$/m.exec(text);
  return m ? Number(m[1]) * 1024 : null;
}

/** Where a beat's load comes from: the sampler, or a test's own. */
export interface LoadSource {
  sample(): Promise<MachineLoad | null>;
  close?(): void;
}

export class LoadSampler implements LoadSource {
  private last: Totals | null = null;
  private own: OwnLoadSource | null = null;

  /** Takes the first CPU reading now, so the first beat measures from here rather than since boot. */
  constructor(private readonly system: SamplerSystem = realSystem()) {
    this.last = this.cpuTotals();
  }

  private cpuTotals(): Totals | null {
    const cpus = this.system.cpus();
    if (cpus.length === 0) return null;
    const group = this.system.platform === 'linux' ? this.system.cgroup() : null;
    if (!group) return totalsOf(cpus);
    const cores = group.cores ?? cpus.length;
    if (group.contained) this.own ??= this.system.ownLoad();
    return { busy: group.usedUs, total: this.system.clockUs() * cores, cores, contained: group.contained, source: 'cgroup' };
  }

  /** Stops measuring between samples. */
  close(): void {
    this.own?.close();
    this.own = null;
  }

  private async available(): Promise<number> {
    const { platform } = this.system;
    try {
      if (platform === 'mac') return vmStatAvailable(await this.system.vmStat()) ?? this.system.freemem();
      if (platform === 'linux') return meminfoAvailable(await this.system.meminfo()) ?? this.system.freemem();
    } catch {
      // The source could not be read: the system's own figure is the best there is.
    }
    return this.system.freemem();
  }

  /** The load since the last sample, or null when the system gave nothing usable. Never throws. */
  async sample(): Promise<MachineLoad | null> {
    let now = this.cpuTotals();
    let before = this.last;
    if (now && (!before || !alike(before, now) || now.total <= before.total)) {
      // No interval to measure over: take this reading as the baseline and measure over a short one instead.
      before = now;
      await this.system.sleep(CPU_SETTLE_MS);
      now = this.cpuTotals();
    }
    this.last = now;
    // Its source or cores changed again during that wait: this beat is skipped, and the next measures from here.
    if (!now || !before || !alike(before, now)) return null;
    const busy = now.busy - before.busy;
    const total = now.total - before.total;
    const cpu = total > 0 ? Math.min(1, Math.max(0, busy / total)) : 0;
    const group = this.system.platform === 'linux' ? this.system.cgroupMemory() : null;
    const memTotal = Math.round(Math.min(this.system.totalmem(), group?.limit ?? Infinity));
    const memAvailable = Math.min(memTotal, Math.max(0, Math.round(Math.min(await this.available(), group?.available ?? Infinity))));
    const load1 = this.system.platform === 'windows' ? null : now.contained ? (this.own?.value() ?? null) : (this.system.loadavg()[0] ?? null);
    return asMachineLoad({ v: MACHINE_LOAD_VERSION, cpu, cores: Math.max(1, Math.ceil(now.cores)), load1, memTotal, memAvailable });
  }
}
