// A scheduled job's runs as design/run-review drew them: the last run's report above the recent runs, what the job did
// since then on its own line, quiet checks grouped where they stand, and one occurrence's report on its own page with
// its saved output, its session and the workflow run it started.
import { useLayoutEffect, useMemo, useState } from 'react';
import { ArrowUpRight, ChevronLeft, ChevronRight } from 'lucide-react';
import type { JobRunRow, JobsView } from '@kestrel/server/jobs';
import { JOB_SUMMARY_MAX, quietOutcome } from '@kestrel/server/account-jobs';
import { jobRunItems, sinceResult } from '@kestrel/server/job-run-groups';
import type { Run } from '@kestrel/server/workflow-run';
import { Listing } from '../components/Listing.tsx';
import { PageSection } from '../components/PageSection.tsx';
import { ArchivedChat } from '../components/ArchivedChat.tsx';
import { ReportMark, reportHeading, reportIsCut, reportParts, ReportPanel, SessionAccess, SinceLine, useSessionReach, type ReportTone } from '../components/RunReport.tsx';
import { accountStorageKey } from '../account-storage.ts';
import { opener, openView } from '../route.ts';
import { useApp } from '../store.ts';
import { jobRunEnd, runOfOccurrence } from '../runLinks.ts';
import { useRuns } from '../factories/workflowsData.ts';
import { useRunTitle } from '../factories/runTitles.ts';
import { workflowWords } from '../factories/runReview.tsx';
import { formatJobTime } from './JobScheduleFields.tsx';
import { sinceWords } from './jobSince.ts';
import { PageHeader } from './PageHeader.tsx';

type Job = JobsView[number];
export { jobRunEnd };

const outcomes: Record<JobRunRow['outcome'], string> = {
  checked: 'Finished · report unavailable', running: 'Running', ok: 'Succeeded', failed: 'Failed', 'no-report': 'No report',
  'timed-out': 'Timed out', preflight: 'Pre-flight failed', missed: 'Missed', skipped: 'Skipped',
};
const toneOf = (outcome: JobRunRow['outcome']): ReportTone =>
  outcome === 'ok' ? 'done' : outcome === 'running' ? 'live' : quietOutcome(outcome) ? 'quiet' : 'failed';

export function RunStatus({ run }: { run: JobRunRow }) {
  return <><span aria-hidden className={run.outcome === 'ok' ? 'job-ok' : quietOutcome(run.outcome) ? 'job-running' : 'job-error'}>● </span>{outcomes[run.outcome]}{run.test && <small>Test</small>}</>;
}

function ResultMark({ run }: { run: JobRunRow }) {
  return <span className="report-result"><ReportMark tone={toneOf(run.outcome)} label={outcomes[run.outcome]} size={15} />{outcomes[run.outcome]}{run.test && <small>Test</small>}</span>;
}

const runPage = (job: Job, occurrence: string, chat = false) => ({ kind: 'jobs' as const, id: job.id, run: occurrence, ...(chat ? { chat: true as const } : {}) });

/** What one occurrence is called and said: the workflow run it started names it; else its report's first line does. */
export function useOccurrenceWords(job: Job) {
  const runs = useRuns();
  const titleOf = useRunTitle();
  return useMemo(() => (row: JobRunRow) => {
    const end = jobRunEnd(job, row);
    const text = end?.summary?.trim() ?? '';
    const run: Run | null = row.test ? null : runOfOccurrence(job, row.occurrence, runs);
    const lead = reportParts(text).lead;
    const title = run ? titleOf(run) : lead || outcomes[row.outcome];
    return { end, text, run, title, issue: run || lead !== title ? lead : '' };
  }, [job, runs, titleOf]);
}

function OccurrenceSession({ job, row }: { job: Job; row: JobRunRow }) {
  const here = useApp((s) => s.jobComputerHere);
  const name = useApp((s) => (row.computer ? s.jobComputers.find((c) => c.id === (row.computer === 'local' ? here : row.computer))?.name ?? null : null));
  const isHere = !row.computer || row.computer === 'local' || row.computer === here || here === 'local';
  const none = row.outcome === 'skipped' || row.outcome === 'preflight' || row.outcome === 'missed' ? 'No session was started.' : 'No session is recorded for this run.';
  const reach = useSessionReach(row.sessionId, { name, here: isHere }, none);
  return <SessionAccess reach={reach} readChat={(newTab) => openView(runPage(job, row.occurrence, true), newTab)} />;
}

/** Where the page was and the row a report was opened from, kept until the job's page comes back. */
const backKey = (job: string) => accountStorageKey(`kestrel.jobs.${job}.back`);
const pageScroller = (): HTMLElement | null => document.querySelector('.jobs-page');
const rememberBack = (job: string, occurrence: string) => sessionStorage.setItem(backKey(job), JSON.stringify({ occurrence, top: pageScroller()?.scrollTop ?? 0 }));

function openRun(job: Job, occurrence: string) {
  return opener((newTab) => { if (!newTab) rememberBack(job.id, occurrence); openView(runPage(job, occurrence), newTab); });
}

