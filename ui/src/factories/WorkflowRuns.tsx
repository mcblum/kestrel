// A workflow's own Runs tab (design/run-trace, "Workflow runs"): the factory Runs table scoped to one workflow, with a
// search by title, project or request number, the status filter, the one selection bar (copy titles, and the control
// every chosen run takes here), and each run's outcome, latest stage and last change. Search, filter and selection are
// remembered per workflow; coming back from a run brings back the row it was opened from and where the page was.
import { memo, useLayoutEffect, useMemo } from 'react';
import type { Run } from '@kestrel/agent-contract/workflows';
import { ReportMark } from '../components/RunReport.tsx';
import { PageSection } from '../components/PageSection.tsx';
import { runResult, WorkflowLastRun } from './runReview.tsx';
import { runSummaryOf } from './runSummary.ts';
import { Listing } from '../components/Listing.tsx';
import { InboxSearch } from '../components/InboxList.tsx';
import { ListingCheckbox, rangeClick, useListingSelection } from '../components/ListingSelection.tsx';
import { useApp } from '../store.ts';
import { To } from './Floor.tsx';
import { failedOnTheWay, finishedWords, isRunFilter, runProject, runShown, runStage, runStatus, runsOf } from './floorModel.ts';
import { RunFilterPick, RunsBar } from './Queue.tsx';
import { projectLabel, useRunTitle } from './runTitles.ts';
import { runMatches, runReference, whenOf } from './runWords.ts';
import { readChoice, rememberChoice, selectionKey, useRemembered } from './remembered.ts';
import { useRuns } from './workflowsData.ts';

/** The scrolling page the Factories pages are drawn in. */
const pageScroller = (): HTMLElement | null => document.querySelector('.floor .page');

export const WorkflowRunRow = memo(function WorkflowRunRow({ run, title, project, checked, toggle, onOpen }: {
  run: Run; title: string; project: string; checked: boolean;
  toggle: (key: string, checked: boolean, range: boolean) => void; onOpen: (id: string) => void;
}) {
  const status = runStatus(run);
  const result = runResult(run);
  const stage = runStage(run);
  const ref = runReference(run);
  const issue = runSummaryOf(run).headline;
  const started = whenOf(run.startedAt);
  // The result already says which steps failed; it is not said twice in one row.
  const workflow = finishedWords(run) ? status : status === 'Finished' ? [status, failedOnTheWay(run)].filter(Boolean).join(' · ') : status === 'Failed' ? status : `${status} · ${stage}`;
  return <tr className={checked ? 'chosen' : ''} data-run={run.id}>
    <td><ListingCheckbox id={run.id} label={title} checked={checked} toggle={toggle} /></td>
    <td><span onClickCapture={(e) => { rangeClick(e, run.id, toggle); if (!e.defaultPrevented) onOpen(run.id); }}>
      <To view={{ kind: 'factories', workflow: run.workflow.id, run: run.id }} title={title}>
        <b>{title}</b><small>{issue || [project, ref].filter(Boolean).join(' ') || `v${run.workflow.version}`}</small>
      </To></span>
      <small className="run-compact-stage">{started} · {workflow}</small>
    </td>
    <td><time dateTime={new Date(run.startedAt).toISOString()}>{started}</time></td>
    <td><span className="run-result"><ReportMark tone={result.tone} label={result.words} size={15} />{result.words}</span></td>
    <td className="run-wide-stage" title={status === 'Finished' ? workflow : stage}>{workflow}</td>
  </tr>;
});

export function WorkflowRuns({ workflowId }: { workflowId: string }) {
  const page = `workflow.${workflowId}`;
  const all = useRuns();
  const titleOf = useRunTitle();
  const projects = useApp((s) => s.workspace?.projects);
  const [chosen, setFilter] = useRemembered(`${page}.runs.filter`, 'All', isRunFilter);
  const [query, setQuery] = useRemembered(`${page}.runs.search`, '');
  const filter = isRunFilter(chosen) ? chosen : 'All';
  const runs = useMemo(() => runsOf(all.filter((r) => r.workflow.id === workflowId), []), [all, workflowId]);
  const projectOf = useMemo(() => (run: Run) => projectLabel(run, runProject(projects, run)), [projects]);
  const shown = useMemo(() => runs.filter((r) => runShown(r, filter) && runMatches(query, [titleOf(r), projectOf(r), runReference(r)])), [runs, filter, query, titleOf, projectOf]);
  const keys = useMemo(() => shown.map((r) => r.id), [shown]);
  const selection = useListingSelection(keys, selectionKey(`${page}.runs`));
  const picked = shown.filter((r) => selection.picked.has(r.id));
  // Coming back from a run: the page where it was, and the row it was opened from in focus.
  useLayoutEffect(() => {
    const opened = readBack(page);
    if (!opened) return;
    const scroller = pageScroller();
    if (scroller) scroller.scrollTop = opened.top;
    document.querySelector<HTMLAnchorElement>(`.workflow-runs tr[data-run="${CSS.escape(opened.run)}"] td:nth-child(2) a`)?.focus({ preventScroll: true });
    // Only the next return comes back here; a fresh visit starts at the top.
    rememberChoice(`${page}.runs.back`, '');
  }, [page]);
  const onOpen = (run: string) => rememberChoice(`${page}.runs.back`, JSON.stringify({ run, top: pageScroller()?.scrollTop ?? 0 }));
  return <><WorkflowLastRun runs={runs} />
  <PageSection title="Run history" className="runs-table workflow-runs">
    <div className="inbox-toolbar runs-toolbar" role="group" aria-label="Filter runs">
      <InboxSearch label="Search runs" value={query} onChange={setQuery} />
      <RunFilterPick value={filter} set={setFilter} />
      <span className="runs-count">{shown.length} {shown.length === 1 ? 'run' : 'runs'}</span>
    </div>
    {shown.length > 0 && <RunsBar picked={picked} selection={selection} />}
    <div className="table-wrap">
      {shown.length > 0 && <Listing>
        <thead><tr>
          <th><span className="visually-hidden">Selected</span></th>
          <th>Run</th><th>Started</th><th>Result</th><th className="run-wide-stage">Workflow</th>
        </tr></thead>
        <tbody>{shown.map((r) => <WorkflowRunRow key={r.id} run={r} title={titleOf(r)} project={projectOf(r)}
          checked={selection.picked.has(r.id)} toggle={selection.toggle} onOpen={onOpen} />)}</tbody>
      </Listing>}
    </div>
    {!shown.length && <p className="note">{runs.length ? 'No runs match these filters.' : 'This workflow has no runs yet.'}</p>}
  </PageSection></>;
}

/** The row a run was opened from and where the page was, kept under the workflow's Runs tab until it comes back. */
function readBack(page: string): { run: string; top: number } | null {
  const raw = readChoice(`${page}.runs.back`);
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { run?: unknown; top?: unknown };
    return typeof v.run === 'string' && typeof v.top === 'number' ? { run: v.run, top: v.top } : null;
  } catch {
    return null;
  }
}
