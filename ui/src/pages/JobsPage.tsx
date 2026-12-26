import { Listing } from '../components/Listing.tsx';
import { useMemo, useState } from 'react';
import { CalendarDays, ChevronDown, CircleAlert, Clock, Monitor, Plus, Settings } from 'lucide-react';
import type { JobsView } from '@kestrel/factories';
import { quietOutcome, isScheduledResult } from '@kestrel/factories';
import { askDialog } from '../components/askDialog.ts';
import { ListingActionButton } from '../components/ListingActionButton.tsx';
import { InboxRowMenu, InboxSearch } from '../components/InboxList.tsx';
import { ListingCheckbox, ListingControls, rangeClick, rowClick, useListingSelection } from '../components/ListingSelection.tsx';
import { openFrom } from '../components/controls/anchor.ts';
import { act, useApp } from '../store.ts';
import { useRuns } from '../factories/workflowsData.ts';
import { jobUnderWay } from '../runLinks.ts';
import { ReportMark } from '../components/RunReport.tsx';
import { opener, openView, type View } from '../route.ts';
import { accountStorageKey } from '../account-storage.ts';
import { formatJobTime } from './JobScheduleFields.tsx';
import { JobEditor } from './JobEditor.tsx';
import { JobPreflightResults } from './JobPreflightResults.tsx';
import { changeJobs, clearFailures, newRunId, preflightJob, startJob, type PreflightResults } from './jobActions.ts';
import { JobsRoomNotice } from '../components/RoomNotice.tsx';
import { PageHeader } from './PageHeader.tsx';
import { PageSection } from '../components/PageSection.tsx';
import { JobStartButton, JobTryButton, useJobTrial } from './JobTrial.tsx';
import { JobRecentRuns, JobRunPage, RunStatus } from './JobRecentRuns.tsx';
import '../styles/jobs.css';

type Job = JobsView[number];
const newJob = opener(newTab => openView({ kind: 'jobs', id: 'new' }, newTab));
const showJob = (id: string) => opener(newTab => openView({ kind: 'jobs', id }, newTab));

export function useJobComputerName() {
  const computers = useApp(s => s.jobComputers);
  const here = useApp(s => s.jobComputerHere);
  return (id: string) => computers.find(c => c.id === (id === 'local' ? here : id))?.name ?? id;
}

const SORTS = ['created', 'name'] as const;
type Sort = typeof SORTS[number];
const SORT_LABEL: Record<Sort, string> = { created: 'Newest first', name: 'By name' };
const nextRun = (job: Job) => job.paused ? 'Disabled' : job.nextRun ? formatJobTime(job.nextRun.at, job.zone) : '—';

const failedJob = (job: Job) => job.failedRun === null ? [] : [{ id: job.id, name: job.def.name, occurrence: job.failedRun, computer: job.failedOn }];
/** One run of a job at a time; a workflow run an earlier one started does not hold the next. */
const isRunning = (rows: Job['runRows']) => rows.some(run => run.outcome === 'running');

