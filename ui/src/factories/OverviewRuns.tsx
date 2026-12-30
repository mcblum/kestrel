// The runs of an overview in one table (Matt, 2026-12-26: "should the sessions be all in one table instead of in three
// separate? Perhaps with a header bar to adjust the filter?"): failed, running now and recently completed under status
// tabs, with the runs listing's selection bar. Factories' Overview draws it for every factory, a factory's Overview for
// its own runs.
import { memo, useCallback, useMemo, useState, type ReactNode } from 'react';
import { failedAt, RUNS_SEEN_MAX } from '@kestrel/factories';
import type { Run } from '@kestrel/agent-contract/workflows';
import { Listing } from '../components/Listing.tsx';
import { ListingMore } from '../components/ListingMore.tsx';
import { LISTING_PAGE, useListingPages } from '../components/listingPages.ts';
import { ListingCheckbox, rangeClick, useListingSelection } from '../components/ListingSelection.tsx';
import { PageHeaderTab } from '../pages/PageHeader.tsx';
import { act, call, useApp } from '../store.ts';
import { toasts } from '../toasts.ts';
import { useMinuteNow } from '../useNow.ts';
import { Section, To } from './Floor.tsx';
import { ago, failedOnTheWay, finishedWords, runStage, runStatus } from './floorModel.ts';
import { ProjectById } from './Marks.tsx';
import { inOverviewView, isOverviewView, OVERVIEW_VIEWS, overviewRuns, type OverviewRun, type OverviewView } from './overviewRuns.ts';
import { RunsBar } from './Queue.tsx';
import { selectionKey, useRemembered } from './remembered.ts';
import { ToneMark } from './RunMarks.tsx';
import type { MarkTone } from './runTrace.ts';
import { projectLabel, useRunProject, useRunTitle } from './runTitles.ts';
import './run-trace.css';

/**
 * Marks these failed runs in batches: acknowledged (`cleared` left out), cleared from the list, or shown again. Resolves
 * to how many runs the server marked.
 */
async function postRuns(selected: readonly Run[], cleared?: boolean): Promise<number> {
  let count = 0;
  for (let i = 0; i < selected.length; i += RUNS_SEEN_MAX) {
    const batch = selected.slice(i, i + RUNS_SEEN_MAX);
    const answer = await call<{ count?: number }>('/api/seen', { method: 'POST', body: JSON.stringify({ runs: batch.map((r) => r.id), failedAt: batch.map(failedAt), ...(cleared === undefined ? {} : { cleared }) }) });
    count += answer?.count ?? batch.length;
  }
  return count;
}

const runsWord = (n: number): string => `${n} failed ${n === 1 ? 'run' : 'runs'}`;
const TONE: Record<OverviewRun['kind'], MarkTone> = { Failed: 'failed', Running: 'live', Completed: 'done' };
const EMPTY: Record<OverviewView, string> = {
  All: 'Nothing is running, and nothing failed or finished recently.',
  Failed: 'No failed runs in the last week.',
  Running: 'No runs are active.',
  Completed: 'No runs have completed yet.',
};

interface RowProps {
  row: OverviewRun;
  factoryName: string | null;
  now: number;
  busy: boolean;
  checked: boolean;
  toggle: (key: string, checked: boolean, range: boolean) => void;
  acknowledge: (runs: readonly Run[]) => void;
}

/** The link and Acknowledge are apart, so opening a run never acknowledges it. */
export const OverviewRow = memo(function OverviewRow({ row, factoryName, now, busy, checked, toggle, acknowledge }: RowProps) {
  const { run, kind, isNew, at } = row;
  const title = useRunTitle()(run);
  const resolved = useRunProject(run);
  const project = projectLabel(run, resolved);
  const stage = runStage(run);
  const warned = kind === 'Completed' ? failedOnTheWay(run) : null;
  const about = [factoryName, run.workflow.name, kind === 'Failed' && run.reason].filter(Boolean).join(' · ');
  return <tr className={[checked && 'chosen', isNew && 'new-failure'].filter(Boolean).join(' ')}>
    <td><ListingCheckbox id={run.id} label={title} checked={checked} toggle={toggle} /></td>
    <td><span onClickCapture={(e) => rangeClick(e, run.id, toggle)}><To view={{ kind: 'factories', workflow: run.workflow.id, run: run.id }} title={`${title}\n${about}`}>
      <b>{title}</b><small>{about}</small><small className="run-where">{project} · {stage}</small>
    </To></span></td>
    <td title={project}><ProjectById id={resolved?.id ?? null} name={project} /></td>
    <td title={stage}>{stage}</td>
    <td title={warned ?? undefined}><span className="state"><ToneMark tone={warned ? 'warned' : TONE[kind]} label={warned ?? ''} size={15} />{finishedWords(run) ?? (runStatus(run) === 'Stopping' ? 'Stopping' : kind)}{isNew && ' · New'}</span></td>
    <td><time>{ago(at, now)}</time>
      {isNew && <button type="button" className="secondary-button small" disabled={busy} aria-label={`Acknowledge ${title}`} onClick={() => acknowledge([run])}>Acknowledge</button>}</td>
  </tr>;
});

