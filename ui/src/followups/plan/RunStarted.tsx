// The links from a run's step or item to what it started (@kestrel/factories followup-run-started.ts), each with the
// icon of its kind: a session, a workstream, a workflow run, or a request at a factory.
import { useMemo, type ReactNode } from 'react';
import { ArrowUpRight, Factory, MessagesSquare, Waypoints, Workflow, type LucideIcon } from 'lucide-react';
import { mainStarted, type StartedFrom, type StartedWork } from '@kestrel/factories';
import { actionClick, openSession, openView } from '../../route.ts';
import { useApp } from '../../store.ts';

const NONE: readonly never[] = [];
const KINDS: Record<StartedWork['kind'], { Icon: LucideIcon; words: string }> = {
  session: { Icon: MessagesSquare, words: 'session' }, workstream: { Icon: Waypoints, words: 'workstream' },
  workflow: { Icon: Workflow, words: 'workflow run' }, request: { Icon: Factory, words: 'factory request' },
};

/** What the account holds that a run may have started. */
export function useStartedFrom(): StartedFrom {
  const runs = useApp((s) => s.workflows?.runs ?? NONE);
  const workstreams = useApp((s) => s.workspace?.workstreams ?? NONE);
  return useMemo(() => ({ runs, workstreams }), [runs, workstreams]);
}

export function openStarted(started: StartedWork, newTab: boolean): void {
  switch (started.kind) {
    case 'session': return openSession(started.id, newTab);
    case 'workstream': return openView({ kind: 'workstream', id: started.id }, newTab);
    case 'workflow': return openView({ kind: 'factories', workflow: started.workflow, run: started.run }, newTab);
    case 'request': return openView({ kind: 'factories', factory: started.factory, ...(started.arrival ? { section: 'arrival' as const, item: started.arrival } : {}) }, newTab);
  }
}

export const openStartedLabel = (started: StartedWork): string => `Open its ${KINDS[started.kind].words}`;
const keyOf = (s: StartedWork): string => `${s.kind}/${s.kind === 'workflow' ? s.run : s.kind === 'request' ? s.arrival : s.id}`;

/** Its name; null for a session that is gone, which there is nothing to open of. */
function useStartedName(started: StartedWork): string | null {
  const id = started.kind === 'session' ? started.id : null;
  const session = useApp((s) => (id === null ? null : s.sessionsById.get(id)?.title ?? s.workspace?.archived.sessions.find((x) => x.id === id)?.title ?? null));
  return started.kind === 'session' ? session : started.kind === 'request' ? 'Factory request' : started.name;
}

/** At the end of an item's row: the icon alone, its name in the tooltip. */
/** `where`: the computer, for the tooltip. `gone`: what stands there when what was started is no longer known. */
export function StartedIcon({ started, item, where, gone = null }: { started: StartedWork; item: string; where?: string | null; gone?: ReactNode }) {
  const name = useStartedName(started);
  if (name === null) return gone;
  const { Icon, words } = KINDS[started.kind];
  return <button type="button" className="icon-button inbox-row-menu" title={[started.kind === 'request' ? 'Open the factory request' : `Open the ${words} “${name}”`, where].filter(Boolean).join(' · ')} aria-label={`${openStartedLabel(started)}, ${item}`} data-started={started.kind}
    {...actionClick((newTab) => openStarted(started, newTab))}><Icon aria-hidden /></button>;
}

function StartedLink({ started }: { started: StartedWork }) {
  const name = useStartedName(started);
  if (name === null) return null;
  const { Icon, words } = KINDS[started.kind];
  return <button type="button" className="link-button run-link" title={`Open the ${words} “${name}”`} aria-label={`${name}, ${words}`} data-started={started.kind} {...actionClick((newTab) => openStarted(started, newTab))}>
    <Icon aria-hidden /><span>{name}</span><ArrowUpRight aria-hidden /></button>;
}

export function StartedLinks({ started }: { started: readonly StartedWork[] }) {
  return <>{started.map((s) => <StartedLink key={keyOf(s)} started={s} />)}</>;
}

/** The way from an opened item to its work: the one to open first as a button that says so, with its name, then the rest. */
export function StartedPlace({ started }: { started: readonly StartedWork[] }) {
  const main = mainStarted(started);
  const rest = started.filter((s) => s !== main);
  return <>{main && <StartedMain started={main} />}{rest.length > 0 && <div className="plan-detail-actions"><StartedLinks started={rest} /></div>}</>;
}

function StartedMain({ started }: { started: StartedWork }) {
  const name = useStartedName(started);
  if (name === null) return null;
  const { words } = KINDS[started.kind];
  return <div className="run-place">
    <button type="button" className="secondary-button small" aria-label={started.kind === 'request' ? undefined : `Open ${words}: ${name}`} data-started={started.kind} {...actionClick((newTab) => openStarted(started, newTab))}>Open {words}<ArrowUpRight aria-hidden /></button>
    {started.kind !== 'request' && <span>{name}</span>}
  </div>;
}