function JobsList({ jobs }: { jobs: JobsView }) {
  const name = useJobComputerName();
  const workflowRuns = useRuns();
  const underWay = useMemo(() => new Map(jobs.flatMap(job => {
    const row = jobUnderWay(job, workflowRuns);
    return row ? [[job.id, row] as const] : [];
  })), [jobs, workflowRuns]);
  const sortKey = accountStorageKey('kestrel.jobs.sort');
  const [sort, setSort] = useState<Sort>(() => localStorage.getItem(sortKey) === 'name' ? 'name' : 'created');
  const [busy, setBusy] = useState(false);
  const projects = new Set(jobs.map(job => job.def.project)).size;
  const [text, setText] = useState('');
  const wanted = text.trim().toLowerCase();
  const shown = wanted ? jobs.filter(job => `${job.def.name} ${job.projectName}`.toLowerCase().includes(wanted)) : jobs;
  const ordered = sort === 'name' ? [...shown].sort((a, b) => a.def.name.localeCompare(b.def.name)) : shown;
  const selection = useListingSelection(ordered.map(job => job.id));
  const selected = jobs.filter(job => selection.picked.has(job.id));
  // Asked for from here and not in the book yet: starting takes a moment, longer on another computer.
  const [starting, setStarting] = useState<ReadonlyMap<string, string>>(new Map());
  const canRun = (job: Job) => !isRunning(job.runRows) && !starting.has(job.id) && job.effectiveComputers.length > 0;
  async function runNow(job: Job, machine: string) {
    setStarting(current => new Map(current).set(job.id, machine));
    await startJob(job.id, machine, newRunId('now'));
    setStarting(current => new Map([...current].filter(([id]) => id !== job.id)));
  }
  async function batch(action: 'pause' | 'resume' | 'delete') {
    if (action === 'delete' && !(await askDialog(`Delete ${selected.length} scheduled ${selected.length === 1 ? 'job' : 'jobs'}?`, 'Delete'))) return;
    setBusy(true);
    try {
      const ids = selected.filter(job => action === 'delete' || job.paused === (action === 'resume')).map(job => job.id);
      await changeJobs(ids, action);
    } finally {
      setBusy(false);
    }
  }
  return <>
    <PageHeader title="Scheduled jobs" line={jobs.length > 0 ? `${jobs.length} ${jobs.length === 1 ? 'job' : 'jobs'} across ${projects} ${projects === 1 ? 'project' : 'projects'}${underWay.size ? ` · ${underWay.size} running` : ''}` : undefined}
      actions={<button className="primary-button small" {...newJob}><Plus aria-hidden /> New job</button>} />
    <JobsRoomNotice jobs={jobs} />
    {jobs.length === 0 ? <div className="empty job-empty">No scheduled jobs yet.</div> : <>
      <div className="inbox-controls"><div className="inbox-toolbar" role="group" aria-label="Search and sort jobs">
        <InboxSearch label="Search jobs" value={text} onChange={setText} />
        <button type="button" className="secondary-button review-queue-sort" aria-label={`Sort jobs: ${SORT_LABEL[sort]}`} aria-haspopup="menu"
          onClick={event => openFrom(event.currentTarget, SORTS.map(id => ({ id, label: SORT_LABEL[id], checked: sort === id })),
            item => { setSort(item.id as Sort); localStorage.setItem(sortKey, item.id); })}>{SORT_LABEL[sort]} <ChevronDown aria-hidden /></button>
      </div></div>
      <ListingControls selection={selection}>
        <ListingActionButton label="Disable selected" disabled={busy || !selected.some(job => !job.paused)} onClick={() => void batch('pause')} menu={{
          label: 'More actions for selected jobs', disabled: busy || !selected.length,
          items: [{ id: 'now', label: 'Run selected now', disabled: !selected.some(canRun) },
            { id: 'clear', label: 'Clear errors', disabled: !selected.some(job => job.failedRun !== null) }, { id: 'resume', label: 'Enable selected', disabled: !selected.some(job => job.paused) }, { id: 'delete', label: 'Delete' }],
          // Each on the first computer of its list, as an agent's run without a computer is.
          onPick: item => item.id === 'now' ? selected.filter(canRun).forEach(job => void runNow(job, job.effectiveComputers[0]!))
            : item.id === 'clear' ? void clearFailures(selected.flatMap(failedJob)) : void batch(item.id === 'resume' ? 'resume' : 'delete'),
        }} />
      </ListingControls>
      {ordered.length === 0 && <div className="empty"><h2>No job matches this search</h2></div>}
      <section className="page-section"><Listing layout="list">{ordered.map(job => {
        const checked = selection.picked.has(job.id);
        const running = underWay.get(job.id);
        // What is under way is said on its own line, so a factory schedule whose workflow still works is not called done.
        const settled = job.runRows.filter(run => run.outcome !== 'running' && !(run === running && quietOutcome(run.outcome)));
        // The latest run is said whatever started it; a test says it is one, and the last result that counts stays beside it.
        const last = settled[0];
        const asked = running ? undefined : starting.get(job.id);
        const result = settled.find(isScheduledResult);
        const failed = job.failedRun !== null;
        return <li key={job.id} className={`inbox-row review-select-row${checked ? ' checked' : ''}`} onClick={event => rowClick(event, job.id, { checked, toggle: selection.toggle })}>
          <ListingCheckbox id={job.id} label={job.def.name} checked={checked} toggle={selection.toggle} />
          <span className="inbox-indicator">{running || asked ? <ReportMark tone="live" label={running ? 'Running' : 'Starting'} size={13} /> : failed && <span className="job-error" role="img" aria-label="Last result needs attention" title="Last result needs attention">●</span>}</span>
          <div className="inbox-open">
            <button type="button" className="inbox-title review-title-link" onClickCapture={event => rangeClick(event, job.id, selection.toggle)} {...showJob(job.id)}>{job.def.name}</button>
            <span className="inbox-meta"><span>{job.projectName}</span><span>{job.scheduleText}</span><span>{job.effectiveComputers.map(name).join(' → ')}</span></span>
          </div>
          <span className="inbox-status">
            {running && <span className="inbox-status-note job-now">Running{running.test ? ' a test' : ''}{running.computer ? ` on ${name(running.computer)}` : ''} · since {formatJobTime(running.at, job.zone)}</span>}
            {asked && <span className="inbox-status-note job-now">Starting on {name(asked)}…</span>}
            {last && <span className="inbox-status-note">{last.test ? 'Latest test' : 'Latest'} · <RunStatus run={last} /> · {formatJobTime(last.at, job.zone)}</span>}
            {result && result !== last && <span className="inbox-status-note">Last result · <RunStatus run={result} /> · {formatJobTime(result.at, job.zone)}</span>}
            <span className="inbox-status-note" title={`Next run · ${job.zone}`}>Next · {nextRun(job)}</span>
          </span>
          <InboxRowMenu label={`Actions for ${job.def.name}`} onClick={event => openFrom(event.currentTarget,
            [{ id: 'now', label: 'Run now', disabled: !canRun(job), ...(job.effectiveComputers.length > 1 ? { children: job.effectiveComputers.map(id => ({ id: `now:${id}`, label: name(id) })) } : {}) },
              ...(failed ? [{ id: 'clear', label: 'Clear error' }] : []), { id: 'pause', label: job.paused ? 'Enable' : 'Disable' }, { id: 'edit', label: 'Edit job' }, { id: 'delete', label: 'Delete' }], async item => {
              if (item.id === 'now') await runNow(job, job.effectiveComputers[0]!);
              else if (item.id.startsWith('now:')) await runNow(job, item.id.slice('now:'.length));
              else if (item.id === 'clear') await clearFailures(failedJob(job));
              else if (item.id === 'edit') openView({ kind: 'jobs', id: job.id, edit: true });
              else if (item.id === 'pause') await changeJobs([job.id], job.paused ? 'resume' : 'pause');
              else if (await askDialog(`Delete ${job.def.name}?`, 'Delete')) await changeJobs([job.id], 'delete');
            })} />
        </li>;
      })}</Listing></section>
    </>}
  </>;
}

