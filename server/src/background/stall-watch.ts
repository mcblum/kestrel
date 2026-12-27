// Says in the log when the server's one thread was held so long that nobody was answered, and what was under way then
// (docs/designs/kestrel.md, "A server that answers while it works"). Names of passes and commands only: never an
// argument, a path or anything a person wrote.
//
// A timer that fires late does not say why: the computer may have slept. The time counts only as far as the event loop
// was working through it (`eventLoopUtilization`), which a sleep is not.
import { performance, type EventLoopUtilization } from 'node:perf_hooks';
import type { Background } from './registry.ts';

/** How long the thread is held before it is worth a line. */
export const STALL_MS = 500;
/** At most one line in this time; what it leaves out is counted in the next. */
export const STALL_SAY_MS = 60_000;
const LOOK_MS = 100;

export interface StallWatchDeps {
  background: Pick<Background, 'workingSince'>;
  /** What commands are under way, by label (agent-host/commands). */
  commands?(): readonly { what: string }[];
  say?(line: string): void;
  /** The clock and how long the loop was at work, for a test. */
  now?(): number;
  worked?(): number;
}

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

export class StallWatch {
  private last: number;
  private lastWorked: number;
  private saidAt = -Infinity;
  private unsaid = { count: 0, longest: 0 };
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly deps: StallWatchDeps) {
    this.last = this.now();
    this.lastWorked = this.worked();
  }

  /** Looks ten times a second; never holds the process open. Returns what stops it. */
  start(): () => void {
    this.timer = setInterval(() => this.look(), LOOK_MS);
    this.timer.unref();
    return () => {
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
    };
  }

  /** One look: how long since the last, and whether the thread was at work for all of it. */
  look(): void {
    const from = this.last;
    const now = (this.last = this.now());
    const worked = this.worked();
    const held = Math.min(now - from - LOOK_MS, worked - this.lastWorked);
    this.lastWorked = worked;
    if (held < STALL_MS) return;
    if (now - this.saidAt < STALL_SAY_MS) {
      this.unsaid = { count: this.unsaid.count + 1, longest: Math.max(this.unsaid.longest, held) };
      return;
    }
    const passes = this.deps.background.workingSince(from);
    const commands = [...new Set((this.deps.commands?.() ?? []).map((c) => c.what))].slice(0, 5);
    const more = this.unsaid.count > 0 ? ` ${this.unsaid.count} more since the last such line, the longest ${seconds(this.unsaid.longest)}.` : '';
    this.saidAt = now;
    this.unsaid = { count: 0, longest: 0 };
    (this.deps.say ?? ((line) => console.warn(line)))(
      `[kestrel] nothing was answered for ${seconds(held)}. Background passes then: ${passes.join(', ') || 'none'}. Commands: ${commands.join(', ') || 'none'}.${more}`,
    );
  }

  private now(): number {
    return this.deps.now?.() ?? performance.now();
  }

  private worked(): number {
    if (this.deps.worked) return this.deps.worked();
    const used: EventLoopUtilization = performance.eventLoopUtilization();
    return used.active;
  }
}
