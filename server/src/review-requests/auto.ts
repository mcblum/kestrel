// Starting reviews on their own (Settings → Code reviews, "Start reviews on their own").
// Which requests, and how many at once, is one pure rule (`reviewsToStart`); this runs it whenever
// the list, the setting or the sessions may have changed, and starts what it names. A start that
// is refused is not retried: its reason is put on the request (store.ts `note`) so its page says
// why, and is tried again only when the setting changes.
import type { ReviewRequest } from '@kestrel/agent-contract/shared/review-requests';
import { reviewsToStart, type ReviewAutomation } from '@kestrel/agent-contract/shared/review-settings';
import type { ReviewRequestStore } from './store.ts';
import type { Background } from '../background/registry.ts';
import { Runner } from '../background/runner.ts';

export interface ReviewStarterDeps {
  settings(): Promise<ReviewAutomation>;
  sessions(): Promise<readonly { state: string; review?: { key: string } }[]>;
  /** Start the review (the runtime's `startReview`); throws with a reason when it cannot. */
  start(request: ReviewRequest): Promise<unknown>;
  /**
   * The words to note on a request a workflow's input starts work for (workflows/inputs/pull-requests.ts
   * `factoryTakes`): the workflow wins, and this starter says so once on the request instead of starting a review.
   */
  factoryTakes?(request: ReviewRequest): Promise<string | null>;
  /** The server's background registry (workspace.background); absent in a test of this alone. */
  registry?: Background | null;
}

export interface ReviewStarter {
  /** Start what is due now. Runs one at a time; a call while one runs waits for it and does nothing more. */
  run(): Promise<void>;
}

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function reviewStarter(deps: ReviewStarterDeps, store: ReviewRequestStore): ReviewStarter {
  const pass = async (): Promise<void> => {
    const settings = await deps.settings();
    const due = reviewsToStart(settings, store.view().requests, await deps.sessions(), store.noted());
    // One after another: each start changes how many are at work for the next pass, not this one,
    // and `reviewsToStart` already left room only for these.
    for (const request of due) {
      const taken = (await deps.factoryTakes?.(request)) ?? null;
      if (taken) {
        // Noted once: a noted request is not tried again until the setting changes (`reviewsToStart`'s `tried`).
        store.note(request.key, taken);
        continue;
      }
      try {
        await deps.start(request);
        // The review session is where its news shows from now on.
        store.markSeen([request.key], true);
      } catch (error) {
        store.note(request.key, reasonOf(error));
      }
    }
  };

  // One pass at a time; a call while one runs waits for it and does nothing more.
  const runner = new Runner({
    name: 'review-starter',
    failure: 'could not start reviews',
    pass,
    covers: () => true,
    onError: (error) => console.error('[kestrel] could not start reviews', error),
    registry: deps.registry ?? null,
  });
  return { run: () => runner.run() };
}