function JobDetail({ job }: { job: Job }) {
  const name = useJobComputerName();
  const computers = useApp(s => s.jobComputers);
  const [preflight, setPreflight] = useState<PreflightResults | null>(null);
  const [pending, setPending] = useState(false);
  const trial = useJobTrial();
  const runs = trial.rows(job.runRows);
  const now = jobUnderWay({ ...job, runRows: runs }, useRuns());
  const running = [...new Set([...(now ? [now] : []), ...runs.filter(run => run.outcome === 'running')].flatMap(run => run.computer ? [name(run.computer)] : []))];
  const check = <button className="secondary-button small" disabled={pending} onClick={async () => {
    setPending(true);
    const result = await act(() => preflightJob(job.id));
    if (result) setPreflight(result);
    setPending(false);
  }}>Run pre-flight</button>;
  return <>
    <PageHeader title={job.def.name} line={`${job.projectName} · All times in ${job.zone}`} actions={<>
        <button className="secondary-button small" disabled={pending} onClick={async () => {
          setPending(true);
          await changeJobs([job.id], job.paused ? 'resume' : 'pause');
          setPending(false);
        }}>{job.paused ? 'Enable' : 'Disable'}</button>
        <JobStartButton label="Run now" title="Runs the job now. It counts as the job’s latest run." computers={job.effectiveComputers} name={name}
          disabled={trial.pending || isRunning(runs)} run={async machine => { await trial.run(machine, async () => job.id, 'now'); }} />
        <JobTryButton computers={job.effectiveComputers} name={name} disabled={trial.pending || isRunning(runs)} run={async machine => { await trial.run(machine, async () => job.id); }} />
        <button className="secondary-button small" {...opener(newTab => openView({ kind: 'jobs', id: job.id, edit: true }, newTab))}><Settings aria-hidden /> Edit job</button>
    </>} />
    <dl className="job-facts">
      <div>
        <dt><Clock aria-hidden /> Next run</dt>
        <dd><strong>{nextRun(job)}</strong></dd>
      </div>
      <div>
        <dt><CalendarDays aria-hidden /> Schedule</dt>
        <dd><strong>{job.scheduleText}</strong>{job.paused && <small>Once enabled</small>}</dd>
      </div>
      <div>
        <dt><Monitor aria-hidden /> Runs on</dt>
        <dd>
          <strong>{job.effectiveComputers.length === 0 ? 'No computers in this account.' : job.effectiveComputers.map(name).join(' → ')}</strong>
          {running.length > 0 && <small>Running now on {running.join(', ')}</small>}
        </dd>
      </div>
    </dl>
    {job.staysHere && computers.length > 1 && <p className="settings-help">This job stays on and runs only on this computer.</p>}
    <JobsRoomNotice jobs={[job]} />
    {/* What went wrong, said once: the rows below carry only the outcome, so the explanation (and a takeover's holders) stays here. */}
    {job.failure && <div className="job-alert"><CircleAlert aria-hidden /><p>{job.failure}</p>
      <button type="button" className="secondary-button small" onClick={() => void clearFailures(failedJob(job))}>Clear error</button></div>}
    <JobRecentRuns job={job} runs={runs} name={name} />
    <PageSection title="Pre-flight">
      <JobPreflightResults results={preflight} computers={job.effectiveComputers} name={name} action={check} />
    </PageSection>
  </>;
}

