// How a job's recent runs are read (design/run-review): contiguous checks that found nothing to do are one group in
// place, and what happened after the last scheduled result is said on its own line. Missed, timed-out and failed checks
// are never grouped with them. Pure.
import { isExecutedRun, type JobRunStatus } from './account-jobs.ts';

export { isExecutedRun };

interface Row { occurrence: string; at: number; outcome: JobRunStatus; test: boolean }

/** A check whose own command said there was nothing to do. A run whose detail is unknown (`checked`) is never one. */
export const isQuietCheck = (row: Row): boolean => !row.test && row.outcome === 'skipped';

export type JobRunItem<T extends Row> = { kind: 'run'; row: T } | { kind: 'quiet'; rows: T[] };

/** Newest first, as given: each stretch of two or more quiet checks becomes one group where it stands. */
export function jobRunItems<T extends Row>(rows: readonly T[]): JobRunItem<T>[] {
  const items: JobRunItem<T>[] = [];
  let quiet: T[] = [];
  const flush = () => {
    if (quiet.length === 1) items.push({ kind: 'run', row: quiet[0]! });
    else if (quiet.length > 1) items.push({ kind: 'quiet', rows: quiet });
    quiet = [];
  };
  for (const row of rows) {
    if (isQuietCheck(row)) { quiet.push(row); continue; }
    flush();
    items.push({ kind: 'run', row });
  }
  flush();
  return items;
}


/** A schedule decision that started no work: a check nobody took, or one its pre-flight stopped. */
export const isScheduleDecision = (row: Row): boolean => !row.test && (row.outcome === 'missed' || row.outcome === 'preflight');

/**
 * What happened after the last scheduled run that did its work: the quiet checks since, the schedule decisions since and
 * the runs that finished without a report here (each newest first), said apart from it, and a run under way now.
 */
export interface SinceResult<T extends Row> { result: T | null; quiet: T[]; decisions: T[]; unreported: T[]; running: T | null }
export function sinceResult<T extends Row>(rows: readonly T[]): SinceResult<T> {
  const scheduled = rows.filter((row) => !row.test);
  const result = scheduled.find(isExecutedRun) ?? null;
  const later = result ? scheduled.filter((row) => row.at > result.at) : scheduled;
  return { result, quiet: later.filter(isQuietCheck), decisions: later.filter(isScheduleDecision),
    unreported: later.filter((row) => row.outcome === 'checked'), running: later.find((row) => row.outcome === 'running') ?? null };
}
