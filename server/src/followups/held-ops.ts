// Run list through the funnel (@kestrel/held): a followup is the account's, but its run belongs to the computer whose
// session orchestrates it. One with a run is asked of that computer; one without starts on the computer asked, once the
// account has it down as that computer's (claim.ts), so a phone or another desktop never starts a second orchestrator.
import type { ConnectOpArgs } from '@kestrel/agent-contract/connect';
import { Refused } from '@kestrel/agent-contract/core';
import { asPlanAsk, NOT_A_PLAN_CHANGE, runInstructionsText } from '@kestrel/factories';
import type { FindHolder, HeldFunnel, Holder } from '@kestrel/held';
import { claimRun, publishRun, RUN_CLAIM_UNREACHABLE, RUN_CLAIMED_ELSEWHERE, settleHandHold, type RunClaimDeps } from './claim.ts';
import { checkEditTravels, checkFollowupShown, followupStays, type FollowupsOverConnectDeps } from './over-connect.ts';
import type { ElsewherePort } from '../delegate-elsewhere/port.ts';
import { FOLLOWUP_STAYS_HERE } from './plan-places.ts';
import { runComputers, type RunComputersDeps } from './computers.ts';
import type { FollowupRuns } from './runs.ts';
import type { FollowupsService } from './service.ts';

export interface FollowupOpsDeps extends Omit<RunComputersDeps, 'held'>, Pick<FollowupsOverConnectDeps, 'workspace'> {
  workspace: RunComputersDeps['workspace'] & FollowupsOverConnectDeps['workspace'];
  followups: () => FollowupsService | undefined;
  runs: () => FollowupRuns | undefined;
  /** How this computer is named to another device. */
  here: () => string;
  /** Where a session runs (sessions/held-ops.ts `sessionHolder`). */
  sessionHolder: FindHolder;
  projectKeptOff: () => ((project: string | null) => boolean) | null;
  elsewhere: () => ElsewherePort | null;
  /** Throws while this computer takes no starts from another device (remote-starts/receive.ts). */
  mayStart: () => Promise<unknown>;
}

export const RUNNER_IS_OLDER = 'The computer that runs this list has an older Kestrel, which cannot make this change. Update Kestrel there and try again.';

const COMBINE_MS = 200_000;
/** The computer asked reads the account, claims the run and publishes it before it answers. */
const RUN_ON_MS = 60_000;

export const LIST_NOT_THERE = 'This followup has not reached that computer yet. Try again in a moment.';

/** The user's words for a run, looked at before they leave this computer: ones that hold a key are refused here. */
const saidWords = (instructions: string | undefined): { instructions?: string } => (instructions === undefined ? {} : { instructions: runInstructionsText(instructions) });

/** Has a list reviewed and run wherever its run is, or here when it has none. */
export async function runList(held: Pick<HeldFunnel, 'perform'>, { instructions, ...asked }: ConnectOpArgs['followups.run']): Promise<unknown> {
  return held.perform('followups.run', { ...asked, ...saidWords(instructions) });
}

/**
 * Has a list reviewed and run by the computer the user chose, whose session orchestrates it. The list is sent to the
 * account first, so that computer reads it as it is here, and read back after, so this window has the run at once.
 */
export async function runListOn(deps: { held: Pick<HeldFunnel, 'perform'>; elsewhere: Pick<ElsewherePort, 'syncRuns'> | null; stays: () => Promise<boolean> }, id: string, machine: string, instructions?: string): Promise<unknown> {
  const words = saidWords(instructions);
  if (await deps.stays()) throw new Refused(FOLLOWUP_STAYS_HERE);
  if (deps.elsewhere?.syncRuns && !(await deps.elsewhere.syncRuns())) throw new Refused(RUN_CLAIM_UNREACHABLE);
  const answer = await deps.held.perform('followups.runOn', { id, ...words }, { at: machine, timeoutMs: RUN_ON_MS });
  await deps.elsewhere?.syncRuns?.();
  return answer;
}

/** Asks a change of a plan wherever its list runs. One this computer can read and the other cannot is a newer change than it knows. */
export async function askOfPlan(held: Pick<HeldFunnel, 'perform'>, id: string, change: Record<string, unknown>): Promise<void> {
  // Every branch is looked at, and pushed where its session ran elsewhere, before a combination is answered.
  const waits = asPlanAsk(change).do === 'combine' ? { timeoutMs: COMBINE_MS } : undefined;
  await held.perform('followups.plan', { id, change }, waits).catch((error: unknown) => {
    throw error instanceof Refused && error.message === NOT_A_PLAN_CHANGE ? new Refused(RUNNER_IS_OLDER) : error;
  });
}

