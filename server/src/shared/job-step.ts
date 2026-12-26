import type { Job } from '@kestrel/factories';
import { catchUpWindow, type JobOccurrence } from '@kestrel/agent-contract/workflows';

export const JOB_STAGGER_MS = 30_000;
/**
 * `no-room`: the account is at the service's limit and nobody has this run; it is asked for again, and never started
 * without the lock. `again`: the service answered without saying whether anybody has it (the account key changed and the
 * new one is not here yet, or it is not open there yet); asked for again too, and nothing known of the run changes.
 */
export type ClaimAnswer = 'yours' | 'held' | 'done' | 'unreachable' | 'no-room' | 'again';
/** Whether the service took an announcement; `no-room`: the account is at its limit. */
export type Announced = boolean | 'no-room';
/** The service answered the claim with a refusal that says nothing of who has it (a request it does not take, say): its reason. */
export interface ClaimRefused {
  refused: string;
  /** The account has no room for another claim now: a scheduled job and an arrival read it as `no-room`, not as unreachable. */
  noRoom?: true;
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
  if (answer === 'no-room' || answer === 'again') return 'wait';
  if (!account || answer === 'yours' || answer === 'unreachable') return 'run';
  return 'claim';
}
