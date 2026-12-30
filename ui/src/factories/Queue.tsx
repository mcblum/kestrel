import { Listing } from '../components/Listing.tsx';
// The waiting rows and Runs table share their decision destinations and the app's listing selection.
import { memo, useMemo, useState } from 'react';
import { ChevronRight, CircleHelp, Hand, ListChecks, MapPin, PencilRuler } from 'lucide-react';
import { failedEndStage, isStopping, type Run } from '@kestrel/agent-contract/workflows';
import { isBuiltInWorkflow } from '@kestrel/agent-contract/reviews';
import { ListingCheckbox, ListingControls, rangeClick, useListingSelection } from '../components/ListingSelection.tsx';
import { ListingActionButton } from '../components/ListingActionButton.tsx';
import { act, useApp } from '../store.ts';
import { useFailedRunDays } from './FailedRunKeep.tsx';
import { To } from './Floor.tsx';
import { ProjectById, StateWords } from './Marks.tsx';
import { ago, canStopRun, decisionLabel, finishedWords, isRunFilter, listingControl, RUN_FILTERS, runShown, runStage, runStatus, type Status, type WaitingItem } from './floorModel.ts';
import { projectLabel, useRunProject, useRunTitle } from './runTitles.ts';
import { controlRun } from './workflowPageData.ts';
import { openView } from '../route.ts';
import { RunDecision } from './RunDecision.tsx';
import { selectionKey, useRemembered } from './remembered.ts';

const ICONS: Partial<Record<Status, typeof MapPin>> = { 'Needs a decision': MapPin, 'Design review': PencilRuler, 'QA failure': ListChecks, 'Gate': Hand, 'Agent question': CircleHelp, 'Waiting on you': CircleHelp };

/** Where a waiting row opens: an arrival's page in its factory, or the run's page. */
export const itemView = (item: Pick<WaitingItem, 'kind' | 'id' | 'factory'> & { workflowId?: string }) =>
  item.kind === 'arrival' ? { kind: 'factories' as const, factory: item.factory, section: 'arrival' as const, item: item.id } : { kind: 'factories' as const, workflow: item.workflowId ?? '', run: item.id };

const useListedRun = (id: string) => useApp((s) => s.workflows?.runs.find((r) => r.id === id));

/** One waiting row: its state's symbol, what it is, where, the state, how long ago. */
export const QueueItem = memo(function QueueItem({ item, factoryName, now }: { item: WaitingItem; factoryName: string | null; now: number }) {
  const Icon = ICONS[item.status] ?? CircleHelp;
  const run = useListedRun(item.id);
  const project = projectLabel(run, useRunProject(run));
  const view = itemView({ ...item, workflowId: run?.workflow.id });
  const content = <>
    <span className="small-symbol"><Icon aria-hidden /></span>
    <div><b title={item.title}>{item.title}</b><small>{factoryName ? `${factoryName} · ` : ''}{item.kind === 'run' ? `${project} · ${item.stage}` : `Foreman · ${item.source}`}</small></div>
  </>;
  if (run && decisionLabel(run)) return <div className="queue-item queue-run-decision">
    <To className="queue-subject" view={view}>{content}</To>
    <span className="queue-state"><i aria-hidden /></span>
    <RunDecision run={run} />
  </div>;
  return <To className="queue-item" view={view}>
    {content}
    <span className="queue-state"><StateWords status={item.status} /></span>
    <time>{ago(item.at, now)}</time>
    <ChevronRight aria-hidden />
  </To>;
});

export function Queue({ items, names, now }: { items: readonly WaitingItem[]; names: ((factory: string) => string) | null; now: number }) {
  return <div className="queue">{items.map((x) => <QueueItem key={x.key} item={x} factoryName={names ? names(x.factory) : null} now={now} />)}</div>;
}

