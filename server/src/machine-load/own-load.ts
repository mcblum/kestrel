// The 1-minute load average of a container, measured from its own processes. `/proc/loadavg` there is the host's: it
// counts every other container's work too. The kernel's meaning is kept: the tasks (threads) running, waiting for a core
// or in uninterruptible sleep, looked at every 5 seconds and decayed over a minute.
//
// `/proc` is the one source that says it in a system container (LXC) and in an application container (Docker,
// Kubernetes) alike: each lists its own processes and nobody else's. cgroup v2 counts no running tasks, and its
// pressure figures say how long something waited, never how many did. Null rather than a wrong number where `/proc` does
// not show just this container's processes: the host's process namespace, or processes of other users hidden. Containers
// may share a process namespace (the containers of one pod): an active process is counted only when its cgroup is in this
// container's, and nothing is said when that cannot be told.
//
// Cost: one small file per process at each look. The threads of a process are read only when it used CPU time since the
// last look or had an active thread then, and otherwise once a minute in turn, for one that went into uninterruptible
// sleep without using a clock tick. The reading gives way to other work every few milliseconds.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';

/** How often the tasks are counted: the kernel's own interval. */
export const LOOK_MS = 5_000;
/** What the average is over; nothing is said before this much was seen. */
const OVER_MS = 60_000;
/** Looks further apart than this (a frozen container, a computer asleep) are not one average: it starts again. */
const GAP_MS = 30_000;
/** How long the reading may hold the event loop at once. */
const SLICE_MS = 5;
/** Every process has its threads read at least once in this many looks. */
const FULL_EVERY = OVER_MS / LOOK_MS;

export interface OwnLoadOptions {
  /** `/proc`; a test gives a folder that looks like it. */
  root?: string;
  /** The cgroup tree in sight; a test gives a folder that looks like it. */
  cgroups?: string;
  /** This process, whose main thread is the one reading: always running then, so it is counted by `ownBusy` instead. */
  pid?: number;
  /** The share of the time since it was last asked that this process's main thread was busy, 0..1. */
  ownBusy?: () => number;
  /** A steady clock, in milliseconds. */
  now?: () => number;
}

/** A container's own load average. */
export interface OwnLoadSource {
  /** Over the last minute, or null while it is not known. */
  value(): number | null;
  close(): void;
}

function loopBusy(): () => number {
  let last = performance.eventLoopUtilization();
  return () => {
    const now = performance.eventLoopUtilization();
    const { utilization } = performance.eventLoopUtilization(now, last);
    last = now;
    return Number.isFinite(utilization) ? utilization : 0;
  };
}

/** A `stat` line's state, CPU time and thread count. The name in brackets may hold spaces and brackets itself. */
export function parseStat(text: string): { state: string; ticks: number; threads: number } | null {
  const end = text.lastIndexOf(')');
  if (end < 0) return null;
  // From the state (field 3): user and system time are fields 14 and 15, the threads field 20.
  const fields = text.slice(end + 1).trim().split(/\s+/);
  const ticks = Number(fields[11]) + Number(fields[12]);
  const threads = Number(fields[17]);
  return fields[0] && Number.isFinite(ticks) && Number.isFinite(threads) ? { state: fields[0], ticks, threads } : null;
}

/** A cgroup path that leads out of the root in sight. */
const outside = (group: string): boolean => group.split('/').includes('..');

const active = (state: string): boolean => state === 'R' || state === 'D';

export class OwnLoad implements OwnLoadSource {
  private readonly root: string;
  private readonly cgroups: string;
  private readonly pid: number;
  private readonly ownBusy: () => number;
  private readonly now: () => number;
  private sum = 0;
  private weight = 0;
  private since: number | null = null;
  private last: number | null = null;
  private looks = 0;
  /** Each process's CPU time at the last look, and whether a thread of it was active. */
  private seen = new Map<string, { ticks: number; active: boolean }>();
  private looking = false;
  private timer: NodeJS.Timeout | undefined;

  constructor(options: OwnLoadOptions = {}) {
    this.root = options.root ?? '/proc';
    this.cgroups = options.cgroups ?? '/sys/fs/cgroup';
    this.pid = options.pid ?? process.pid;
    this.ownBusy = options.ownBusy ?? loopBusy();
    this.now = options.now ?? (() => performance.now());
  }

