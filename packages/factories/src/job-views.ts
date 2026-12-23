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
  test: boolean;
}

export type JobsView = (Job & { projectName: string; scheduleText: string; zone: string; effectiveComputers: string[]; staysHere: boolean; runRows: JobRunRow[]; failure: string | null; nextRun: JobOccurrence | null; localFailures: string[]; verdicts?: Record<string, JobVerdict>; jobEvents?: { key: string; sessionId: string; body: string }[] })[];