/** The job's last run: its last scheduled result, whatever ran since, and what the job did after it. */
export function JobLastRun({ job, runs, name }: { job: Job; runs: JobRunRow[]; name: (id: string) => string }) {
  const words = useOccurrenceWords(job);
  const since = sinceResult(runs);
  const result = since.result;
  if (!result && !since.running) return null;
  const w = result ? words(result) : null;
  const latest = since.quiet[0];
  const where = result?.computer ? ` · ${name(result.computer)}` : '';
  const finished = w?.end && w.end.at > result!.at ? ` – ${formatJobTime(w.end.at, job.zone)}` : '';
  return <PageSection title="Last run" headingAction={result && <time className="muted">{formatJobTime(result.at, job.zone)}{finished}{where}</time>}>
    {since.running && <SinceLine>{`A check started ${formatJobTime(since.running.at, job.zone)}${since.running.computer ? ` on ${name(since.running.computer)}` : ''} and is running.${result ? ' The last run is below, with its own date.' : ''}`}</SinceLine>}
    {result && w && <ReportPanel tone={toneOf(result.outcome)} toneLabel={outcomes[result.outcome]} text={w.text} brief={2}
      heading={reportHeading(w.run ? w.title : outcomes[result.outcome], w.text)}
      actions={<>
        <button type="button" className="secondary-button small" {...openRun(job, result.occurrence)}>View report</button>
        <OccurrenceSession job={job} row={result} />
      </>} note={w.run ? workflowWords(w.run) : undefined} />}
    {(latest || since.decisions.length > 0 || w?.run) && <SinceLine link={w?.run && <a role="link" tabIndex={0} {...opener((newTab) => openView({ kind: 'factories', workflow: w.run!.workflow.id }, newTab))}>Workflow runs<ArrowUpRight size={14} aria-hidden /></a>}>
      {sinceWords(since, job.zone)}
    </SinceLine>}
  </PageSection>;
}

function QuietGroup({ job, rows, open, toggle, name }: { job: Job; rows: JobRunRow[]; open: boolean; toggle: () => void; name: (id: string) => string }) {
  const reasons = new Set(rows.map((row) => reportParts(jobRunEnd(job, row)?.summary).lead));
  const reason = reasons.size === 1 ? [...reasons][0] || 'Nothing to do' : 'Nothing to do';
  return <>
    <tr className="run-quiet-row" data-occurrence={rows[0]!.occurrence}><td colSpan={4}>
      <button type="button" className="run-quiet-group" aria-expanded={open} onClick={toggle}>
        <ChevronRight size={15} aria-hidden />{rows.length} quiet checks · {reason}
        <time>{formatJobTime(rows.at(-1)!.at, job.zone)} – {formatJobTime(rows[0]!.at, job.zone)}</time>
      </button>
    </td></tr>
    {open && rows.map((row) => <tr key={row.occurrence} className="run-quiet-check" data-occurrence={row.occurrence}>
      <td><a role="link" tabIndex={0} className="job-run-title" {...openRun(job, row.occurrence)}>{outcomes[row.outcome]}</a><small>{reportParts(jobRunEnd(job, row)?.summary).lead || 'No reason recorded'}</small></td>
      <td>{formatJobTime(row.at, job.zone)}</td>
      <td><ResultMark run={row} /></td>
      <td>{row.computer ? name(row.computer) : '—'}</td>
    </tr>)}
  </>;
}

/** Which quiet groups are open, by the newest occurrence in each, kept per job. */
function useOpenGroups(job: string): [Set<string>, (key: string) => void] {
  const key = accountStorageKey(`kestrel.jobs.${job}.quiet`);
  const [open, setOpen] = useState(() => {
    try { return new Set<string>(JSON.parse(localStorage.getItem(key) ?? '[]')); } catch { return new Set<string>(); }
  });
  const toggle = (group: string) => {
    const next = new Set(open);
    if (!next.delete(group)) next.add(group);
    localStorage.setItem(key, JSON.stringify([...next]));
    setOpen(next);
  };
  return [open, toggle];
}

export function JobRecentRuns({ runs, job, name }: { runs: JobRunRow[]; job: Job; name: (id: string) => string }) {
  const words = useOccurrenceWords(job);
  const items = useMemo(() => jobRunItems(runs), [runs]);
  const [open, toggle] = useOpenGroups(job.id);
  // Coming back from a report: where the page was, and the row it was opened from in focus.
  useLayoutEffect(() => {
    const raw = sessionStorage.getItem(backKey(job.id));
    if (!raw) return;
    sessionStorage.removeItem(backKey(job.id));
    try {
      const back = JSON.parse(raw) as { occurrence: string; top: number };
      const scroller = pageScroller();
      if (scroller) scroller.scrollTop = back.top;
      document.querySelector<HTMLElement>(`.job-recent-runs [data-occurrence="${CSS.escape(back.occurrence)}"] a`)?.focus({ preventScroll: true });
    } catch { /* Nothing to come back to. */ }
  }, [job.id]);
  // One table; each stretch of quiet checks is one row where it happened, opened in place.
  const body = items.map((item) => {
    if (item.kind === 'quiet') {
      const group = item.rows[0]!.occurrence;
      return <QuietGroup key={`q-${group}`} job={job} rows={item.rows} open={open.has(group)} toggle={() => toggle(group)} name={name} />;
    }
    const row = item.row;
    const w = words(row);
    return <tr key={row.occurrence} data-occurrence={row.occurrence}>
      <td><a role="link" tabIndex={0} className="job-run-title" {...openRun(job, row.occurrence)}><b>{w.title}</b></a>{w.issue && <small>{w.issue}</small>}</td>
      <td>{formatJobTime(row.at, job.zone)}</td>
      <td><ResultMark run={row} /></td>
      <td>{row.computer ? name(row.computer) : '—'}</td>
    </tr>;
  });
  return <PageSection title="Recent runs" className="job-recent-runs" headingAction={<span className="muted">{job.zone}</span>}>
    {runs.length === 0 ? <div className="empty job-empty">No runs yet.</div>
      : <Listing><thead><tr><th>Run</th><th>Started · {job.zone}</th><th>Result</th><th>Computer</th></tr></thead><tbody>{body}</tbody></Listing>}
  </PageSection>;
}

