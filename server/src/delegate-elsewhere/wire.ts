// Delegation across computers handed its port once Kestrel Connect exists, and the moments held reports are sent again
// (worker-nodes.md section 11, "As built"): at start, whenever Kestrel Connect's link comes up, and whenever heads from
// a computer that reports are held for are read (it is awake). Never on a timer. start-server.ts and the tests' two
// desks (connect/link/two-desks.ts) call this one function, so both run the same wiring.
import type { SessionRuntime } from '../runtime.ts';
import type { Workspace } from '../workspace.ts';
import type { ConnectLink } from '@kestrel/agent-contract/connect';
import { watchDelegates } from './turn-watch.ts';
import { connectPort } from './port.ts';
import { Runner } from '../background/runner.ts';

type Connect = Omit<Parameters<typeof connectPort>[0], 'view'> & { view(): { link: ConnectLink; computerName: string }; onChange(listener: (view: { link: ConnectLink }) => void): () => void };

/** Wires it; the function returned unwires it. */
export function wireElsewhere(runtime: Pick<SessionRuntime, 'useElsewhere' | 'delegation' | 'elsewhereReports' | 'runLeads' | 'notice' | 'snapshot' | 'held'>, workspace: Pick<Workspace, 'account' | 'sessionTimeoutMinutes' | 'background' | 'elsewhere' | 'updateElsewhere'>, connect: Connect): () => void {
  const port = connectPort(connect);
  runtime.useElsewhere(port);
  // A run's events for its lead on another computer (workflows/run-lead.ts) are sent again at the same moments.
  const flush = () => {
    void runtime.elsewhereReports.flush().catch((error: unknown) => console.error('[kestrel] could not send held reports', error));
    void runtime.runLeads.flush().catch((error: unknown) => console.error('[kestrel] could not send events to runs\' leads', error));
  };
  let connected = connect.view().link.state === 'connected';
  const watch = watchDelegates(workspace, runtime.held, async (id, text, level) => {
    await runtime.snapshot(id);
    runtime.notice(id, text, level);
  }, () => connected);
  const offLink = connect.onChange((view) => {
    const now = view.link.state === 'connected';
    if (now !== connected) watch.reset();
    if (now && !connected) flush();
    connected = now;
  });
  // Heads read from a computer mean it is awake: what is held for it is sent. One look at a time, the computers of
  // the heads read meanwhile looked at after it.
  const wake = new Runner<ReadonlySet<string>>({
    name: 'elsewhere-wake',
    failure: 'could not read held reports',
    pass: async (machines) => {
      for (const machine of machines) if (await runtime.elsewhereReports.heldFor(machine) || await runtime.runLeads.heldFor(machine)) return flush();
    },
    merge: (a, b) => new Set([...a, ...b]),
    onError: (error) => console.error('[kestrel] could not read held reports', error),
    registry: workspace.background,
  });
  // The heads also say who was taken out of a workstream there, which ends the waits its sessions declared here.
  const waits = new Runner({
    name: 'elsewhere-waits',
    failure: 'could not end waits taken out elsewhere',
    pass: () => runtime.delegation.endWaitsTakenOut(),
    onError: (error) => console.error('[kestrel] could not end waits taken out elsewhere', error),
    registry: workspace.background,
  });
  const offHeads = workspace.account.onHeads((heads) => {
    void wake.run(new Set(heads.map((h) => h.runsOn)));
    void waits.run();
  });
  flush();
  // Read before a restart, and not acted on yet.
  void waits.run();
  return () => {
    watch.close();
    offLink();
    offHeads();
    void wake.close();
    void waits.close();
  };
}
