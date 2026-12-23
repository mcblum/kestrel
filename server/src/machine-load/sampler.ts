// This computer's load for its status beat (connect/machine-load.ts; kestrel-connect.md, "A computer's status beat, as
// built"). Measured on all three platforms through `hostPlatform`:
//
// - CPU: the busy share of `os.cpus()` times between two samples, across every core. Never `os.loadavg()` alone, which
//   is always zero on Windows; `load1` is sent alongside, null on Windows.
// - Memory available, not free pages:
//   - macOS: `os.freemem()` counts only free pages and badly overstates use, so `vm_stat` is read (once per sample) and
//     free + inactive + speculative pages count as available (the reclaimable cache). Falls back to `os.freemem()`
//     only when `vm_stat` cannot be read or parsed.
//   - Linux: `MemAvailable` from `/proc/meminfo` (the kernel's own estimate); `os.freemem()` when it is missing.
//   - Windows: `os.freemem()`, which is `GlobalMemoryStatusEx`'s available physical memory (free plus standby).
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import { hostPlatform } from '@kestrel/agent-host/host';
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
  loadavg(): number[];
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
  loadavg: () => os.loadavg(),
  totalmem: () => os.totalmem(),
  freemem: () => os.freemem(),
  vmStat: () =>
    new Promise((resolve, reject) => {
      execFile('vm_stat', [], { timeout: VM_STAT_MS, encoding: 'utf8' }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
    }),
  meminfo: () => readFile('/proc/meminfo', 'utf8'),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref()),
});

interface Totals {
  busy: number;
  total: number;
}

function totalsOf(cpus: readonly { times: CpuTimes }[]): Totals {
  let busy = 0;
  let total = 0;
  for (const { times } of cpus) {
    const all = times.user + times.nice + times.sys + times.idle + times.irq;
    busy += all - times.idle;
    total += all;
  }
  return { busy, total };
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

export class LoadSampler {
  private last: Totals | null = null;

  /** Takes the first CPU reading now, so the first beat measures from here rather than since boot. */
  constructor(private readonly system: SamplerSystem = realSystem()) {
    this.last = this.cpuTotals();
  }

  private cpuTotals(): Totals | null {
    const cpus = this.system.cpus();
    return cpus.length > 0 ? totalsOf(cpus) : null;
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
    let cpus = this.system.cpus();
    let now = cpus.length > 0 ? totalsOf(cpus) : null;
    let before = this.last;
    if (now && (!before || now.total - before.total <= 0)) {
      // No interval to measure over: take this reading as the baseline and measure over a short one instead.
      before = now;
      await this.system.sleep(CPU_SETTLE_MS);
      cpus = this.system.cpus();
      now = cpus.length > 0 ? totalsOf(cpus) : null;
    }
    this.last = now;
    if (!now || !before) return null;
    const busy = now.busy - before.busy;
    const total = now.total - before.total;
    const cpu = total > 0 ? Math.min(1, Math.max(0, busy / total)) : 0;
    const memTotal = Math.round(this.system.totalmem());
    const memAvailable = Math.min(memTotal, Math.max(0, Math.round(await this.available())));
    const load1 = this.system.platform === 'windows' ? null : (this.system.loadavg()[0] ?? null);
    return asMachineLoad({ v: MACHINE_LOAD_VERSION, cpu, cores: cpus.length, load1, memTotal, memAvailable });
  }
}
