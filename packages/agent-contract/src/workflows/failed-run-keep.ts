// How long a scheduled run that ended as failed keeps its worktree for Retry stage (Factories design, section 15): the
// workflow's own days (`keepFailedRunDays`, of the version the run started with), else the account's. `Infinity` is "until somebody removes it". With 0 the run's
// report is saved and its worktree goes. Pure: the runner carries it out and the UI offers Retry stage by the same rule.
import { failedEndStage, type Run } from './workflow-run.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

type FailedRun = Pick<Run, 'state' | 'history' | 'def' | 'endedAs' | 'endedAt'>;

/** Until when a run that ended as failed at a stage keeps its worktree; null for any other run. */
export function failedRunKeptUntil(run: FailedRun, accountDays: number): number | null {
  if (failedEndStage(run) === null || run.endedAt === undefined) return null;
  const own = run.def.keepFailedRunDays;
  return run.endedAt + (own === 'always' ? Infinity : own ?? accountDays) * DAY_MS;
}

/** A run whose worktree is kept for Retry stage: ended as failed at a stage, within its keep time. */
export const keepsForRetry = (run: FailedRun, now: number, accountDays: number): boolean => now < (failedRunKeptUntil(run, accountDays) ?? 0);

/** Whether Retry stage has no worktree left to go on in: a scheduled run that ended as failed, its keep time over. */
export const retryClosed = (run: FailedRun & Pick<Run, 'input'>, now: number, accountDays: number): boolean =>
  run.input.kind === 'schedule' && failedEndStage(run) !== null && !keepsForRetry(run, now, accountDays);
