// How many commands run at once, and which goes next: a person's before background work's, and background work never in
// every place, so a sweep over many worktrees leaves room for a click. A command that runs long (a clone, a push, a
// hung mount) gives its place up after a while: it goes on, and holds up nothing.
import type { WaitedFor } from './waiting.ts';

export interface QueueLimits {
  /** Commands holding a place at once. */
  total: number;
  /** Of those, at most this many of background work's. */
  background: number;
  /** After this long a command that still runs no longer holds its place. */
  placeMs: number;
}

export const COMMAND_LIMITS: QueueLimits = { total: 8, background: 4, placeMs: 20_000 };

interface Waiting {
  begin(): void;
}

export class CommandQueue {
  private readonly waiting: Record<WaitedFor, Waiting[]> = { person: [], background: [] };
  private readonly held: Record<WaitedFor, number> = { person: 0, background: 0 };

  private readonly limits: QueueLimits;

  constructor(limits: QueueLimits = COMMAND_LIMITS) {
    this.limits = limits;
  }

  /**
   * Calls `begin` when there is a place, now if there is one; `begin` is given what frees the place, which may be called
   * more than once. Returns the undo: true when it was still waiting, and `begin` is then never called.
   */
  enter(who: WaitedFor, begin: (leave: () => void) => void): () => boolean {
    const entry: Waiting = {
      begin: () => {
        this.held[who]++;
        let holds = true;
        const leave = () => {
          if (!holds) return;
          holds = false;
          clearTimeout(timer);
          this.held[who]--;
          this.next();
        };
        const timer = setTimeout(leave, this.limits.placeMs);
        timer.unref?.();
        begin(leave);
      },
    };
    this.waiting[who].push(entry);
    this.next();
    return () => {
      const at = this.waiting[who].indexOf(entry);
      if (at < 0) return false;
      this.waiting[who].splice(at, 1);
      return true;
    };
  }

  private next(): void {
    while (this.held.person + this.held.background < this.limits.total) {
      const entry = this.waiting.person.shift() ?? (this.held.background < this.limits.background ? this.waiting.background.shift() : undefined);
      if (!entry) return;
      entry.begin();
    }
  }
}
