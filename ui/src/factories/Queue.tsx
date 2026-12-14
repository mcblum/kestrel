// The rows of what waits on the user (design/factories-studio 13, 15, 35), and the runs table with its one batch action
// (35): the shared listing selection (checkbox, Shift-range, select all) drawn as the drawing's table.
import { memo, useMemo } from 'react';
import { ChevronRight, CircleHelp, Hand, ListChecks, MapPin, PencilRuler } from 'lucide-react';
import type { Run } from '@kestrel/server/workflow-run';
import { ListingCheckbox, rangeClick, useListingSelection } from '../components/ListingSelection.tsx';
import { SelectAll } from '../components/SelectAll.tsx';
import { useApp } from '../store.ts';
import { To, Section } from './Floor.tsx';
import { ProjectById, StateWords } from './Marks.tsx';
import { ago, isRunFilter, RUN_FILTERS, runShown, runStage, runStatus, type Status, type WaitingItem } from './floorModel.ts';
import { useRunTitle } from './runTitles.ts';
import { controlRun, isHere, useMachineHere } from './workflowPageData.ts';
import { isBuiltInWorkflow } from '@kestrel/server/pr-workflow-definition';
import { pauseRun } from './factoryData.ts';
import { selectionKey, useRemembered } from './remembered.ts';

const ICONS: Partial<Record<Status, typeof MapPin>> = { 'Needs a project': MapPin, 'Design review': PencilRuler, 'QA failure': ListChecks, 'Gate': Hand, 'Agent question': CircleHelp, 'Waiting on you': CircleHelp };

/** Where a waiting row opens: an arrival's page in its factory, or the run's page. */
export const itemView = (item: Pick<WaitingItem, 'kind' | 'id' | 'factory'> & { workflowId?: string }) =>
  item.kind === 'arrival' ? { kind: 'factories' as const, factory: item.factory, section: 'arrival' as const, item: item.id } : { kind: 'factories' as const, workflow: item.workflowId ?? '', run: item.id };

const useProjectName = (id: string | null): string => useApp((s) => (id ? s.workspace?.projects.find((p) => p.id === id)?.name : undefined) ?? 'No project');
const useWorkflowOfRun = (id: string): string => useApp((s) => s.workflows?.runs.find((r) => r.id === id)?.workflow.id ?? '');

/** One waiting row: its state's symbol, what it is, where, the state, how long ago. */
export const QueueItem = memo(function QueueItem({ item, factoryName, now }: { item: WaitingItem; factoryName: string | null; now: number }) {
  const Icon = ICONS[item.status] ?? CircleHelp;
  const project = useProjectName(item.project);
  const workflowId = useWorkflowOfRun(item.id);
  return <To className="queue-item" view={itemView({ ...item, workflowId })}>
    <span className="small-symbol"><Icon aria-hidden /></span>
    <div><b>{item.title}</b><small>{factoryName ? `${factoryName} · ` : ''}{item.kind === 'run' ? `${project} / ${item.workflow}` : `Foreman · ${item.source}`}</small></div>
    <span className="queue-state"><StateWords status={item.status} /></span>
    <time>{ago(item.at, now)}</time>
    <ChevronRight aria-hidden />
  </To>;
});

export function Queue({ items, names, now }: { items: readonly WaitingItem[]; names: ((factory: string) => string) | null; now: number }) {
  return <div className="queue">{items.map((x) => <QueueItem key={x.key} item={x} factoryName={names ? names(x.factory) : null} now={now} />)}</div>;
}

