import type { Job } from './account-jobs.ts';
import { catchUpWindow, type JobOccurrence } from '@kestrel/agent-contract/shared/job-schedule';

export const JOB_STAGGER_MS = 30_000;
export type ClaimAnswer = 'yours' | 'held' | 'done' | 'unreachable';
export type JobStep = 'run' | 'claim' | 'wait' | 'skip' | 'missed';

export function jobStep(job: Job, occurrence: JobOccurrence, computer: string, now: number, account: boolean, answer?: ClaimAnswer): JobStep {
  const place = account ? job.on.indexOf(computer) : 0;
  if (job.paused || place < 0 || answer === 'done' || job.runs.some((run) =>
    run.occurrence === occurrence.id && ((run.end && (!account || run.claim?.by === computer || !run.claim && run.end.outcome === 'missed')) || run.claim?.by === computer))) return 'skip';
  if (answer === 'held' || job.runs.some((run) => run.claim && !run.end && (!account || run.claim.by === computer || run.occurrence !== occurrence.id))) return 'wait';
  if (now < occurrence.at + place * JOB_STAGGER_MS) return 'wait';
  if (account && job.on.length > 1 && answer === 'unreachable') return 'wait';
  if (now > occurrence.at + catchUpWindow(job.schedule, occurrence.at)) return 'missed';
  if (!account || answer === 'yours' || answer === 'unreachable') return 'run';
  return 'claim';
}