export function registerFollowupOps(held: HeldFunnel, deps: FollowupOpsDeps): void {
  const holderOf = async (id: string): Promise<Holder> => {
    const written = (await deps.followups()?.runnerOf(id)) ?? null;
    // A checklist from before the run may be all that is here: who runs it is written down beside it.
    const run = (await deps.followups()?.view())?.rows.find((row) => row.id === id)?.runSessionId ?? written?.session;
    if (!run) return { here: true };
    const holder = await deps.sessionHolder(run);
    if (holder) return holder;
    // Its session is not known here: not arrived yet, or deleted. The computer that runs the list has it, or starts it
    // again: the one the book names, or the one with the claim when that one left the account.
    const elsewhere = deps.elsewhere();
    const runner = written?.machine ?? null;
    if (!elsewhere || (runner !== null && runner === elsewhere.here()?.id)) return { here: true };
    const isOther = (machine: string | null | undefined): machine is string => Boolean(machine) && elsewhere.computers().some((c) => c.id === machine);
    if (isOther(runner)) return { here: false, machine: runner };
    const claimed = await elsewhere.runClaimedBy?.(id);
    return isOther(claimed) ? { here: false, machine: claimed } : { here: true };
  };
  held.holdersOf('followup', holderOf);
  const start = async ({ id, machine, phone, instructions }: ConnectOpArgs['followups.run'], from: string | null) => {
    const [followups, runs] = [deps.followups(), deps.runs()];
    if (!followups || !runs) throw new Refused('Followups are not available here.');
    const remote = phone === true || from !== null;
    const over = { workspace: deps.workspace, followups, keptOff: deps.projectKeptOff() };
    if (remote) await checkFollowupShown(over, id, phone === true);
    // "This computer" is the window's own; another device is told its name.
    const here = remote ? deps.here() : 'This computer';
    const claims: RunClaimDeps = {
      elsewhere: deps.elsewhere(),
      run: async () => ({ session: (await followups.view()).rows.find((row) => row.id === id)?.runSessionId ?? null, runner: await followups.runnerOf(id) }),
      sessionHolder: deps.sessionHolder,
    };
    return runs.start(id, machine, (row) => runComputers({ ...deps, held }, row, here), {
      ...(instructions === undefined ? {} : { instructions: runInstructionsText(instructions) }),
      ...(phone ? { chooses: true } : {}),
      ...(remote ? { mayStart: deps.mayStart } : {}),
      // A followup that stays on this computer is on no other, so nothing of it is claimed.
      claim: async (row) => ((await followupStays(over, row)) ? null : claimRun(claims, id)),
      publish: async (row) => { if (!(await followupStays(over, row))) await publishRun(claims, id); },
    });
  };
  held.handle('followups.run', start);
  // Asked of this computer by name: the user chose it for the orchestrator. The list is read from the account first,
  // which may have it newer, or run by another computer already.
  held.handle('followups.runOn', async ({ id, instructions }, from) => {
    await deps.mayStart();
    const elsewhere = deps.elsewhere();
    if (elsewhere?.syncRuns && !(await elsewhere.syncRuns())) throw new Refused(RUN_CLAIM_UNREACHABLE);
    if (!(await holderOf(id)).here) throw new Refused(RUN_CLAIMED_ELSEWHERE);
    if (!(await deps.followups()?.view())?.rows.some((row) => row.id === id)) throw new Refused(LIST_NOT_THERE);
    return start({ id, ...(instructions === undefined ? {} : { instructions }) }, from);
  });
  // The plan is changed where the list runs, so a change and a start never cross.
  held.handle('followups.plan', async ({ id, change }, from) => {
    const [followups, runs] = [deps.followups(), deps.runs()];
    if (!followups || !runs) throw new Refused('Followups are not available here.');
    if (from !== null) await checkFollowupShown({ workspace: deps.workspace, followups, keptOff: deps.projectKeptOff() }, id, false);
    const asked = asPlanAsk(change);
    // Put back by Undo here, words with a key shape were on the list already. Another device was never shown such a list.
    if (from !== null && asked.do === 'restore' && asked.deleted) checkEditTravels({ items: asked.deleted.rows.flatMap(({ text, context, notes, choice }) => [{ text }, { text: context }, { text: notes }, { text: choice?.label }, { text: choice?.detail }]) });
    await runs.plans.ask(id, change, from !== null ? deps.mayStart : undefined);
    if (from !== null || asked.do !== 'hold') return {};
    const row = (await followups.view()).rows.find((r) => r.id === id);
    const isRunHere = row?.runSessionId !== undefined && (await runs.isHere(id, row.runSessionId));
    if (!row || isRunHere || (await followupStays({ workspace: deps.workspace, followups, keptOff: deps.projectKeptOff() }, row))) return {};
    // No run of this list is known to be here, which may only be news that has not arrived: the account settles it.
    try {
      const settled = await settleHandHold({
        elsewhere: deps.elsewhere(), isRunElsewhere: async () => !(await holderOf(id)).here, holds: () => followups.heldByHand(id, asked.item),
      }, id, asked.item, asked.attempt);
      if (settled === 'elsewhere') await held.perform('followups.plan', { id, change });
    } catch (error) {
      await runs.plans.ask(id, { do: 'release', item: asked.item, attempt: asked.attempt });
      throw error;
    }
    return {};
  });
}
