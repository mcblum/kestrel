// For tests only: a funnel over a fake transport, as a test's fake `ask` answers. It routes the way the real funnel does
// (@kestrel/held): an operation asked of a computer by name goes to that computer; any other to `holder`, the computer
// a test says holds the item.
import type { ConnectOp } from '@kestrel/agent-contract/shared/connect-ops';
import type { RemoteAnswer } from '../connect/link/remote-sessions.ts';
import type { Attempted, HeldFunnel, PerformOptions } from '@kestrel/held';

type FakeAsk = (machine: string, op: ConnectOp, args: Record<string, unknown>, opts?: { timeoutMs?: number }) => Promise<RemoteAnswer>;

export function fakeFunnel(ask: FakeAsk, holder?: string): Pick<HeldFunnel, 'attempt'> {
  return {
    attempt: (async (op: ConnectOp, args: Record<string, unknown>, opts?: PerformOptions): Promise<Attempted> => {
      const machine = opts?.at ?? holder;
      if (!machine) throw new Error(`The fake funnel was not told which computer holds the item of ${op}.`);
      const answer = await (opts?.timeoutMs ? ask(machine, op, args, { timeoutMs: opts.timeoutMs }) : ask(machine, op, args));
      return answer.ok ? { ...answer, machine } : { ...answer, kind: 'session', machine };
    }) as HeldFunnel['attempt'],
  };
}