export const RunRow = memo(function RunRow({ run, factoryName, checked, toggle }: { run: Run; factoryName: string | null; checked: boolean; toggle: (key: string, checked: boolean, range: boolean) => void }) {
  const title = useRunTitle()(run);
  const resolved = useRunProject(run);
  const project = projectLabel(run, resolved);
  const view = { kind: 'factories' as const, workflow: run.workflow.id, run: run.id };
  const stage = runStage(run);
  return <tr className={checked ? 'chosen' : ''}>
    <td><ListingCheckbox id={run.id} label={title} checked={checked} toggle={toggle} /></td>
    <td><span onClickCapture={(e) => rangeClick(e, run.id, toggle)}><To view={view} title={title}><b>{title}</b><small>{factoryName ? `${factoryName} / ` : ''}{run.workflow.name}</small></To></span></td>
    <td title={project}><ProjectById id={resolved?.id ?? null} name={project} /></td>
    <td title={stage}>{stage}</td>
    <td title={finishedWords(run) ?? undefined}><StateWords status={runStatus(run)} words={finishedWords(run)} /></td>
    <td><RowAction run={run} /></td>
  </tr>;
});

const CONTROL_LABEL = { pause: 'Pause', resume: 'Resume', retry: 'Retry stage' };

/**
 * A row's one action, on one line (docs/designs/listings.md): its decision, else Retry stage or Resume, else Stop while
 * it is under way; a finished run has none, as its title opens it. The rest is in the selection bar's menu.
 */
function RowAction({ run }: { run: Run }) {
  const control = listingControl(run, useFailedRunDays());
  if (decisionLabel(run)) return <RunDecision run={run} button />;
  if (control && control !== 'pause') return <button className="secondary-button small" type="button" onClick={() => void controlRun(run.id, control)}>{CONTROL_LABEL[control]}</button>;
  if (isStopping(run)) return <button type="button" className="secondary-button small" title="Stop without finishing the steps that are left" onClick={() => void controlRun(run.id, 'stop', { now: true })}>Stop now</button>;
  if (canStopRun(run)) return <button type="button" className="secondary-button small" title="Stop this run for good" onClick={() => void controlRun(run.id, 'stop')}>Stop</button>;
  return null;
}

/** The run the bar's Move to another workflow takes: one chosen run that stopped, in a factory of the account's. */
const movable = (picked: readonly Run[]): Run | null => {
  const [only] = picked;
  return picked.length === 1 && only?.inFactory && (runStatus(only) === 'Stopped' || failedEndStage(only)) && !isBuiltInWorkflow(only.workflow.id) ? only : null;
};

interface RunsBarProps {
  picked: readonly Run[];
  selection: ReturnType<typeof useListingSelection>;
  onAction?: () => void;
  /** An overview's own actions on the chosen failures, Clear first; null while none is chosen that takes it. */
  failures?: { clear: (() => void) | null; acknowledge: (() => void) | null };
}

