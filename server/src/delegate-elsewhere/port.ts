// How delegation reaches the account's other computers (worker-nodes.md section 11, "As built"): Kestrel Connect's
// caller, handed to the runtime once Connect exists (start-server.ts, and two-desks.ts in the tests). Without it no
// other computer can be named, and the tools say so.
import type { RemoteAnswer } from '../connect/link/remote-sessions.ts';
import type { ClaimAnswer, ClaimRefused } from '../shared/job-step.ts';
import type { ByHand } from '@kestrel/agent-contract/core';
import type { FollowupRunner } from '../shared/account-followups.ts';
import type { ConnectOp } from '@kestrel/agent-contract/connect';
import type { Machine } from '@kestrel/agent-contract/computers';
import type { MachineStatus } from '@kestrel/agent-contract/connect';

export interface ElsewherePort {
  /** Claims a followup's first run for this computer, once in the account (followups/claim.ts); `yours` again for the computer that has it, and the service's reason when it refused the claim. */
  claimRun?(followup: string): Promise<ClaimAnswer | ClaimRefused>;
  /** The computer of the account that has the claim on a followup's run, as the service says it; null for none, undefined while it cannot be asked. */
  runClaimedBy?(followup: string): Promise<string | null | undefined>;
  /** Reads the account's sessions and followups, and sends this computer's followups, now: the devices on the account, or null when it did not all go through. */
  syncRuns?(): Promise<readonly string[] | null>;
  /** Whether the followups last sent hold exactly this run; true while there is no other computer to tell. */
  runSent?(followup: string, runner: FollowupRunner | null): boolean;
  /** Whether the followups last sent hold exactly this start of an item by hand; true while there is no other computer to tell. */
  holdSent?(followup: string, item: string, hold: ByHand): boolean;
  /** This computer as the account names it; null while it is not in an account. */
  here(): Machine | null;
  /** The account's other computers this one can ask (desktops and worker nodes). */
  computers(): Machine[];
  /** One operation of the closed list asked of `machine` over the sealed channel. */
  ask(machine: string, op: ConnectOp, args: Record<string, unknown>, opts?: { timeoutMs?: number; fresh?: boolean }): Promise<RemoteAnswer>;
  /** Projects kept off Kestrel Connect here: their work never goes to another computer. */
  keptOff(): readonly string[];
  /**
   * Each other computer's last status beat by id, `{ load, at, live }`, or null when it has sent none this computer can
   * open: from what Connect holds in memory, never a fetch (machine-status.ts). For choosing where work goes.
   */
  loads(): Map<string, MachineStatus | null>;
  /** This computer's own last status, as it was measured and sent; null before the first one. */
  loadHere(): MachineStatus | null;
}

/** The port over a running Kestrel Connect. */
export function connectPort(connect: Pick<ElsewherePort, 'claimRun' | 'runClaimedBy' | 'syncRuns' | 'runSent' | 'holdSent'> & { device(): { id: string } | null; view(): { computerName: string }; otherComputers(): Machine[]; remote: { ask: ElsewherePort['ask'] }; keptOff(): readonly string[]; loads(): Map<string, MachineStatus | null>; loadHere(): MachineStatus | null }): ElsewherePort {
  return {
    here: () => {
      const device = connect.device();
      return device ? { id: device.id, name: connect.view().computerName } : null;
    },
    computers: () => connect.otherComputers(),
    ask: (machine, op, args, opts) => connect.remote.ask(machine, op, args, opts),
    keptOff: () => connect.keptOff(),
    loads: () => connect.loads(),
    loadHere: () => connect.loadHere(),
    ...(connect.claimRun ? { claimRun: (followup) => connect.claimRun!(followup) } : {}),
    ...(connect.runClaimedBy ? { runClaimedBy: (followup) => connect.runClaimedBy!(followup) } : {}),
    ...(connect.syncRuns ? { syncRuns: () => connect.syncRuns!() } : {}),
    ...(connect.runSent ? { runSent: (followup, runner) => connect.runSent!(followup, runner) } : {}),
    ...(connect.holdSent ? { holdSent: (followup, item, hold) => connect.holdSent!(followup, item, hold) } : {}),
  };
}