const RunRow = memo(function RunRow({ run, factoryName, checked, toggle }: { run: Run; factoryName: string | null; checked: boolean; toggle: (key: string, checked: boolean, range: boolean) => void }) {
  const title = useRunTitle()(run);
  const project = useProjectName(run.project);
  const machine = useMachineHere();
  const controls = isHere(run, machine) && !isBuiltInWorkflow(run.workflow.id) && runStatus(run) === 'Stopped';
  return <tr className={checked ? 'chosen' : ''}>
    <td><ListingCheckbox id={run.id} label={title} checked={checked} toggle={toggle} /></td>
    <td><span onClickCapture={(e) => rangeClick(e, run.id, toggle)}><To view={{ kind: 'factories', workflow: run.workflow.id, run: run.id }}><b>{title}</b><small>{factoryName ? `${factoryName} / ` : ''}{run.workflow.name}</small></To></span></td>
    <td><ProjectById id={run.project} name={project} /></td>
    <td>{runStage(run)}</td>
    <td><StateWords status={runStatus(run)} /></td>
    <td>{controls && <>
      <button type="button" className="secondary-button small" onClick={() => void controlRun(run.id, 'retry')}>Retry stage</button>
      {run.inFactory && <To className="secondary-button small" view={{ kind: 'factories', factory: run.inFactory.id, section: 'move', item: run.id }}>Move run</To>}
      {run.state !== 'stopped' && <button type="button" className="secondary-button small" onClick={() => void controlRun(run.id, 'stop')}>Stop</button>}
    </>}</td>
  </tr>;
});

/** Pausing is offered only when every run chosen is running and is not a pull request run (its card controls it). */
export const canPause = (runs: readonly Run[]): boolean => runs.length > 0 && runs.every((r) => runStatus(r) === 'Running' && r.workflow.id !== 'pull-request');

/** The Runs list of a factory (`page` its id) or of every factory (`all`), filtered by status, with Pause runs. */
export function RunsTable({ page, runs, names }: { page: string; runs: readonly Run[]; names: ((run: Run) => string) | null }) {
  const [chosen, setFilter] = useRemembered(`${page}.runs.filter`, 'All', isRunFilter);
  const filter = isRunFilter(chosen) ? chosen : 'All';
  const shown = useMemo(() => runs.filter((r) => runShown(r, filter)), [runs, filter]);
  const keys = useMemo(() => shown.map((r) => r.id), [shown]);
  const selection = useListingSelection(keys, selectionKey(`${page}.runs`));
  const picked = shown.filter((r) => selection.picked.has(r.id));
  const here = useMachineHere();
  const retryPicked = picked.length > 0 && picked.every((r) => runStatus(r) === 'Stopped' && isHere(r, here) && !isBuiltInWorkflow(r.workflow.id));
  const clear = () => selection.selectShown(keys, false);
  return <Section title="Runs" count={shown.length} action={<select aria-label="Filter runs" value={filter} onChange={(e) => setFilter(e.target.value)}>{RUN_FILTERS.map((x) => <option key={x}>{x}</option>)}</select>}>
    <div className="table-wrap">
      {picked.length > 0 && <div className="bulk">
        <b>{picked.length} selected</b>
        {retryPicked
          ? <button type="button" className="secondary-button small" onClick={() => { void Promise.all(picked.map((r) => controlRun(r.id, 'retry'))).then(clear); }}>Retry stages</button>
          : <button type="button" className="secondary-button small" disabled={!canPause(picked)} onClick={() => { void Promise.all(picked.map((r) => pauseRun(r.id))).then(clear); }}>Pause runs</button>}
        <button type="button" className="secondary-button small" onClick={clear}>Clear selection</button>
      </div>}
      {shown.length > 0 && <table>
        <thead><tr>
          <td><SelectAll label="Select all shown" selection={{ keys, state: !picked.length ? 'none' : picked.length === shown.length ? 'all' : 'some' }} onChange={selection.selectShown} /></td>
          <th>Run</th><th>Project</th><th>At stage</th><th>Status</th><th>Actions</th>
        </tr></thead>
        <tbody>{shown.map((r) => <RunRow key={r.id} run={r} factoryName={names ? names(r) : null} checked={selection.picked.has(r.id)} toggle={selection.toggle} />)}</tbody>
      </table>}
    </div>
    {!shown.length && <p className="note">No runs in this view.</p>}
  </Section>;
}
