// One runner for background passes (docs/designs/kestrel.md, "Background passes"). A pass is work done in the
// background over whatever is current when it runs: reading the account's records, sending this computer's,
// looking at pull requests. Each such loop wants the same three things, and getting any of them wrong is a race:
//
// - one pass at a time, and a pass asked for during one runs once after it (requests in between are merged);
// - a pass asked for "soon" waits a debounce first, the earliest asked-for time winning;
// - a test (or a close) can wait until nothing is running, queued or waiting on a debounce.
//
// The runner holds no domain logic: what a pass does, how two requests merge and how a failure is said are the
// caller's. Time comes from `Timers`, real by default, so a test drives it. Every runner registers itself with the
// server's `Background` (registry.ts), which is how `quiesce()` finds them.
import { inBackground } from '@kestrel/agent-host/commands';
import type { Background } from './registry.ts';

/** Where time comes from: the clock, and timers that can be cancelled. A test hands in its own (`manualTimers`). */
export interface Timers {
  now(): number;
  set(fire: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

/** The real clock and timers. A timer never holds the process open. */
export const realTimers: Timers = {
  now: () => Date.now(),
  set: (fire, ms) => {
    const handle = setTimeout(fire, ms);
    handle.unref?.();
    return handle;
  },
  clear: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

/** What a pass can ask of the runner while it works. */
export interface PassContext {
  /**
   * True once another pass was asked for after this one began: something it read may have changed since, and the
   * next pass reads it again. A pass that reads a list and then acts on each item across awaits checks it (or
   * re-reads the item) before acting, so it never acts on something undone meanwhile.
   */
  readonly superseded: boolean;
}

/** How long a change after a quiet time waits for the others of its burst (`Runner.promptly`). */
export const PROMPT_MS = 50;

export interface RunnerOptions<A> {
  /** Short and stable: what `quiesce()` names when this is still busy. */
  name: string;
  /** How a failed pass is logged: `[kestrel] <failure>: <message>`. Ignored when `onError` is given. */
  failure: string;
  /** The pass. It may throw: the error is logged and the runner goes on. */
  pass(arg: A, ctx: PassContext): Promise<void>;
  /** Two requests that wait for the same pass become one. Default: the later one. */
  merge?(earlier: A, later: A): A;
  /** A request the pass under way already answers: nothing more is queued, and the caller waits for that pass. */
  covers?(running: A, asked: A): boolean;
  /**
   * What a request made during a pass waits for: the pass that answers it (the one queued after; the default), or
   * only the pass under way (`under-way`; the queued pass still runs after it). Some callers were written to the latter.
   */
  answer?: 'answering' | 'under-way';
  /** When set, a pass asked for during one waits this long from when that one ends, as `later` would; default: it runs at once. */
  againAfter?(): number;
  /** Says a failure in the caller's own words; never rethrows. Default: one `console.error` line from `failure`. */
  onError?(error: unknown): void;
  timers?: Timers;
  /** The server's registry; null for a runner nobody waits on (a unit test of its owner). */
  registry: Background | null;
}

/** Options for `later`. */
export interface LaterOptions {
  /**
   * A try again after a failure, not work owed: the runner is settled while only this waits, and `flush` leaves it.
   * (A debounce asked for meanwhile makes the timer count again.)
   */
  retry?: boolean;
}

interface Request<A> {
  arg: A;
  waiters: (() => void)[];
}

interface Running<A> {
  arg: A;
  done: Promise<void>;
  ctx: { superseded: boolean };
}

interface Pending<A> {
  handle: unknown;
  at: number;
  arg: A;
  /** Some debounce (not only a retry) waits on it. */
  owed: boolean;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** One pass at a time; a pass asked for during one runs after it; `settled()` when nothing is running, queued or waiting. */
export class Runner<A = void> {
  private current: Running<A> | null = null;
  private queued: Request<A> | null = null;
  private timer: Pending<A> | null = null;
  private idleWaiters: (() => void)[] = [];
  private isClosed = false;
  private endedAt = -Infinity;
  private readonly timers: Timers;
  private readonly unregister: () => void;

  constructor(private readonly options: RunnerOptions<A>) {
    this.timers = options.timers ?? realTimers;
    this.unregister = options.registry?.register(this) ?? (() => undefined);
  }

  get name(): string {
    return this.options.name;
  }

  /** Whether a pass is running now. */
  get running(): boolean {
    return this.current !== null;
  }

  get closed(): boolean {
    return this.isClosed;
  }

  /**
   * A pass now, or, while one runs, once after it (merged with any other asked for meanwhile). Resolves when the pass
   * that answers this request has ended (see `answer`); never rejects. After `close`, nothing runs and it resolves at once.
   */
  run(arg: A): Promise<void> {
    if (this.isClosed) return Promise.resolve();
    const current = this.current;
    if (!current) return this.start({ arg, waiters: [] });
    if (this.options.covers?.(current.arg, arg)) return current.done;
    current.ctx.superseded = true;
    const queued: Request<A> = this.queued ? { arg: this.merge(this.queued.arg, arg), waiters: this.queued.waiters } : { arg, waiters: [] };
    this.queued = queued;
    // The caller waits only for the pass under way when the queued pass waits `againAfter`, or when it was always so.
    if (this.options.againAfter || this.options.answer === 'under-way') return current.done;
    return new Promise((resolve) => queued.waiters.push(resolve));
  }

  /** A pass after `ms` (a debounce). While one waits, the earlier time wins and the two requests merge. */
  later(ms: number, arg: A, options: LaterOptions = {}): void {
    if (this.isClosed) return;
    if (this.current) this.current.ctx.superseded = true;
    const delay = Math.max(0, ms);
    const at = this.timers.now() + delay;
    const owed = !options.retry;
    const waiting = this.timer;
    if (waiting) {
      const merged: Pending<A> = { ...waiting, arg: this.merge(waiting.arg, arg), owed: waiting.owed || owed };
      if (at >= waiting.at) {
        this.timer = merged;
        return;
      }
      this.timers.clear(waiting.handle);
      this.timer = null;
      this.arm(delay, at, merged.arg, merged.owed);
      return;
    }
    this.arm(delay, at, arg, owed);
  }

  /**
   * How long a change made now waits (for `later`), when passes are to be at least `ms` apart: hardly at all after a
   * quiet time, so what a person just did is not held back for a burst that never comes; the rest of the time otherwise.
   */
  promptly(ms: number): number {
    if (this.current) return ms;
    return Math.max(Math.min(ms, PROMPT_MS), this.endedAt + ms - this.timers.now());
  }

  /** Runs a pass a debounce waits for now, instead of when its time comes. A retry's timer is left alone. */
  flush(): void {
    const waiting = this.timer;
    if (!waiting || !waiting.owed) return;
    this.timers.clear(waiting.handle);
    this.timer = null;
    void this.run(waiting.arg);
  }

  /** Whether anything is running, queued, or waiting on a debounce. */
  busy(): boolean {
    return this.current !== null || this.queued !== null || (this.timer?.owed ?? false);
  }

  /** Whether a pass is running or queued; a debounce waiting does not count. */
  working(): boolean {
    return this.current !== null || this.queued !== null;
  }

  /** Resolves when no pass is running or queued, whatever waits on a debounce. */
  async idle(): Promise<void> {
    while (this.working()) await (this.current?.done ?? Promise.resolve());
  }

  /** What it is doing, for a test that failed to settle. */
  describe(): string {
    const parts = [this.current && 'running', this.queued && 'one more queued', this.timer?.owed && 'waiting on a debounce'].filter(Boolean);
    return `${this.options.name} (${parts.join(', ') || 'idle'})`;
  }

  /** Resolves when the pass under way (if any) has ended; what is queued or waits on a debounce is not waited for. */
  passEnded(): Promise<void> {
    return this.current?.done ?? Promise.resolve();
  }

  /** Resolves when nothing is running, nothing is queued and no debounce waits (a retry's timer does not count). */
  settled(): Promise<void> {
    if (!this.busy()) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  /** Stops it: a waiting timer is cancelled, a queued pass dropped, and the pass under way waited for. */
  async close(): Promise<void> {
    this.isClosed = true;
    if (this.timer) this.timers.clear(this.timer.handle);
    this.timer = null;
    const queued = this.queued;
    this.queued = null;
    for (const resolve of queued?.waiters ?? []) resolve();
    await this.current?.done;
    this.unregister();
    this.checkIdle();
  }

  private merge(earlier: A, later: A): A {
    return this.options.merge ? this.options.merge(earlier, later) : later;
  }

  private arm(delay: number, at: number, arg: A, owed: boolean): void {
    const handle = this.timers.set(() => {
      const fired = this.timer;
      if (!fired || fired.handle !== handle) return;
      this.timer = null;
      void this.run(fired.arg);
      this.checkIdle();
    }, delay);
    this.timer = { handle, at, arg, owed };
  }

  private start(request: Request<A>): Promise<void> {
    const ctx = { superseded: false };
    let finish!: () => void;
    const done = new Promise<void>((resolve) => (finish = resolve));
    const running: Running<A> = { arg: request.arg, done, ctx };
    this.current = running;
    let body: Promise<void>;
    try {
      // Its commands, and those of whatever it sets going, go after a person's (agent-host commands/queue.ts).
      body = inBackground(() => this.options.pass(request.arg, { get superseded() { return ctx.superseded; } }));
    } catch (error) {
      body = Promise.reject(error);
    }
    void body
      .catch((error: unknown) => this.fail(error))
      .finally(() => {
        this.current = null;
        this.endedAt = this.timers.now();
        this.options.registry?.passEnded(this.options.name);
        this.next();
        finish();
        for (const resolve of request.waiters) resolve();
        this.checkIdle();
      });
    return done;
  }

  /** After a pass: the one queued meanwhile, unless closed. */
  private next(): void {
    const queued = this.queued;
    this.queued = null;
    if (!queued) return;
    if (this.isClosed) {
      for (const resolve of queued.waiters) resolve();
      return;
    }
    if (this.options.againAfter) this.later(this.options.againAfter(), queued.arg);
    else void this.start(queued);
  }

  private fail(error: unknown): void {
    try {
      if (this.options.onError) this.options.onError(error);
      else console.error(`[kestrel] ${this.options.failure}: ${messageOf(error)}`);
    } catch (logged) {
      console.error(`[kestrel] ${this.options.failure}: ${messageOf(error)} (and saying so failed: ${messageOf(logged)})`);
    }
  }

  private checkIdle(): void {
    if (this.busy() || this.idleWaiters.length === 0) return;
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const resolve of waiters) resolve();
  }
}

/** Timers a test drives: nothing fires until `advance`. */
export interface ManualTimers extends Timers {
  /** Moves the clock on by `ms`, firing every timer due by then, in order. */
  advance(ms: number): void;
  /** How many timers wait. */
  pending(): number;
}

export function manualTimers(start = 0): ManualTimers {
  let now = start;
  let nextId = 0;
  const due = new Map<number, { at: number; fire: () => void }>();
  return {
    now: () => now,
    set: (fire, ms) => {
      const id = ++nextId;
      due.set(id, { at: now + Math.max(0, ms), fire });
      return id;
    },
    clear: (handle) => void due.delete(handle as number),
    advance(ms) {
      const until = now + ms;
      for (;;) {
        const next = [...due.entries()].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!next) break;
        due.delete(next[0]);
        now = next[1].at;
        next[1].fire();
      }
      now = until;
    },
    pending: () => due.size,
  };
}