/** The selection bar over a runs listing: copy the titles, and the one control every chosen run takes, wherever it runs. */
export function RunsBar({ picked, selection, onAction, failures }: RunsBarProps) {
  const titleOf = useRunTitle();
  const [receipt, setReceipt] = useState('');
  const pickedKey = JSON.stringify(picked.map((run) => run.id));
  const keepDays = useFailedRunDays();
  const control = picked[0] && listingControl(picked[0], keepDays);
  const batch = control && picked.every((run) => listingControl(run, keepDays) === control) ? control : undefined;
  const stoppable = picked.length > 0 && picked.every(canStopRun);
  // Runs already stopping are left to finish their steps, unless they are all that is chosen.
  const cut = stoppable && picked.every(isStopping);
  const move = movable(picked);
  const copy = () => void act(async () => {
    await navigator.clipboard.writeText(picked.map(titleOf).join('\n'));
    setReceipt(pickedKey);
    onAction?.();
  });
  return <ListingControls selection={selection}>
    <span className="runs-receipt" aria-live="polite">{receipt === pickedKey && 'Copied run titles'}</span>
    <ListingActionButton label={failures ? 'Clear' : 'Copy run titles'} disabled={failures ? !failures.clear : !picked.length} onClick={failures ? () => failures.clear?.() : copy} menu={{
      label: 'More actions for selected runs',
      disabled: !picked.length,
      items: [
        ...(failures ? [
          { id: 'acknowledge', label: 'Acknowledge', disabled: !failures.acknowledge, ...(failures.acknowledge ? {} : { hint: 'Choose a new failure.' }) },
          { id: 'copy', label: 'Copy run titles' },
        ] : []),
        { id: 'control', label: batch ? (batch === 'retry' ? 'Retry stages' : `${CONTROL_LABEL[batch]} runs`) : 'Retry, pause or resume runs', disabled: !batch, ...(batch ? {} : { hint: 'Choose runs that take the same control.' }) },
        { id: 'stop', label: cut ? 'Stop now' : picked.length === 1 ? 'Stop run' : 'Stop runs', disabled: !stoppable, ...(stoppable ? {} : { hint: 'Choose runs that are still under way.' }) },
        // Its request started again in another workflow or project of the factory (the factory's Move run page).
        { id: 'move', label: 'Move to another workflow', disabled: !move, ...(move ? {} : { hint: 'Choose one stopped run.' }) },
      ],
      onPick: (item) => {
        if (item.id === 'acknowledge') { failures?.acknowledge?.(); return; }
        if (item.id === 'copy') { copy(); return; }
        if (item.id === 'move') { if (move?.inFactory) openView({ kind: 'factories', factory: move.inFactory.id, section: 'move', item: move.id }); return; }
        if (item.id === 'stop') { if (stoppable) void Promise.all(picked.filter((run) => cut || !isStopping(run)).map((run) => controlRun(run.id, 'stop', cut ? { now: true } : {}))).then(() => onAction?.()); return; }
        if (batch) void Promise.all(picked.map((run) => controlRun(run.id, batch)));
      },
    }} />
  </ListingControls>;
}

/** Runs for one factory or all factories, with per-page filters and selection. */
export function RunsTable({ page, runs, names }: { page: string; runs: readonly Run[]; names: ((run: Run) => string) | null }) {
  const [chosen, setFilter] = useRemembered(`${page}.runs.filter`, 'All', isRunFilter);
  const filter = isRunFilter(chosen) ? chosen : 'All';
  const shown = useMemo(() => runs.filter((r) => runShown(r, filter)), [runs, filter]);
  const keys = useMemo(() => shown.map((r) => r.id), [shown]);
  const selection = useListingSelection(keys, selectionKey(`${page}.runs`));
  const picked = shown.filter((r) => selection.picked.has(r.id));
  return <section className="runs-table" aria-label="Runs">
    <div className="inbox-toolbar runs-toolbar" role="group" aria-label="Filter runs">
      <span className="runs-count">{shown.length} {shown.length === 1 ? 'run' : 'runs'}</span>
      <RunFilterPick value={filter} set={setFilter} />
    </div>
    {shown.length > 0 && <RunsBar picked={picked} selection={selection} />}
    <div className="table-wrap">
      {shown.length > 0 && <Listing>
        <thead><tr>
          <th><span className="visually-hidden">Selected</span></th>
          <th>Run</th><th>Project</th><th>Stage</th><th>Status</th><th aria-label="Actions" />
        </tr></thead>
        <tbody>{shown.map((r) => <RunRow key={r.id} run={r} factoryName={names ? names(r) : null} checked={selection.picked.has(r.id)} toggle={selection.toggle} />)}</tbody>
      </Listing>}
    </div>
    {!shown.length && <p className="note">No runs in this view.</p>}
  </section>;
}

/** The Runs listings' status filter. */
export function RunFilterPick({ value, set }: { value: string; set: (value: string) => void }) {
  return <select aria-label="Filter runs" className="form-control inbox-pick set inbox-sort" value={value} onChange={(e) => set(e.target.value)}>{RUN_FILTERS.map((x) => <option key={x} value={x}>{x === 'All' ? 'All statuses' : x === 'Waiting on you' ? 'Needs you' : x}</option>)}</select>;
}
