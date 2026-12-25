import type { Job } from '@kestrel/factories';
import { catchUpWindow, type JobOccurrence } from '@kestrel/agent-contract/workflows';

export const JOB_STAGGER_MS = 30_000;
export type ClaimAnswer = 'yours' | 'held' | 'done' | 'unreachable';
/** The service answered the claim with a refusal that says nothing of who has it (a request it does not take, say): its reason. */
export interface ClaimRefused {
  refused: string;
  /** A scheduled job and an arrival read it as held, not as unreachable: the account has no room for another claim now. */
  held?: true;
}
export type JobStep = 'run' | 'claim' | 'wait' | 'skip' | 'missed';

export function jobStep(job: Job, occurrence: JobOccurrence, computer: string, now: number, account: boolean, answer?: ClaimAnswer, turn?: number): JobStep {
  // `turn`: when load-based routing orders the computers, this one's place among them (load-routing/service.ts).
  const listed = account ? job.on.indexOf(computer) : 0;
  const place = listed < 0 ? listed : turn ?? listed;
  if (job.paused || place < 0 || answer === 'done' || job.runs.some((run) =>
    run.occurrence === occurrence.id && ((run.end && (!account || run.claim?.by === computer || !run.claim && run.end.outcome === 'missed')) || run.claim?.by === computer))) return 'skip';
  if (answer === 'held' || job.runs.some((run) => run.claim && !run.end && (!account || run.claim.by === computer || run.occurrence !== occurrence.id))) return 'wait';
  if (now < occurrence.at + place * JOB_STAGGER_MS) return 'wait';
  if (account && job.on.length > 1 && answer === 'unreachable') return 'wait';
  if (now > occurrence.at + catchUpWindow(job.schedule, occurrence.at)) return 'missed';
  if (!account || answer === 'yours' || answer === 'unreachable') return 'run';
  return 'claim';
}