/** One occurrence's report on its own page (`#/jobs/<id>/runs/<occurrence>`), and its archived chat (`…/chat`). */
export function JobRunPage({ job, occurrence, chat, name }: { job: Job; occurrence: string; chat?: true; name: (id: string) => string }) {
  const words = useOccurrenceWords(job);
  const row = job.runRows.find((r) => r.occurrence === occurrence);
  const back = (newTab: boolean) => openView({ kind: 'jobs', id: job.id }, newTab);
  const backLink = <div className="report-back"><a role="link" tabIndex={0} {...opener(back)}><ChevronLeft size={15} aria-hidden />Recent runs</a></div>;
  if (!row) return <>{backLink}<PageHeader title={job.def.name} /><p className="note">This run is no longer in the job’s recent history.</p></>;
  const w = words(row);
  const machine = row.computer ? name(row.computer) : 'this computer';
  if (chat) {
    const claim = job.runs.find((r) => r.occurrence === occurrence)?.claim;
    return row.sessionId ? <ArchivedChat sessionId={row.sessionId} from={claim?.at ?? row.at} machine={machine}
      back={{ label: 'Run report', open: (newTab) => openView(runPage(job, occurrence), newTab) }} />
      : <>{backLink}<p className="note">No session was started for this run.</p></>;
  }
  const finished = w.end && w.end.at > row.at ? ` – ${formatJobTime(w.end.at, job.zone)}` : '';
  const line = `${formatJobTime(row.at, job.zone)}${finished} · ${job.zone} · ${machine}`;
  // A skip, or a finish whose detail never reached this computer (`checked`: not known to be a skip or a run).
  const quiet = row.outcome === 'skipped' || row.outcome === 'checked';
  const last = sinceResult(job.runRows).result;
  const workflowLink = w.run && <p className="report-out"><a role="link" tabIndex={0} {...opener((newTab) => openView({ kind: 'factories', workflow: w.run!.workflow.id, run: w.run!.id }, newTab))}>View workflow run ↗</a></p>;
  return <>
    {backLink}
    <PageHeader title={quiet ? `${outcomes[row.outcome]} · ${reportParts(w.text).lead || (row.outcome === 'skipped' ? 'Nothing to do' : 'Detail not here')}` : w.title} line={line} />
    {quiet ? <PageSection title={row.outcome === 'skipped' ? 'Schedule check' : 'Run report'}>
      <p>{row.outcome === 'skipped' ? 'The job’s own check said there was nothing to do. No workflow or session started.'
        : 'The account recorded this run as finished without a failure. Its report was not brought to this computer, so whether it did its work or its own check skipped it is not known here.'}</p>
      {last && <p className="report-out"><a role="link" tabIndex={0} {...opener((newTab) => openView(runPage(job, last.occurrence), newTab))}>Review last run · {formatJobTime(last.at, job.zone)}</a></p>}
    </PageSection> : <>
      <PageSection title="Run report">
        {row.outcome === 'running' ? <SinceLine>{`Started ${formatJobTime(row.at, job.zone)} and still running. No report yet.`}</SinceLine>
          : <ReportPanel tone={toneOf(row.outcome)} toneLabel={outcomes[row.outcome]} heading={reportHeading(outcomes[row.outcome], w.text)} text={w.text} brief={2}
            actions={<OccurrenceSession job={job} row={row} />} note={w.run ? workflowWords(w.run) : undefined} />}
      </PageSection>
      <PageSection title="Recorded output" className="report-output" headingAction={reportIsCut(w.text, JOB_SUMMARY_MAX) && <span className="muted">Cut at {JOB_SUMMARY_MAX.toLocaleString()} characters</span>}>
        {w.text ? <pre>{w.text}</pre> : <p className="note">This run saved no report{row.outcome === 'running' ? ' yet' : ''}.</p>}
        {reportIsCut(w.text, JOB_SUMMARY_MAX) && <p className="report-cut">The saved report reached its limit, so its end may be missing.</p>}
        {workflowLink}
      </PageSection>
    </>}
  </>;
}
