// Delegation across computers handed its port once Kestrel Connect exists, and the moments held reports are sent again
// (worker-nodes.md section 11, "As built"): at start, whenever Kestrel Connect's link comes up, and whenever heads from
// a computer that reports are held for are read (it is awake). Never on a timer. start-server.ts and the tests' two
// desks (connect/link/two-desks.ts) call this one function, so both run the same wiring.
import type { SessionRuntime } from '../runtime.ts';
import type { Workspace } from '../workspace.ts';
import type { ConnectLink } from '../shared/connect.ts';
import { connectPort } from './port.ts';

type Connect = Parameters<typeof connectPort>[0] & { onChange(listener: (view: { link: ConnectLink }) => void): () => void };

/** Wires it; the function returned unwires it. */
export function wireElsewhere(runtime: Pick<SessionRuntime, 'useElsewhere' | 'elsewhereReports'>, workspace: Pick<Workspace, 'account'>, connect: Connect): () => void {
  runtime.useElsewhere(connectPort(connect));
  const flush = () => void runtime.elsewhereReports.flush().catch((error: unknown) => console.error('[kestrel] could not send held reports', error));
  let connected = false;
  const offLink = connect.onChange((view) => {
    const now = view.link.state === 'connected';
    if (now && !connected) flush();
    connected = now;
  });
  const offHeads = workspace.account.onHeads((heads) => {
    const machines = new Set(heads.map((h) => h.runsOn));
    void (async () => {
      for (const machine of machines) if (await runtime.elsewhereReports.heldFor(machine)) return flush();
    })().catch((error: unknown) => console.error('[kestrel] could not read held reports', error));
  });
  flush();
  return () => {
    offLink();
    offHeads();
  };
}
