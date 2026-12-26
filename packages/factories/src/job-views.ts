// What every window holds of the scheduled jobs (the store's `jobs` slice): each job with its schedule in words, its
// recent runs as rows and what the account's service said of each occurrence.
import type { JobOccurrence } from '@kestrel/agent-contract/workflows';
import type { Job, JobRunStatus } from './account-jobs.ts';

export interface JobVerdict {
  id: string;
  holder: string | null;
  previousHolder: string | null;
  state: 'open' | 'held' | 'ok' | 'failed' | 'expired';
  opens: string | null;
  claimBy: string | null;
  generation: number;
  previousState?: 'failed' | 'expired';
  /**
   * On a finished `ok` verdict: whether the run's own check skipped it (true) or it did its work (false), as its holder
   * reported. Unknown when the service answers null or leaves it out (a service or computer from before it): kept
   * absent here and never read as either.
   */
  skipped?: boolean;
}

export interface JobComputer { id: string; name: string }

export interface JobRunRow {
  occurrence: string;
  at: number;
  outcome: JobRunStatus;
  computer: string | null;
  sessionId: string | null;
  /** A test, which never stands for how the job is doing; a Run now is no test. */
  test: boolean;
  /** A failure the user cleared: still in the history, and no longer something the job needs attention for. */
  cleared?: true;
}

/** `failure`: what went wrong in the latest result, until it is cleared; `failedRun` and `failedOn`: the occurrence it is about and the computer that had it. */
export type JobsView = (Job & { projectName: string; scheduleText: string; zone: string; effectiveComputers: string[]; staysHere: boolean; runRows: JobRunRow[]; failure: string | null; failedRun: string | null; failedOn: string | null; nextRun: JobOccurrence | null; localFailures: string[]; verdicts?: Record<string, JobVerdict>; jobEvents?: { key: string; sessionId: string; body: string }[] })[];
