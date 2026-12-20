// Kestrel Connect answering 429 without a code of its own: the edge in front of it (or the service) is busy, not
// refusing. Every call holds off together (one gate per connection), for `Retry-After` when the answer says, else a
// backoff with jitter, and tries again; it is never shown as an error while the tries last.
import { BUSY_WAIT_MAX_MS, ServiceBusy } from './service.ts';

export { BUSY_REASON, BUSY_WAIT_MAX_MS, isBusy, retryAfterOf, ServiceBusy } from './service.ts';

/** How many times one call is tried while the service is busy before the busy answer is the caller's. */
export const BUSY_TRIES = 6;
const BUSY_FIRST_MS = 1_000;
/**
 * After a busy wait, calls go one at a time this far apart (5 a second, inside the edge's 10 a second per address), the
 * first being the probe: a burst held back is let out at a steady pace, not all at once into another 429.
 */
export const BUSY_PACE_MS = 200;
/** Pacing lasts this long after the probe that ends a busy wait is answered. */
export const BUSY_PACE_FOR_MS = 30_000;

export interface BusyClock {
  now(): number;
  random(): number;
}

const realClock: BusyClock = { now: () => Date.now(), random: () => Math.random() };

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', aborted);
      resolve();
    }, ms);
    timer.unref?.();
    const aborted = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener('abort', aborted, { once: true });
  });
}

/** One per connection to the service: while it is busy every call waits, so a burst is not sent again at once. */
/** `promise` settled (either way), or `signal` given up. */
function settled(promise: Promise<unknown>, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const aborted = () => reject(signal?.reason);
    signal?.addEventListener('abort', aborted, { once: true });
    void promise.then(() => undefined, () => undefined).then(() => {
      signal?.removeEventListener('abort', aborted);
      resolve();
    });
  });
}

/**
 * One per connection to the service. While it is busy every call waits; when the wait ends one call goes alone as the
 * probe and the rest wait for its answer (busy again: everyone waits again); then they go one every `BUSY_PACE_MS`.
 */
export class BusyGate {
  private until = 0;
  private attempts = 0;
  /** Until when calls are let out one per `BUSY_PACE_MS`. */
  private pacingUntil = 0;
  /** When the last paced call (or the probe's answer) actually went: the next goes `BUSY_PACE_MS` after it, never sooner. */
  private lastSent = -Infinity;
  /** The paced calls in line, one after another: each is settled when its call has gone (or given up). */
  private line: Promise<void> = Promise.resolve();
  /** How many calls are in line now: while any are, a new call joins the end rather than going ahead. */
  private inLine = 0;
  /** A busy wait ended with no probe sent yet: the next call to go is the probe. */
  private probeOwed = false;
  /** The probe on its way: every other call waits until it is answered. */
  private probing: Promise<void> | null = null;

  constructor(private readonly clock: BusyClock = realClock) {}

  /** The service said busy: hold every call for `retryAfterMs`, or for the next backoff step with jitter. */
  hold(retryAfterMs: number | null): number {
    const backoff = Math.min(BUSY_WAIT_MAX_MS, BUSY_FIRST_MS * 2 ** this.attempts);
    this.attempts += 1;
    const delay = retryAfterMs ?? Math.round(backoff * (0.5 + this.clock.random() * 0.5));
    this.until = Math.max(this.until, this.clock.now() + delay);
    this.pacingUntil = Math.max(this.pacingUntil, this.until + BUSY_PACE_FOR_MS);
    this.probeOwed = true;
    return delay;
  }

  /** Until when calls wait (0: not busy). */
  heldUntil(): number {
    return this.until > this.clock.now() ? this.until : 0;
  }

  /**
   * Waits until this call may go: while busy; while a probe is on its way; then, while pacing, for its turn. Answers a
   * function to call with the probe's answer when this call is the probe, else null. Given up with `signal`.
   */
  private async admit(signal?: AbortSignal): Promise<((busyAgain: boolean) => void) | null> {
    for (;;) {
      const now = this.clock.now();
      if (this.until > now) {
        await sleep(this.until - now, signal);
        continue;
      }
      if (this.probing) {
        await settled(this.probing, signal);
        continue;
      }
      if (this.probeOwed) {
        this.probeOwed = false;
        let answered: () => void = () => undefined;
        this.probing = new Promise<void>((resolve) => (answered = resolve));
        return (busyAgain) => {
          this.probing = null;
          // Answered and not busy: the paced calls start one step after it, and pacing lasts from now, however long the
          // probe took (a call may take two minutes), so those held back are never let out together.
          if (!busyAgain) {
            const now = this.clock.now();
            this.lastSent = Math.max(this.lastSent, now);
            this.pacingUntil = Math.max(this.pacingUntil, now + BUSY_PACE_FOR_MS);
          }
          answered();
        };
      }
      // Not pacing and nobody in line: straight through. While calls are in line, a new one joins the end.
      if (now >= this.pacingUntil && this.inLine === 0) return null;
      if (await this.takeTurn(signal)) return null;
    }
  }

  /**
   * Waits in line for this call's turn: after the call before it has actually gone, and `BUSY_PACE_MS` after that, by
   * the clock at the moment it goes, so timers that fire late (a stalled event loop) never let two out together. True
   * when it may go now; false when the service turned busy (or a probe is owed) meanwhile, and the call waits again.
   */
  private async takeTurn(signal?: AbortSignal): Promise<boolean> {
    const before = this.line;
    let gone: () => void = () => undefined;
    this.line = new Promise<void>((resolve) => (gone = resolve));
    this.inLine++;
    // Whether this call's predecessor has gone: a call given up before that keeps its place until it has, so the calls
    // behind it never overtake the ones in front.
    let reached = false;
    try {
      await settled(before, signal);
      reached = true;
      for (;;) {
        const now = this.clock.now();
        if (this.until > now || this.probing || this.probeOwed) return false;
        const wait = this.lastSent + BUSY_PACE_MS - now;
        if (wait <= 0) break;
        await sleep(wait, signal);
      }
      this.lastSent = this.clock.now();
      return true;
    } finally {
      this.inLine--;
      if (reached) gone();
      else void before.then(gone, gone);
    }
  }

  /** Waits until a call may go (tests, and a caller that sends outside `run`). */
  async wait(signal?: AbortSignal): Promise<void> {
    const probe = await this.admit(signal);
    probe?.(false);
  }

  /**
   * `call`, held while busy and tried again on a busy answer, at most `BUSY_TRIES` times; any other answer is the
   * caller's. A busy answer holds every call, the last try's too, for what it said.
   */
  async run<T>(call: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    for (let tries = 1; ; tries++) {
      const probe = await this.admit(signal);
      try {
        const answer = await call();
        this.attempts = 0;
        probe?.(false);
        return answer;
      } catch (error) {
        const busy = error instanceof ServiceBusy;
        if (busy) this.hold(error.retryAfterMs);
        probe?.(busy);
        if (!busy || tries >= BUSY_TRIES) throw error;
      }
    }
  }
}
