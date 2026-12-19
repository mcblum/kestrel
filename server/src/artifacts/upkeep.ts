// The 30-day purge of removed artifacts on a computer with no account (docs/designs/kestrel-artifacts.md, section 9).
// With an account the sync purges in its own pass, once it has read the account (connect/link/artifacts-sync.ts); this
// one pass, through the runner, does it here too, at start and every six hours. Purging twice is harmless: a purged
// artifact has no versions left to purge.
import type { Background } from '../background/registry.ts';
import { realTimers, Runner, type Timers } from '../background/runner.ts';
import type { ArtifactStore } from './store.ts';

/** How often the purge looks with nothing else asking (30 days needs a clock). */
export const ARTIFACT_UPKEEP_EVERY_MS = 6 * 60 * 60 * 1000;

export class ArtifactUpkeep {
  private readonly runner: Runner;
  private readonly timers: Timers;
  private tick: unknown = null;
  private closed = false;

  constructor(private readonly store: ArtifactStore, registry: Background | null, timers: Timers = realTimers) {
    this.timers = timers;
    this.runner = new Runner({ name: 'artifact-upkeep', failure: 'could not purge removed artifacts', registry, timers, pass: async () => void (await this.store.purgeExpired()) });
  }

  start(): void {
    this.runner.later(0, undefined);
    this.every();
  }

  private every(): void {
    if (this.closed) return;
    this.tick = this.timers.set(() => {
      // Not work owed: a test waiting for quiet does not wait six hours for it.
      this.runner.later(0, undefined, { retry: true });
      this.every();
    }, ARTIFACT_UPKEEP_EVERY_MS);
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.tick !== null) this.timers.clear(this.tick);
    await this.runner.close();
  }
}