function JobRun({ job, occurrence, chat }: { job: Job; occurrence: string; chat?: true }) {
  const name = useJobComputerName();
  return <JobRunPage job={job} occurrence={occurrence} chat={chat} name={name} />;
}

export function JobsPage({ view }: { view: Extract<View, { kind: 'jobs' }> }) {
  const jobs = useApp(s => s.jobs);
  const fresh = view.id === 'new';
  const job = jobs?.find(row => row.id === view.id);
  const listed = jobs && !view.id;
  const editing = fresh || (job && view.edit);
  // The list is Code reviews' list: the same page class, so the same row inset, gaps and selection bar.
  return <div className={`page column inbox-page${listed ? ' review-inbox-page' : ''}${editing ? ' narrow' : ''} jobs-page`}>
    {!jobs || (view.id && !fresh && !job) ? <>
      <PageHeader title="Scheduled jobs" />
      <div className="empty job-empty" role="status">{jobs ? 'This job no longer exists.' : 'Loading scheduled jobs…'}</div>
    </> : editing ? <JobEditor key={view.id} job={job} />
      : job && view.run ? <JobRun key={`${job.id}:${view.run}`} job={job} occurrence={view.run} chat={view.chat} />
      : job ? <JobDetail key={job.id} job={job} />
      : <JobsList jobs={jobs} />}
  </div>;
}

