// When the held records are sealed again under the current account key (reseal.ts): one pass at a time, when the link
// comes up and when the key changed, and again later when some were left. Nothing is remembered across a restart: the
// next link starts a pass, and the service lists what is still under an older key.
import type { Background } from '../../background/registry.ts';
import { Runner, type Timers } from '../../background/runner.ts';
import type { ResealOutcome } from './reseal.ts';

/** How long until records left under an older key (refused, or the service failing) are tried again; doubled each time. */
export const RESEAL_RETRY_MS = 10 * 60_000;
export const RESEAL_RETRY_MAX_MS = 6 * 60 * 60_000;

export interface ResealRunnerDeps {
  /** The link is up, and this computer is of the account. */
  up(): boolean;
  /** Reads the account key again: it may have changed since, which refuses every write under the old one. */
  sync(): Promise<void>;
  reseal(goOn: () => boolean): Promise<ResealOutcome>;
  registry: Background | null;
  timers?: Timers;
}

export class ResealRunner {
  private readonly runner: Runner<boolean>;
  private retryMs = RESEAL_RETRY_MS;

  constructor(private readonly deps: ResealRunnerDeps) {
    this.runner = new Runner<boolean>({
      name: 'connect-reseal',
      failure: 'could not re-seal held conversations under the new key',
      registry: deps.registry,
      merge: (earlier, later) => earlier || later,
      pass: (syncFirst) => this.pass(syncFirst),
      ...(deps.timers ? { timers: deps.timers } : {}),
    });
  }

  /** The link came up or the key changed; resolves when the pass that answers this has ended. */
  run(): Promise<void> {
    return this.runner.run(false);
  }

  private async pass(syncFirst: boolean): Promise<void> {
    const up = () => this.deps.up() && !this.runner.closed;
    if (!up()) return;
    // A failed call counts as left: with the link gone it waits for the next one, which starts a pass.
    let left = true;
    try {
      if (syncFirst) await this.deps.sync();
      left = (await this.deps.reseal(up)).left === 'some';
    } finally {
      if (!left) this.retryMs = RESEAL_RETRY_MS;
      else if (up()) {
        this.runner.later(this.retryMs, true, { retry: true });
        this.retryMs = Math.min(this.retryMs * 2, RESEAL_RETRY_MAX_MS);
      }
    }
  }

  /** Resolves when the pass under way, if any, has ended. */
  passed(): Promise<void> {
    return this.runner.passEnded();
  }

  close(): Promise<void> {
    return this.runner.close();
  }
}
