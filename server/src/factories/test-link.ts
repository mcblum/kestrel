// Two runtimes joined as two computers of one account, for tests: each has its own funnel (@kestrel/held), and a
// request one asks of the other reaches that runtime's `held.receive` with the asking computer, as Kestrel Connect's
// dispatcher hands it over. Only the transport is a fake; the funnels, holders and handlers are the production ones.
import type { SessionRuntime } from '../runtime.ts';

export interface LinkedComputer { runtime: SessionRuntime; id: string; name: string }

/** Joins the computers so each can ask the others; `offline` names any that stop answering. */
export function linkComputers(...computers: LinkedComputer[]): { offline: Set<string>; asked: { from: string; to: string; op: string; args: Record<string, unknown> }[] } {
  const offline = new Set<string>();
  const asked: { from: string; to: string; op: string; args: Record<string, unknown> }[] = [];
  for (const me of computers) {
    me.runtime.workflows.machine = () => me.id;
    me.runtime.elsewhere = {
      here: () => ({ id: me.id, name: me.name }),
      computers: () => computers.filter((c) => c.id !== me.id).map((c) => ({ id: c.id, name: c.name })),
      keptOff: () => [],
      loads: () => new Map(),
      loadHere: () => null,
      ask: async (machine, op, args) => {
        asked.push({ from: me.id, to: machine, op, args });
        const peer = computers.find((c) => c.id === machine);
        if (!peer || offline.has(machine)) return { ok: false, reached: false, reason: `${peer?.name ?? machine} is offline.`, notSent: true };
        try {
          return { ok: true, result: await peer.runtime.held.receive(op as never, args as never, me.id) };
        } catch (error) {
          return { ok: false, reached: true, reason: error instanceof Error ? error.message : String(error) };
        }
      },
    };
  }
  return { offline, asked };
}
