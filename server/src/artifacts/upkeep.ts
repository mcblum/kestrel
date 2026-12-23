// The artifacts' clock (docs/designs/kestrel-artifacts.md, section 9 and "Additions after approval", 2026-12-22): the
// 30-day purge of removed artifacts, and the move to Removed of each artifact whose expiry has passed. With an account
// the sync also purges in its own pass, once it has read the account (connect/link/artifacts-sync.ts); this pass, through
// the runner, does both here at start, every six hours, and at the soonest expiry still to come, so an artifact moves at
// the time chosen and not hours later. Either is harmless twice: a purged artifact has nothing left to purge, and an
// expired one is written the same by every computer (`expiryRemoval`).
import type { Background } from '../background/registry.ts';
import { realTimers, Runner, type Timers } from '../background/runner.ts';
import type { ArtifactStore } from './store.ts';

/** How often the purge looks with nothing else asking (30 days needs a clock). */
export const ARTIFACT_UPKEEP_EVERY_MS = 6 * 60 * 60 * 1000;
/** A moment after an expiry, so the pass that wakes for it finds it due on any clock that rounds. */
const AFTER_EXPIRY_MS = 1_000;

export class ArtifactUpkeep {
  private readonly runner: Runner;
  private readonly timers: Timers;
  private tick: unknown = null;
  private expiryTimer: { handle: unknown; at: number } | null = null;
  private stopWatching: () => void = () => undefined;
  private closed = false;

  constructor(private readonly store: ArtifactStore, registry: Background | null, timers: Timers = realTimers) {
    this.timers = timers;
    this.runner = new Runner({
      name: 'artifact-upkeep',
      failure: 'could not move expired artifacts or purge removed ones',
      registry,
      timers,
      pass: async () => {
        await this.store.expireDue();
        await this.store.purgeExpired();
        await this.planExpiry();
      },
    });
  }

  start(): void {
    this.runner.later(0, undefined);
    this.every();
    // An expiry set or cleared here or taken in from another computer moves the next wake.
    // A failed lookup is reported and left to the next pass (the runner's or the six-hour tick), never thrown unhandled.
    this.stopWatching = this.store.onChange(() => void this.planExpiry().catch((error: unknown) => {
      console.error('[kestrel] could not plan the next artifact expiry', error instanceof Error ? error.message : String(error));
      this.runner.later(0, undefined, { retry: true });
    }));
  }

  private every(): void {
    if (this.closed) return;
    this.tick = this.timers.set(() => {
      // Not work owed: a test waiting for quiet does not wait six hours for it.
      this.runner.later(0, undefined, { retry: true });
      this.every();
    }, ARTIFACT_UPKEEP_EVERY_MS);
  }

  /** A wake at the soonest expiry to come (none past the six-hour tick, which looks anyway). */
  private async planExpiry(): Promise<void> {
    if (this.closed) return;
    const next = await this.store.nextExpiry();
    if (this.closed) return;
    const now = this.timers.now();
    const at = next === null || next - now > ARTIFACT_UPKEEP_EVERY_MS ? null : Math.max(next, now) + AFTER_EXPIRY_MS;
    if (this.expiryTimer && this.expiryTimer.at === at) return;
    if (this.expiryTimer) this.timers.clear(this.expiryTimer.handle);
    this.expiryTimer = null;
    if (at === null) return;
    const handle = this.timers.set(() => {
      this.expiryTimer = null;
      this.runner.later(0, undefined, { retry: true });
    }, at - now);
    this.expiryTimer = { handle, at };
  }

  async close(): Promise<void> {
    this.closed = true;
    this.stopWatching();
    if (this.tick !== null) this.timers.clear(this.tick);
    if (this.expiryTimer) this.timers.clear(this.expiryTimer.handle);
    await this.runner.close();
  }
}
