// The Factories badge counts failed runs until acknowledged. Each mark uses the lead and run id for
// identity and the failure time as its revision, so a retry can raise a fresh failure.
import { runClearedKey, workflowSeenKey } from '@kestrel/agent-contract/sidebar';
import { isBuiltInWorkflow } from '@kestrel/agent-contract/reviews';
import { endedAtOf, endingOf } from './factory-results.ts';
import type { Run } from '@kestrel/agent-contract/workflows';
import type { Seen } from '@kestrel/agent-contract/core';

type FailedRun = Pick<Run, 'id' | 'lead' | 'state' | 'at' | 'history' | 'updatedAt' | 'workflow'> & Partial<Pick<Run, 'endedAs' | 'endedAt' | 'endedWell'>>;

/** The run's reference in the seen record, owned by its lead session; null without a lead. */
export const runSeenRef = (run: Pick<Run, 'id' | 'lead'>): string | null => (run.lead ? JSON.stringify([run.lead, `run:${run.id}`]) : null);

/**
 * The run's reference for clearing it from Factory overview's Failed list (`runClearedKey`): its seen reference, else, for
 * a run with no lead (one stopped before its workspace was made), one owned by the run itself. Either way the key is a run
 * mark (`isRunMark`), shared only while the run is (`runMarkKeys`).
 */
export const runClearRef = (run: Pick<Run, 'id' | 'lead'>): string => runSeenRef(run) ?? JSON.stringify([`run:${run.id}`, `run:${run.id}`]);

/** Exact keys for the runs a device can see, including those whose leads have gone. */
export function runMarkKeys(runs: readonly Pick<Run, 'id' | 'lead'>[]): Set<string> {
  const keys = new Set<string>();
  for (const run of runs) {
    const ref = runSeenRef(run);
    if (ref) keys.add(workflowSeenKey(ref));
    keys.add(runClearedKey(runClearRef(run)));
  }
  return keys;
}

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
 * Whether this failure was cleared from Factory overview's Failed list (`runClearedKey`): cleared at or past when it
 * failed. A run that failed again since is not.
 */
export function failureCleared(run: FailedRun, seen: Seen | null): boolean {
  const at = failedAt(run);
  return at !== null && (seen?.[runClearedKey(runClearRef(run))] ?? 0) >= at;
}

/**
 * The account's own workflows' runs that failed and were not looked at since. The pull request workflow is left out: its
 * card says how it went. A cleared failure is not counted either: what the Failed list no longer shows is no news.
 */
export function unseenFailures<R extends FailedRun>(runs: readonly R[], seen: Seen | null): R[] {
  return runs.filter((run) => {
    if (isBuiltInWorkflow(run.workflow.id)) return false;
    const ref = runSeenRef(run);
    const at = failedAt(run);
    return ref !== null && at !== null && (seen?.[workflowSeenKey(ref)] ?? 0) < at && !failureCleared(run, seen);
  });
}

/** At most this many runs are marked looked at in one request. */
export const RUNS_SEEN_MAX = 200;

/**
 * The marks that acknowledge these runs' failures: only runs that failed and have a lead; unknown ids are skipped. With
 * `runClearRef` as `refOf`, the marks that clear them from the Failed list, lead or not.
 */
export function failureMarks(runs: readonly FailedRun[], ids: readonly string[], revisions?: readonly number[], refOf: (run: FailedRun) => string | null = runSeenRef): { ref: string; revision: number }[] {
  const wanted = new Map(ids.map((id, i) => [id, revisions?.[i]]));
  return runs.flatMap((run) => {
    if (!wanted.has(run.id)) return [];
    const ref = refOf(run);
    const revision = failedAt(run);
    // A retry may have failed again between rendering the button and receiving the request.
    if (revisions && wanted.get(run.id) !== revision) return [];
    return ref !== null && revision !== null ? [{ ref, revision }] : [];
  });
}

/** How far back Factory overview lists failed runs. */
export const RECENT_FAILURES_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The failed runs Factory overview lists (Matt, 2026-12-18: "when I click on factories the failed workflows should be
 * listed on the overview page"): the account's own workflows' runs that failed within `RECENT_FAILURES_MS`, and any in
 * `kept` (those still awaiting acknowledgement) however old; newest first. A failure cleared from the list (Matt,
 * 2026-12-20; `failureCleared`) is left out until the run fails again. `builtIn` lists the pull request workflow's too,
 * for The Nest's own page.
 */
export function recentFailures<R extends FailedRun>(runs: readonly R[], now: number, kept: ReadonlySet<string> = new Set(), seen: Seen | null = null, builtIn = false): R[] {
  return runs
    .flatMap((run) => {
      if ((!builtIn && isBuiltInWorkflow(run.workflow.id)) || failureCleared(run, seen)) return [];
      const at = failedAt(run);
      return at !== null && (kept.has(run.id) || now - at <= RECENT_FAILURES_MS) ? [{ run, at }] : [];
    })
    .sort((a, b) => b.at - a.at || a.run.id.localeCompare(b.run.id))
    .map((x) => x.run);
}

/** Number of runs Factory overview's Recently completed lists. */
export const RECENTLY_COMPLETED_MAX = 5;

/**
 * The runs Factory overview's Recently completed lists (Matt, 2026-12-20): the account's own workflows' runs that ended
 * done, the latest `RECENTLY_COMPLETED_MAX`, newest first. Failed runs have their own list; the pull request workflow's
 * card says how it went, so only The Nest's own page (`builtIn`) lists it.
 */
export function recentlyCompleted<R extends FailedRun>(runs: readonly R[], max = RECENTLY_COMPLETED_MAX, builtIn = false): R[] {
  return runs
    .filter((run) => (builtIn || !isBuiltInWorkflow(run.workflow.id)) && endingOf(run) === 'done')
    .map((run) => ({ run, at: endedAtOf(run) }))
    .sort((a, b) => b.at - a.at || a.run.id.localeCompare(b.run.id))
    .slice(0, max)
    .map((x) => x.run);
}
