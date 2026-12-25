// The CPU time used by the root of the cgroup tree this process can see, on Linux with cgroup v2. On a computer of its own
// that root is the whole computer; in a container it is the container, whatever else runs on the same cores.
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
