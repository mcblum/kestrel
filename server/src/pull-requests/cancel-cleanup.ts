// What a cancelled pull request workflow still had under way (its review, its Autopilot, its agent's turn) is stopped here,
// after the cancel was answered: nobody waits for it. The run says it is owed (`cancellationPending`), so a restart takes
// it up again. Each run has a lane of its own: a host call or an agent slow to stop in one holds up no other. A failure is
// tried again; when the first tries are used up the session is told, once, and it goes on being tried now and then.
import type { Background } from '../background/registry.ts';
import { Runner, type Timers } from '../background/runner.ts';

/** How long after each failure in a row it is tried again. */
export const CLEANUP_RETRIES_MS: readonly number[] = [1_000, 5_000, 15_000, 60_000];
/** How often once those are used up and the session was told. */
export const CLEANUP_LATER_MS = 10 * 60_000;

export interface CancelCleanupDeps {
  /** Stops what the run still owns. Throws why it could not. */
  handBack(runId: string): Promise<void>;
  /** The step of the run being carried out now, if any: what it leaves behind is the cancelled run's too. Never rejects. */
  stepUnderWay(runId: string): Promise<void> | undefined;
  /** Records that nothing is owed any more. */
  settled(runId: string): Promise<void>;
  /** The first tries are used up. */
  failed(runId: string, reason: string): Promise<void> | void;
  registry: Background | null;
  timers?: Timers;
}

interface Lane {
  runner: Runner;
  failures: number;
}

export class CancelCleanup {
  private readonly lanes = new Map<string, Lane>();
  private closed = false;

  constructor(private readonly deps: CancelCleanupDeps) {}

  /** The run's clean-up is owed: begun now, unless it is under way or waits to be tried again. `now`: a person asked again. */
  owe(runId: string, now = false): void {
    if (this.closed) return;
    const lane = this.lanes.get(runId);
    if (lane) {
      if (now && !lane.runner.running) void lane.runner.run();
      return;
    }
    const made: Lane = {
      failures: 0,
      runner: new Runner({
        name: `pr-workflow-cancel ${runId}`,
        failure: 'a cancelled pull request workflow could not be cleaned up',
        pass: () => this.pass(runId, made),
        registry: this.deps.registry,
        ...(this.deps.timers ? { timers: this.deps.timers } : {}),
      }),
    };
    this.lanes.set(runId, made);
    void made.runner.run();
  }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.all([...this.lanes.values()].map((lane) => lane.runner.close()));
    this.lanes.clear();
  }

  private async pass(runId: string, lane: Lane): Promise<void> {
    try {
      for (;;) {
        // Looked at before the run is read: a step that began earlier may still start a review or turn Autopilot on.
        const step = this.deps.stepUnderWay(runId);
        await this.deps.handBack(runId);
        if (!step) break;
        await step;
      }
      await this.deps.settled(runId);
    } catch (error) {
      const wait = CLEANUP_RETRIES_MS[lane.failures++];
      if (!this.closed) lane.runner.later(wait ?? CLEANUP_LATER_MS, undefined, { retry: true });
      if (lane.failures === CLEANUP_RETRIES_MS.length + 1) await this.deps.failed(runId, error instanceof Error ? error.message : String(error));
      throw error;
    }
    // Closed once this pass has ended: it cannot wait for itself.
    this.lanes.delete(runId);
    void lane.runner.close();
  }
}