  /** Looks now and at every interval. The timer never holds the process open. */
  start(): this {
    if (this.timer) return this;
    void this.look();
    this.timer = setInterval(() => void this.look(), LOOK_MS);
    this.timer.unref();
    return this;
  }

  close(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  value(): number | null {
    if (this.since === null || this.last === null || this.last - this.since < OVER_MS || this.now() - this.last > GAP_MS) return null;
    return this.sum / this.weight;
  }

  /** Counts the tasks once and takes them into the average. One at a time; never throws. */
  async look(): Promise<void> {
    if (this.looking) return;
    this.looking = true;
    try {
      const at = this.now();
      const count = await this.count();
      if (count === null) return this.forget();
      if (this.last !== null && at - this.last > GAP_MS) this.forget();
      const kept = Math.exp(-(this.last === null ? LOOK_MS : at - this.last) / OVER_MS);
      this.sum = this.sum * kept + count * (1 - kept);
      // What the looks so far weigh together: the average is of what was seen, not of an idle time before it.
      this.weight = this.weight * kept + (1 - kept);
      this.since ??= at;
      this.last = at;
    } finally {
      this.looking = false;
    }
  }

  private forget(): void {
    this.sum = 0;
    this.weight = 0;
    this.since = null;
    this.last = null;
  }

  private read(...path: string[]): string | null {
    try {
      return readFileSync(join(this.root, ...path), 'latin1');
    } catch {
      return null; // The process ended meanwhile, or is not ours to read.
    }
  }

  private list(...path: string[]): string[] {
    try {
      return readdirSync(join(this.root, ...path)).filter((name) => /^\d+$/.test(name));
    } catch {
      return [];
    }
  }

  /** Whether what is listed is this container's processes, all of them and no others. */
  private showsJustOurs(): boolean {
    // The first process is there unless others' are hidden; the kernel's own threads are listed only on the host.
    if (this.read('1', 'stat') === null || this.read('2', 'comm')?.trim() === 'kthreadd') return false;
    const options = (this.read('self', 'mounts') ?? '').split('\n').map((line) => line.split(' ')).findLast((mount) => mount[1] === '/proc')?.[3] ?? '';
    return !/(?:^|,)hidepid=(?!0\b|off\b)/.test(options);
  }

  /** A process's cgroup v2 path as this container sees it (`/`, `/../other` for one outside it); null when it is not said. */
  private groupOf(pid: string): string | null {
    return /^0::(\/.*)$/m.exec(this.read(pid, 'cgroup') ?? '')?.[1] ?? null;
  }

  /** Whether groups are named from this container's own root: ours is under it, and is there in the tree in sight. */
  private groupsAreOurs(): boolean {
    const own = this.groupOf('self');
    return own !== null && !outside(own) && existsSync(join(this.cgroups, own, 'cgroup.procs'));
  }

  private async count(): Promise<number | null> {
    const own = Math.min(1, Math.max(0, this.ownBusy()));
    if (!this.showsJustOurs() || !this.groupsAreOurs()) return null;
    const turn = this.looks++ % FULL_EVERY;
    const seen = new Map<string, { ticks: number; active: boolean }>();
    let count = own;
    let began = performance.now();
    const rest = async (): Promise<void> => {
      if (performance.now() - began < SLICE_MS) return;
      await new Promise((resolve) => setImmediate(resolve));
      began = performance.now();
    };
    for (const pid of this.list()) {
      await rest();
      const stat = parseStat(this.read(pid, 'stat') ?? '');
      if (!stat) continue;
      const before = this.seen.get(pid);
      const mine = Number(pid) === this.pid;
      let running = 0;
      if (stat.threads <= 1) running = !mine && active(stat.state) ? 1 : 0;
      else if (!before || before.active || before.ticks !== stat.ticks || active(stat.state) || Number(pid) % FULL_EVERY === turn) {
        for (const thread of this.list(pid, 'task')) {
          await rest();
          if (mine && thread === pid) continue;
          const task = parseStat(this.read(pid, 'task', thread, 'stat') ?? '');
          if (task && active(task.state)) running++;
        }
      }
      if (running > 0) {
        const group = this.groupOf(pid);
        // Ended meanwhile, or another container's that shares this process namespace.
        if (group === null || outside(group)) running = 0;
      }
      count += running;
      seen.set(pid, { ticks: stat.ticks, active: running > 0 });
    }
    this.seen = seen;
    return count;
  }
}
