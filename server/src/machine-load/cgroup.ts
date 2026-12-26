// The CPU time used by the root of the cgroup tree this process can see, on Linux with cgroup v2. On a computer of its own
// that root is the whole computer; in a container it is the container, whatever else runs on the same cores. And the
// memory limits on this process, wherever in that tree they are.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const CGROUP_ROOT = '/sys/fs/cgroup';

export interface CgroupCpu {
  /** CPU time used so far, in microseconds, across every core. */
  usedUs: number;
  /** The cores it may use, a quota counted as a part of a core; null when it does not say. */
  cores: number | null;
  /** This root is a container's, not the computer's own: only a group with a parent has a `cpu.max`. */
  contained: boolean;
}

/** How many CPUs a list such as `13,35-36,44` names; null when it names none. */
export function cpuListCount(text: string): number | null {
  let count = 0;
  for (const part of text.trim().split(',')) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!m) return null;
    count += Number(m[2] ?? m[1]) - Number(m[1]) + 1;
  }
  return count;
}

/** The cores a `cpu.max` (`<quota> <period>`) allows; null for `max`, no quota. */
export function quotaCores(text: string): number | null {
  const m = /^(\d+)\s+(\d+)/.exec(text.trim());
  return m && Number(m[1]) > 0 && Number(m[2]) > 0 ? Number(m[1]) / Number(m[2]) : null;
}

function readOrNull(file: string): string | null {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null; // Not there: no cgroup v2, or a root group, which has no limits.
  }
}

/** What the cgroup root in sight has used; null without cgroup v2 or its CPU figures. */
export function cgroupCpu(read: (name: string) => string | null = (name) => readOrNull(join(CGROUP_ROOT, name))): CgroupCpu | null {
  const used = /^usage_usec (\d+)$/m.exec(read('cpu.stat') ?? '');
  if (!used) return null;
  const max = read('cpu.max');
  const limits = [cpuListCount(read('cpuset.cpus.effective') ?? ''), quotaCores(max ?? '')].filter((n) => n !== null);
  return { usedUs: Number(used[1]), cores: limits.length > 0 ? Math.min(...limits) : null, contained: max !== null };
}

export interface CgroupMemory {
  /** The most it may use, in bytes. */
  limit: number;
  /** What it could still use without swapping or being killed, in bytes: never below 0. */
  available: number;
}

/** Bytes in a file of one number; null for `max`, no limit. */
const bytes = (text: string | null): number | null => (text !== null && /^\d+\s*$/.test(text) ? Number(text) : null);

type Read = (name: string) => string | null;

/** One group's limit and what is left under it; null when it has none. */
function groupMemory(read: Read): CgroupMemory | null {
  // Past `memory.high` it is throttled and reclaimed from, past `memory.max` killed: the lower one is what it may use.
  const limits = [bytes(read('memory.max')), bytes(read('memory.high'))].filter((n) => n !== null);
  if (limits.length === 0) return null;
  const used = bytes(read('memory.current'));
  const limit = Math.min(...limits);
  if (used === null || limit === 0) return null;
  const stat = read('memory.stat') ?? '';
  const reclaimable = ['active_file', 'inactive_file', 'slab_reclaimable'].reduce((sum, name) => sum + Number(new RegExp(`^${name} (\\d+)$`, 'm').exec(stat)?.[1] ?? 0), 0);
  return { limit, available: Math.min(limit, Math.max(0, limit - Math.max(0, used - reclaimable))) };
}

/**
 * This process's group and every one above it in sight, as folders under the cgroup root, from `/proc/self/cgroup`
 * (`0::/system.slice/x.service`). Only the root when that names none, or one outside what is in sight (`/../x`).
 */
export function cgroupFolders(self: string | null): string[] {
  const parts = (/^0::\/(.*)$/m.exec(self ?? '')?.[1] ?? '').split('/').filter(Boolean);
  if (parts.includes('..')) return [''];
  return [...parts.map((_, i) => parts.slice(0, parts.length - i).join('/')), ''];
}

/**
 * The tightest memory limit on this process and the least left under any; null without a limit. A limit may be on the
 * root in sight (a container) or on a group under it (a service with `MemoryMax`, or a container that sees the host's
 * groups), and each one above holds too. `/proc/meminfo` may be the host's, so it alone calls a nearly full container
 * roomy. File cache and reclaimable kernel memory count as available, as in the kernel's own `MemAvailable`.
 */
export function cgroupMemory(read: Read = (name) => readOrNull(join(CGROUP_ROOT, name)), self: string | null = readOrNull('/proc/self/cgroup')): CgroupMemory | null {
  const groups = cgroupFolders(self).map((folder) => groupMemory((name) => read(folder ? `${folder}/${name}` : name))).filter((g) => g !== null);
  if (groups.length === 0) return null;
  return { limit: Math.min(...groups.map((g) => g.limit)), available: Math.min(...groups.map((g) => g.available)) };
}
