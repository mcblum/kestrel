// How a job's recent runs are read (design/job-pages): checks that found nothing to do are hidden until asked for, and
// what happened after the last scheduled result is said on its own line. Missed, timed-out and failed checks are never
// hidden with them. Pure.
import { isExecutedRun, type JobRunStatus } from './account-jobs.ts';

export { isExecutedRun };

interface Row { occurrence: string; at: number; outcome: JobRunStatus; test: boolean }

/** A check whose own command said there was nothing to do. A run whose detail is unknown (`checked`) is never one. */
export const isQuietCheck = (row: Row): boolean => !row.test && row.outcome === 'skipped';

/**
 * Which recent runs a job's page lists (design/job-pages): every run but the checks whose own command found nothing to
 * do, which show only while the user asked for them. When nothing else ran, the latest of them stays in sight so the
 * list says what the job last did. Newest first, as given.
 */
export function jobRunsShown<T extends Row>(rows: readonly T[], showSkipped: boolean): { shown: T[]; skipped: number } {
  const skipped = rows.filter(isQuietCheck).length;
  if (showSkipped) return { shown: [...rows], skipped };
  const shown = rows.filter((row) => !isQuietCheck(row));
  return { shown: shown.length || !rows.length ? shown : [rows[0]!], skipped };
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
