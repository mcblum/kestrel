// One computer of the account starts a followup's run. Two things decide which:
//
// - The account's book, for good: the run's session and the computer that runs it (`runnerOf`, shared/account-followups.ts),
//   on the service before the session starts (`publishRun`).
// - An atomic claim on Kestrel Connect, for the moment before the book says so: the one a scheduled job's run takes
//   (connect/link/job-expectations.ts). The service forgets a claim 30 days after it ended, so winning one proves only
//   that nobody else is starting the list now; the winner then reads the book and the sessions fresh.
import { Refused } from '@kestrel/agent-contract/core';
import type { FindHolder } from '@kestrel/held';
import type { FollowupRunner } from '../shared/account-followups.ts';
import type { ElsewherePort } from '../delegate-elsewhere/port.ts';

export const RUN_CLAIMED_ELSEWHERE = 'Another computer of the account is starting this list. Try again in a moment.';
export const RUN_CLAIM_UNREACHABLE = 'Kestrel Connect could not be reached, so another computer may be running this list already. Try again when this computer is connected.';

/** Kestrel Connect was reached and did not take the claim, for a reason other than another computer having it. */
export const runClaimRefused = (reason: string): string => `Kestrel Connect refused this computer's claim on this list, so nothing was started. Its reason: ${reason}`;

export const RUN_NOT_RECORDED = 'Kestrel Connect did not record that this computer runs this list, so another computer could start it too. Nothing was started. Try again.';

export interface RunClaimDeps {
  elsewhere: ElsewherePort | null;
  /** Who runs the followup's list, and the session its checklist names, as this computer's book says now. */
  run(): Promise<{ runner: FollowupRunner | null; session: string | null }>;
  /** Where a session runs (sessions/held-ops.ts `sessionHolder`). */
  sessionHolder: FindHolder;
}

/** Syncs with the account, then throws when another computer on it runs the list. */
async function checkNobodyElse({ elsewhere, run, sessionHolder }: RunClaimDeps, me: string | null): Promise<void> {
  if (!elsewhere?.syncRuns) return;
  const devices = await elsewhere.syncRuns();
  if (!devices) throw new Refused(RUN_CLAIM_UNREACHABLE);
  const { session, runner } = await run();
  if (runner && runner.machine !== me && devices.includes(runner.machine)) throw new Refused(RUN_CLAIMED_ELSEWHERE);
  for (const id of new Set([session, runner?.session])) {
    const holder = id ? await sessionHolder(id) : null;
    if (holder && !holder.here) throw new Refused(RUN_CLAIMED_ELSEWHERE);
  }
}

/**
 * Takes the start of a followup's run for this computer, or throws why it may not; answers this computer's id, to be
 * written down as the runner (null with no account, where there is nobody to race). One the book already gives to this
 * computer is not claimed again: only a computer writes itself down, and `publishRun` still checks it.
 */
export async function claimRun(deps: RunClaimDeps, id: string): Promise<string | null> {
  const me = deps.elsewhere?.here()?.id ?? null;
  if (!deps.elsewhere?.claimRun) return me;
  if (me !== null && (await deps.run()).runner?.machine === me) return me;
  const answer = await deps.elsewhere.claimRun(id);
  if (typeof answer !== 'string') throw new Refused(runClaimRefused(answer.refused));
  if (answer !== 'yours') throw new Refused(answer === 'unreachable' ? RUN_CLAIM_UNREACHABLE : RUN_CLAIMED_ELSEWHERE);
  await checkNobodyElse(deps, me);
  return me;
}

/**
 * Sends the run, written down here, to the account before its session starts; throws when another computer has it since,
 * or when the record the account took does not hold exactly this run (the book here is no proof of what was sent).
 */
export async function publishRun(deps: RunClaimDeps, id: string): Promise<void> {
  await checkNobodyElse(deps, deps.elsewhere?.here()?.id ?? null);
  if (!deps.elsewhere?.runSent) return;
  const { runner } = await deps.run();
  if (!deps.elsewhere.runSent(id, runner)) throw new Refused(RUN_NOT_RECORDED);
}
