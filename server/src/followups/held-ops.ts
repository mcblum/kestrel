// Run list through the funnel (@kestrel/held): a followup is the account's, but its run belongs to the computer whose
// session orchestrates it. One with a run is asked of that computer; one without starts on the computer asked, once the
// account has it down as that computer's (claim.ts), so a phone or another desktop never starts a second orchestrator.
import { Refused } from '@kestrel/agent-contract/core';
import type { FindHolder, HeldFunnel } from '@kestrel/held';
import { claimRun, publishRun, type RunClaimDeps } from './claim.ts';
import { checkFollowupShown, followupStays, type FollowupsOverConnectDeps } from './over-connect.ts';
import type { ElsewherePort } from '../delegate-elsewhere/port.ts';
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

export function registerFollowupOps(held: HeldFunnel, deps: FollowupOpsDeps): void {
  held.holdersOf('followup', async (id) => {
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
  });
  held.handle('followups.run', async ({ id, machine, phone }, from) => {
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
      ...(remote ? { mayStart: deps.mayStart } : {}),
      // A followup that stays on this computer is on no other, so nothing of it is claimed.
      claim: async (row) => ((await followupStays(over, row)) ? null : claimRun(claims, id)),
      publish: async (row) => { if (!(await followupStays(over, row))) await publishRun(claims, id); },
    });
  });
}
