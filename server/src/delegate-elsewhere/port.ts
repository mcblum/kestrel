// How delegation reaches the account's other computers (worker-nodes.md section 11, "As built"): Kestrel Connect's
// caller, handed to the runtime once Connect exists (start-server.ts, and two-desks.ts in the tests). Without it no
// other computer can be named, and the tools say so.
import type { RemoteAnswer } from '../connect/link/remote-sessions.ts';
import type { ConnectOp } from '@kestrel/agent-contract/shared/connect-ops';
import type { Machine } from '@kestrel/agent-contract/shared/machines';

export interface ElsewherePort {
  /** This computer as the account names it; null while it is not in an account. */
  here(): Machine | null;
  /** The account's other computers this one can ask (desktops and worker nodes). */
  computers(): Machine[];
  /** One operation of the closed list asked of `machine` over the sealed channel. */
  ask(machine: string, op: ConnectOp, args: Record<string, unknown>, opts?: { timeoutMs?: number; fresh?: boolean }): Promise<RemoteAnswer>;
  /** Projects kept off Kestrel Connect here: their work never goes to another computer. */
  keptOff(): readonly string[];
}

/** The port over a running Kestrel Connect. */
export function connectPort(connect: { device(): { id: string } | null; view(): { computerName: string }; otherComputers(): Machine[]; remote: { ask: ElsewherePort['ask'] }; keptOff(): readonly string[] }): ElsewherePort {
  return {
    here: () => {
      const device = connect.device();
      return device ? { id: device.id, name: connect.view().computerName } : null;
    },
    computers: () => connect.otherComputers(),
    ask: (machine, op, args, opts) => connect.remote.ask(machine, op, args, opts),
    keptOff: () => connect.keptOff(),
  };
}
