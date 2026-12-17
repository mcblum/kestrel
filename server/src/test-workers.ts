// How many workers Vitest runs the server's test files in. Vitest counts the machine's CPUs (Node's
// `availableParallelism`), but a CI job in a container may use only part of them: a Kubernetes pod's CPU limit is a
// cgroup quota, and its memory limit kills the pod when the workers outgrow it. So the count follows the CPUs the
// process may really use (the cgroup v2 or v1 quota where there is one, else the machine's) and the memory it may use,
// and on a laptop it is what Vitest would pick anyway: one worker per CPU less one.
import { availableParallelism } from 'node:os';
import { readFileSync } from 'node:fs';

/** Roughly what one worker holds at its peak, with the git and child processes its tests start. */
export const MEMORY_PER_WORKER = 768 * 1024 * 1024;
/** Left for Vitest's own process and the app's and UI's tests, which `pnpm test` runs alongside. */
export const MEMORY_RESERVED = 1024 * 1024 * 1024;

/** What the limits are, as read; `undefined` where there is none. */
export interface Limits {
  /** The machine's CPUs as Node counts them. */
  cpus: number;
  /** The cgroup's CPU quota in CPUs (may be fractional). */
  cpuQuota?: number;
  /** The cgroup's memory limit in bytes. */
  memoryLimit?: number;
}

/** The worker count for these limits: never below one. */
export function workersFor({ cpus, cpuQuota, memoryLimit }: Limits): number {
  const usable = cpuQuota === undefined ? cpus : Math.min(cpus, Math.max(1, Math.floor(cpuQuota)));
  const byCpu = Math.max(1, usable - 1);
  if (memoryLimit === undefined) return byCpu;
  const byMemory = Math.max(1, Math.floor((memoryLimit - MEMORY_RESERVED) / MEMORY_PER_WORKER));
  return Math.min(byCpu, byMemory);
}

/** cgroup v2's `cpu.max` ("400000 100000", or "max 100000") or v1's quota and period, as CPUs. */
export function cpuQuotaOf(v2: string | undefined, v1Quota: string | undefined, v1Period: string | undefined): number | undefined {
  if (v2 !== undefined) {
    const [quota, period] = v2.trim().split(/\s+/);
    return quotaOf(quota, period);
  }
  return quotaOf(v1Quota?.trim(), v1Period?.trim());
}

function quotaOf(quota: string | undefined, period: string | undefined): number | undefined {
  const q = Number(quota);
  const p = Number(period);
  if (!Number.isFinite(q) || !Number.isFinite(p) || q <= 0 || p <= 0) return undefined;
  return q / p;
}

/** cgroup v2's `memory.max` ("max" or bytes) or v1's `memory.limit_in_bytes` (a huge number when unlimited). */
export function memoryLimitOf(v2: string | undefined, v1: string | undefined): number | undefined {
  const bytes = Number((v2 ?? v1)?.trim());
  // v1 says "no limit" with a number near 2^63; anything past a petabyte is that.
  if (!Number.isFinite(bytes) || bytes <= 0 || bytes > 2 ** 50) return undefined;
  return bytes;
}

function read(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

/** The limits of this process's cgroup, read from `/sys/fs/cgroup` (absent off Linux, where only the CPUs count). */
export function readLimits(root = '/sys/fs/cgroup'): Limits {
  return {
    cpus: availableParallelism(),
    cpuQuota: cpuQuotaOf(read(`${root}/cpu.max`), read(`${root}/cpu/cpu.cfs_quota_us`), read(`${root}/cpu/cpu.cfs_period_us`)),
    memoryLimit: memoryLimitOf(read(`${root}/memory.max`), read(`${root}/memory/memory.limit_in_bytes`)),
  };
}

/** The worker count for this process, and the limits it came from, said in one line. */
export function testWorkers(limits = readLimits()): { workers: number; line: string } {
  const workers = workersFor(limits);
  const quota = limits.cpuQuota === undefined ? 'none' : String(limits.cpuQuota);
  const memory = limits.memoryLimit === undefined ? 'none' : `${(limits.memoryLimit / 2 ** 30).toFixed(1)} GiB`;
  return { workers, line: `Test workers: ${workers} (CPUs ${limits.cpus}, CPU quota ${quota}, memory limit ${memory})` };
}
