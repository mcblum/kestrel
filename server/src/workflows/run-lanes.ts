// The workflow runner's one queue taken by run (workflows/runner.ts): events of one run, and of runs that share what
// they work in, go one at a time and in order; events of others go beside them. A step can take seconds (a worktree is
// made, an agent is started or stopped), and with one line for everything a person's answer to one run waited for every
// other run's step in front of it.

/** An event of the queue. `person`: someone waits for it, so it is not held back by the limit. */
export interface Laned {
  person?: true;
}

/** How many runs move at once unasked (a restart picks up every run there is); a person's go beyond it. */
export const LANES = 4;

/** When what is known of the runs could not be read, the next look at it. */
export const READ_AGAIN_MS = 5_000;

export class RunLanes<T extends Laned> {
  /** What each event under way holds. */
  private readonly under = new Map<T, readonly string[]>();
  private wake: () => void = () => undefined;
  private waiters: { key: string; done: () => void }[] = [];

  /**
   * `queue`: the events, oldest first, which the owner adds to (at the front for what must come before the rest).
   * `dropped`: what is known of the runs could not be read; tells who asked for an event that it was not done and
   * answers true, and the event is then never taken, or false for one that stays queued for the next drain.
   */
  constructor(private readonly queue: T[], private readonly keysOf: (item: T, about: never) => readonly string[], private readonly dropped: (item: T, error: unknown) => boolean = () => false) {}

  /** Something was queued: the drain under way looks again. */
  look(): void {
    this.wake();
  }

  /** Resolves once nothing under `key` is under way or queued. */
  through(key: string): Promise<void> {
    return new Promise((done) => this.waiters.push({ key, done }));
  }

  /** Takes every event, those queued meanwhile too; resolves when none is left. `take` never rejects. */
  async drain<A>(about: () => Promise<A>, take: (item: T) => Promise<void>): Promise<void> {
    for (;;) {
      // Made before anything is looked at, so what is queued or ends during the look is not missed.
      const woken = new Promise<void>((resolve) => (this.wake = resolve));
      let known: A | null = null;
      try {
        if (this.queue.length > 0) known = await about();
      } catch (error) {
        this.failed(error);
        if (this.under.size === 0) throw error;
        // What is under way goes on, for as long as it takes; what stays queued does not wait for it.
        const again = setTimeout(this.wake, READ_AGAIN_MS);
        await woken;
        clearTimeout(again);
        continue;
      }
      if (known !== null) for (const [item, keys] of this.ready(known)) this.start(item, keys, take);
      this.answer(known);
      if (this.under.size === 0 && this.queue.length === 0) return;
      await woken;
    }
  }

  /**
   * What is known of the runs could not be read, so nothing queued can be taken now: who asked for an event is told, and
   * nobody goes on waiting but for what is under way.
   */
  failed(error: unknown): void {
    this.queue.splice(0, this.queue.length, ...this.queue.filter((item) => !this.dropped(item, error)));
    const busy = new Set([...this.under.values()].flat());
    const over = this.waiters.filter(({ key }) => !busy.has(key));
    this.waiters = this.waiters.filter(({ key }) => busy.has(key));
    for (const { done } of over) done();
  }

  /** Nothing more is taken: nobody is left waiting. */
  close(): void {
    for (const { done } of this.waiters.splice(0)) done();
  }

  private start(item: T, keys: readonly string[], take: (item: T) => Promise<void>): void {
    this.under.set(item, keys);
    void take(item).finally(() => {
      this.under.delete(item);
      this.wake();
    });
  }

  /** The events that may start now, taken off the queue: one that has to wait holds back every later one of its own. */
  private ready(about: unknown): [T, readonly string[]][] {
    const held = new Set([...this.under.values()].flat());
    let free = LANES - [...this.under.keys()].filter((item) => !item.person).length;
    const out: [T, readonly string[]][] = [];
    const left: T[] = [];
    for (const item of this.queue) {
      const keys = this.keysOf(item, about as never);
      const starts = !keys.some((key) => held.has(key)) && (item.person === true || free > 0);
      for (const key of keys) held.add(key);
      if (!starts) {
        left.push(item);
        continue;
      }
      if (!item.person) free--;
      out.push([item, keys]);
    }
    this.queue.splice(0, this.queue.length, ...left);
    return out;
  }

  /** Lets go of those who wait for something that is over. */
  private answer(about: unknown): void {
    if (this.waiters.length === 0) return;
    const busy = new Set([...this.under.values()].flat());
    if (about !== null) for (const item of this.queue) for (const key of this.keysOf(item, about as never)) busy.add(key);
    // Something came in after the look: it is looked at next, and nobody is told it is over before that.
    else if (this.queue.length > 0) return;
    this.waiters = this.waiters.filter(({ key, done }) => {
      if (busy.has(key)) return true;
      done();
      return false;
    });
  }
}