interface Props {
  /** What the chosen view and the selection are remembered under. */
  page: string;
  runs: readonly Run[];
  /** A run's factory, where the list covers more than one. */
  names: ((run: Run) => string) | null;
  /** The Nest's own page, whose runs are the pull request workflow's. */
  builtIn?: boolean;
  /** The way to every run, at the heading's end. */
  more?: ReactNode;
}

export function OverviewRuns({ page, runs, names, builtIn = false, more }: Props) {
  const seen = useApp((s) => s.seen);
  const now = useMinuteNow();
  const [chosen, setView] = useRemembered(`${page}.overview.view`, 'All', isOverviewView);
  const view = isOverviewView(chosen) ? chosen : 'All';
  const [busy, setBusy] = useState(false);
  const rows = useMemo(() => overviewRuns(runs, now, seen, builtIn), [runs, now, seen, builtIn]);
  const matching = useMemo(() => rows.filter((row) => inOverviewView(row, view)), [rows, view]);
  const { limit, showMore } = useListingPages(view);
  const shown = useMemo(() => matching.slice(0, limit), [matching, limit]);
  const keys = useMemo(() => shown.map(({ run }) => run.id), [shown]);
  const selection = useListingSelection(keys, selectionKey(`${page}.overview`));
  const picked = shown.filter(({ run }) => selection.picked.has(run.id));
  const pending = rows.filter((row) => row.isNew).map(({ run }) => run);
  const acknowledge = useCallback(async (selected: readonly Run[]) => {
    setBusy(true);
    await act(() => postRuns(selected));
    setBusy(false);
  }, []);
  // Hides the picked failures from the overviews and the Factories count, on every computer of the account, until a run
  // fails again; Undo shows them again the same way.
  const clear = async (selected: readonly Run[]) => {
    setBusy(true);
    const count = await act(() => postRuns(selected, true));
    setBusy(false);
    // What the server cleared: a run that failed again since the list was drawn is left listed.
    if (!count) return;
    selection.selectShown(selected.map((run) => run.id), false);
    toasts.show(`Cleared ${runsWord(count)} from the overview.`, async () => { await act(() => postRuns(selected, false)); });
  };
  const failed = picked.filter((row) => row.kind === 'Failed').map(({ run }) => run);
  const unacknowledged = picked.filter((row) => row.isNew).map(({ run }) => run);
  return <Section title="Runs" action={(more || pending.length > 0) && <>
    {pending.length > 0 && <button type="button" className="secondary-button small" disabled={busy}
      onClick={() => void acknowledge(pending)}>Acknowledge all ({pending.length})</button>}
    {more}
  </>}>
    <div className="runs-table overview-runs">
      <div className="inbox-controls"><div className="local-tabs" role="group" aria-label="Filter runs by status">
        {OVERVIEW_VIEWS.map((item) => <PageHeaderTab key={item} label={item} selected={view === item} aria-pressed={view === item} onClick={() => setView(item)}>
          <span className="chip-count">{rows.filter((row) => inOverviewView(row, item)).length}</span>
        </PageHeaderTab>)}
      </div></div>
      {shown.length > 0 && <RunsBar picked={picked.map(({ run }) => run)} selection={selection} failures={{
        clear: failed.length > 0 && !busy ? () => void clear(failed) : null,
        acknowledge: unacknowledged.length > 0 && !busy ? () => void acknowledge(unacknowledged) : null,
      }} />}
      {shown.length > 0 ? <div className="table-wrap"><Listing>
        <thead><tr>
          <th><span className="visually-hidden">Selected</span></th>
          <th>Run</th><th>Project</th><th>Stage</th><th>Status</th><th>Updated</th>
        </tr></thead>
        <tbody>{shown.map((row) => <OverviewRow key={row.run.id} row={row} factoryName={names ? names(row.run) : null} now={now} busy={busy}
          checked={selection.picked.has(row.run.id)} toggle={selection.toggle} acknowledge={acknowledge} />)}</tbody>
      </Listing></div> : <p className="note">{EMPTY[view]}</p>}
      <ListingMore shown={shown.length} total={matching.length} next={Math.min(LISTING_PAGE, matching.length - shown.length)} of="runs" onMore={() => showMore()} />
    </div>
  </Section>;
}
