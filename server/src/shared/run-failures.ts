// The failed runs the user has not looked at yet: the red count on the Factories row (Matt, 2026-12-17: "Can the
// Factories sidebar item also show a number in red if there are failures?"). What failed is how the run came out,
// `endingOf` (shared/factory-results.ts: ended as failed, or stopped by a failure or a block, never a stop by a person); whether it was looked at is the account's seen record (seen.ts), a mark per run owned by the
// run's lead session, so it travels to every computer and phone and goes when that session does. Opening Factories marks
// what it counts. A run with no lead cannot be marked and is not counted. Pure and browser-safe.
import { workflowSeenKey } from '@kestrel/agent-contract/shared/account-seen';
import { isBuiltInWorkflow } from '@kestrel/agent-contract/shared/pr-workflow-definition';
import { endingOf } from './factory-results.ts';
import type { Run } from '@kestrel/agent-contract/shared/workflow-run';
import type { Seen } from '@kestrel/agent-contract/shared/unread';

type FailedRun = Pick<Run, 'id' | 'lead' | 'state' | 'at' | 'history' | 'updatedAt' | 'workflow'> & Partial<Pick<Run, 'endedAs' | 'endedAt'>>;

/** The run's reference in the seen record, owned by its lead session; null without a lead. */
export const runSeenRef = (run: Pick<Run, 'id' | 'lead'>): string | null => (run.lead ? JSON.stringify([run.lead, `run:${run.id}`]) : null);

/**
 * When it failed, as the mark that acknowledges it must reach: when it ended, as recorded (a retried run that stops again
 * without a new line, at the run's time limit, gets a new one), else its last step, else its last change. Null when it did not fail.
 */
export function failedAt(run: FailedRun): number | null {
  if (endingOf(run) !== 'failed') return null;
  const at = Math.floor(run.endedAt ?? run.history.at(-1)?.at ?? run.updatedAt);
  return at >= 1 ? at : 1;
}

/**
 * The account's own workflows' runs that failed and were not looked at since. The pull request workflow is left out: its
 * card says how it went.
 */
export function unseenFailures<R extends FailedRun>(runs: readonly R[], seen: Seen | null): R[] {
  return runs.filter((run) => {
    if (isBuiltInWorkflow(run.workflow.id)) return false;
    const ref = runSeenRef(run);
    const at = failedAt(run);
    return ref !== null && at !== null && (seen?.[workflowSeenKey(ref)] ?? 0) < at;
  });
}

/** At most this many runs are marked looked at in one request. */
export const RUNS_SEEN_MAX = 200;

/** The marks that acknowledge these runs' failures: only runs that failed and have a lead; unknown ids are skipped. */
export function failureMarks(runs: readonly FailedRun[], ids: readonly string[]): { ref: string; revision: number }[] {
  const wanted = new Set(ids);
  return runs.flatMap((run) => {
    if (!wanted.has(run.id)) return [];
    const ref = runSeenRef(run);
    const revision = failedAt(run);
    return ref !== null && revision !== null ? [{ ref, revision }] : [];
  });
}

/** How far back Factory overview lists failed runs. */
export const RECENT_FAILURES_MS = 7 * 24 * 60 * 60 * 1000;
/** At most this many failed runs are listed on Factory overview; the rest are under All runs, filtered to Failed. */
export const RECENT_FAILURES_MAX = 10;

/**
 * The failed runs Factory overview lists (Matt, 2026-12-18: "when I click on factories the failed workflows should be
 * listed on the overview page"): the account's own workflows' runs that failed within `RECENT_FAILURES_MS`, and any in
 * `kept` (those the red count showed when Factories was opened, which opening marks looked at) however old; newest first.
 */
export function recentFailures<R extends FailedRun>(runs: readonly R[], now: number, kept: ReadonlySet<string> = new Set()): R[] {
  return runs
    .flatMap((run) => {
      if (isBuiltInWorkflow(run.workflow.id)) return [];
      const at = failedAt(run);
      return at !== null && (kept.has(run.id) || now - at <= RECENT_FAILURES_MS) ? [{ run, at }] : [];
    })
    .sort((a, b) => b.at - a.at || a.run.id.localeCompare(b.run.id))
    .map((x) => x.run);
}
