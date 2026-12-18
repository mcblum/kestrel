// Which scheduled job occurrence a workflow run belongs to, and back (design/run-review, "Bind by occurrence and workflow
// identity"). A job's session calls workflow_start, so the run's lead is the occurrence's session; a reused session can
// start runs for several occurrences, so a run belongs to the occurrence whose claim was the latest before it started,
// and only while that occurrence had not ended. Never the newest report, never the session alone. Pure.
import type { JobRun } from '@kestrel/server/account-jobs';
import type { JobRunRow, JobsView } from '@kestrel/server/jobs';
import type { Run } from '@kestrel/server/workflow-run';

type Job = JobsView[number];
type RunLike = Pick<Run, 'id' | 'lead' | 'startedAt' | 'workflow'> & { input: Pick<Run['input'], 'session'> };

export const leadOf = (run: Pick<Run, 'lead'> & { input: Pick<Run['input'], 'session'> }): string | null => run.lead ?? run.input.session ?? null;

/** The occurrence record that started this run: its session, claimed before the run started and not ended before it. */
export function occurrenceOfRun(job: Pick<Job, 'runs'>, run: RunLike): JobRun | null {
  const lead = leadOf(run);
  if (!lead) return null;
  let found: JobRun | null = null;
  for (const record of job.runs) {
    const claim = record.claim;
    if (!claim || claim.session !== lead || claim.at > run.startedAt) continue;
    if (record.end && record.end.at < run.startedAt) continue;
    if (!found || claim.at > found.claim!.at) found = record;
  }
  return found;
}

/** The job and its row for the occurrence a run belongs to, across every job of the account. */
export function jobRunOfRun(jobs: JobsView | null, run: RunLike): { job: Job; row: JobRunRow } | null {
  for (const job of jobs ?? []) {
    const record = occurrenceOfRun(job, run);
    const row = record && job.runRows.find((r) => r.occurrence === record.occurrence);
    if (row) return { job, row };
  }
  return null;
}

/** The first workflow run an occurrence started: the run whose own occurrence (by the rule above) is this one. */
export function runOfOccurrence<R extends RunLike>(job: Pick<Job, 'runs'>, occurrence: string, runs: readonly R[]): R | null {
  const record = job.runs.find((r) => r.occurrence === occurrence);
  const session = record?.claim?.session;
  if (!session) return null;
  const mine = runs.filter((run) => leadOf(run) === session && occurrenceOfRun(job, run)?.occurrence === occurrence);
  return mine.sort((a, b) => a.startedAt - b.startedAt)[0] ?? null;
}

/** The workflow a job's occurrences start, read from the runs they started (newest first); null when none did. */
export function workflowOfJob<R extends RunLike>(job: Pick<Job, 'runs'>, runs: readonly R[]): R['workflow'] | null {
  const ordered = [...job.runs].filter((r) => r.claim).sort((a, b) => b.claim!.at - a.claim!.at);
  for (const record of ordered) {
    const run = runOfOccurrence(job, record.occurrence, runs);
    if (run) return run.workflow;
  }
  return null;
}

/** The job whose occurrences start runs of this workflow, from the newest of its runs that one started. */
export function jobOfWorkflow(jobs: JobsView | null, runs: readonly RunLike[]): Job | null {
  for (const run of [...runs].sort((a, b) => b.startedAt - a.startedAt)) {
    const found = jobRunOfRun(jobs, run);
    if (found) return found.job;
  }
  return null;
}

/** The report a job occurrence saved, when the row is that record's own outcome on the computer that ran it. */
export function jobRunEnd(job: Pick<Job, 'runs'>, row: Pick<JobRunRow, 'occurrence' | 'outcome' | 'computer'>) {
  const record = job.runs.find((r) => r.occurrence === row.occurrence);
  return record?.end?.outcome === row.outcome && (!record.claim || record.claim.by === row.computer) ? record.end : undefined;
}
