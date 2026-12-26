// A scheduled job's runs as design/job-pages drew them: one Listing, a line per run (time, result, computer, its report
// and its session), the job's own skipped checks behind a switch, and the reports on their own page: one occurrence's
// with its saved output, its session and the workflow run it started, or several selected ones together.
import { useLayoutEffect, useMemo, useState } from 'react';
import { ArrowUpRight, ChevronLeft } from 'lucide-react';
import type { JobRunRow, JobsView } from '@kestrel/factories';
import { JOB_SUMMARY_MAX, jobOutcomeWords, quietOutcome } from '@kestrel/factories';
import { jobRunsShown, sinceResult } from '@kestrel/factories';
import type { Run } from '@kestrel/agent-contract/workflows';
import { Listing } from '../components/Listing.tsx';
import { PageSection } from '../components/PageSection.tsx';
import { ArchivedChat } from '../components/ArchivedChat.tsx';
import { ReportMark, reportHeading, reportIsCut, reportParts, ReportPanel, SessionAccess, sessionReachOf, SinceLine, useSessionReach, type ReportTone, type SessionReach } from '../components/RunReport.tsx';
import { ListingActionButton } from '../components/ListingActionButton.tsx';
import { ListingCheckbox, ListingControls, rangeClick, rowClick, useListingSelection } from '../components/ListingSelection.tsx';
import { accountStorageKey } from '../account-storage.ts';
import { opener, openSession, openView } from '../route.ts';
import { useApp } from '../store.ts';
import { jobRunEnd, runOfOccurrence } from '../runLinks.ts';
import { useRuns } from '../factories/workflowsData.ts';
import { useRunTitle } from '../factories/runTitles.ts';
import { workflowWords } from '../factories/runReview.tsx';
import { formatJobTime } from './JobScheduleFields.tsx';
import { PageHeader } from './PageHeader.tsx';

type Job = JobsView[number];
export { jobRunEnd };

const toneOf = (outcome: JobRunRow['outcome']): ReportTone =>
  outcome === 'ok' ? 'done' : outcome === 'running' ? 'live' : quietOutcome(outcome) ? 'quiet' : 'failed';

/** A run's result in one line of a job's row, whose label says when it is a test. */
export function RunStatus({ run }: { run: JobRunRow }) {
  return <><span aria-hidden className={run.outcome === 'ok' ? 'job-ok' : run.cleared || quietOutcome(run.outcome) ? 'job-running' : 'job-error'}>● </span>{jobOutcomeWords(run.outcome)}{run.cleared && ' (cleared)'}</>;
}

function ResultMark({ run }: { run: JobRunRow }) {
  return <span className="report-result"><ReportMark tone={toneOf(run.outcome)} label={jobOutcomeWords(run.outcome)} size={15} />{jobOutcomeWords(run.outcome)}{run.test && <small>Test</small>}</span>;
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
    const title = run ? titleOf(run) : lead || jobOutcomeWords(row.outcome);
    return { end, text, run, title, issue: run || lead !== title ? lead : '' };
  }, [job, runs, titleOf]);
}

function OccurrenceSession({ job, row }: { job: Job; row: JobRunRow }) {
  const none = row.outcome === 'skipped' || row.outcome === 'preflight' || row.outcome === 'missed' ? 'No session was started.' : 'No session is recorded for this run.';
  const reach = useSessionReach(row.sessionId, useOwnerOf()(row), none);
  return <SessionAccess reach={reach} readChat={(newTab) => openView(runPage(job, row.occurrence, true), newTab)} />;
}

/** Where the page was and the row a report was opened from, kept until the job's page comes back. */
const backKey = (job: string) => accountStorageKey(`kestrel.jobs.${job}.back`);
const pageScroller = (): HTMLElement | null => document.querySelector('.jobs-page');
const rememberBack = (job: string, occurrence: string) => sessionStorage.setItem(backKey(job), JSON.stringify({ occurrence, top: pageScroller()?.scrollTop ?? 0 }));

/** Several reports are one route: their occurrences joined, which never contain the separator. */
const REPORTS_SEPARATOR = ',';
function openReports(job: Job, occurrences: string[], newTab: boolean) {
  if (!occurrences.length) return;
  if (!newTab) rememberBack(job.id, occurrences[0]!);
  openView(runPage(job, occurrences.join(REPORTS_SEPARATOR)), newTab);
}
const openReport = (job: Job, occurrence: string) => opener((newTab) => openReports(job, [occurrence], newTab));

/** Whether the job's skipped checks are listed: the user's choice, kept per account and job. */
function useShowSkipped(job: string): [boolean, (on: boolean) => void] {
  const key = accountStorageKey(`kestrel.jobs.${job}.skipped`);
  const [on, setOn] = useState(() => { try { return localStorage.getItem(key) === '1'; } catch { return false; } });
  const change = (next: boolean) => {
    try { localStorage.setItem(key, next ? '1' : '0'); } catch { /* Still shown for now. */ }
    setOn(next);
  };
  return [on, change];
}

/** Who keeps a run's session: its computer's name, and whether that is this one. */
function useOwnerOf() {
  const here = useApp((s) => s.jobComputerHere);
  const computers = useApp((s) => s.jobComputers);
  return (row: JobRunRow) => ({
    name: row.computer ? computers.find((c) => c.id === (row.computer === 'local' ? here : row.computer))?.name ?? null : null,
    here: !row.computer || row.computer === 'local' || row.computer === here || here === 'local',
  });
}

/** How each row's session can be reached from here, by the one rule `sessionReachOf`. */
function useReachOf() {
  const archived = useApp((s) => s.workspace?.archived.sessions);
  const live = useApp((s) => s.sessionsById);
  const ownerOf = useOwnerOf();
  return (row: JobRunRow): SessionReach => sessionReachOf({
    archived: row.sessionId ? archived?.find((x) => x.id === row.sessionId) : undefined,
    live: Boolean(row.sessionId && live.has(row.sessionId)),
  }, row.sessionId, ownerOf(row));
}

const reachable = (reach: SessionReach): reach is Extract<SessionReach, { kind: 'live' | 'archived' }> => reach.kind === 'live' || reach.kind === 'archived';

function openReach(job: Job, row: JobRunRow, reach: SessionReach, newTab: boolean) {
  if (reach.kind === 'live') openSession(reach.id, newTab);
  else if (reach.kind === 'archived') openView(runPage(job, row.occurrence, true), newTab);
}

/** Recent runs as one Listing (design/job-pages): a line per run, skipped checks behind a switch, reports on their page. */
export function JobRecentRuns({ runs, job, name }: { runs: JobRunRow[]; job: Job; name: (id: string) => string }) {
  const [showSkipped, setShowSkipped] = useShowSkipped(job.id);
  const [text, setText] = useState('');
  const reachOf = useReachOf();
  const { shown, skipped } = jobRunsShown(runs, showSkipped);
  const words = (row: JobRunRow) => [formatJobTime(row.at, job.zone), jobOutcomeWords(row.outcome), row.test ? 'Test' : '',
    row.computer ? name(row.computer) : '', jobRunEnd(job, row)?.summary ?? ''].join(' ').toLowerCase();
  const wanted = text.trim().toLowerCase();
  const listed = wanted ? shown.filter((row) => words(row).includes(wanted)) : shown;
  const selection = useListingSelection(listed.map((row) => row.occurrence));
  const selected = listed.filter((row) => selection.picked.has(row.occurrence));
  const reaches = selected.map((row) => ({ row, reach: reachOf(row) }));
  const sessions = [...new Map(reaches.filter(({ reach }) => reachable(reach)).map((item) => [(item.reach as { id: string }).id, item])).values()];
  const openSessions = () => sessions.forEach(({ row, reach }, index) => openReach(job, row, reach, sessions.length > 1 || index > 0));
  // Coming back from a report: where the page was, and the row it was opened from in focus.
  useLayoutEffect(() => {
    const raw = sessionStorage.getItem(backKey(job.id));
    if (!raw) return;
    sessionStorage.removeItem(backKey(job.id));
    try {
      const back = JSON.parse(raw) as { occurrence: string; top: number };
      const scroller = pageScroller();
      if (scroller) scroller.scrollTop = back.top;
      document.querySelector<HTMLElement>(`.job-recent-runs [data-occurrence="${CSS.escape(back.occurrence)}"] .link-button`)?.focus({ preventScroll: true });
    } catch { /* Nothing to come back to. */ }
  }, [job.id]);
  return <PageSection title="Recent runs" className="job-recent-runs" headingAction={skipped > 0 && <label className="job-skipped-switch">
    <input type="checkbox" checked={showSkipped} onChange={(event) => setShowSkipped(event.target.checked)} />
    Show {skipped} skipped {skipped === 1 ? 'run' : 'runs'}
  </label>}>
    {runs.length === 0 ? <div className="empty job-empty">No runs yet.</div> : <>
      <ListingControls selection={selection} search={{ label: 'Search runs', value: text, onChange: setText }}>
        <ListingActionButton label="View reports" disabled={!selected.length} onClick={() => openReports(job, selected.map((row) => row.occurrence), false)} menu={{
          label: 'More actions for selected runs', disabled: !selected.length,
          items: [{ id: 'sessions', label: sessions.length > 1 ? 'Open sessions' : 'Open session', disabled: !reaches.length || !reaches.every(({ reach }) => reachable(reach)) }],
          onPick: openSessions,
        }} />
      </ListingControls>
      {listed.length === 0 ? <div className="empty job-empty">No matching runs.</div>
        : <Listing className="job-runs"><thead><tr>
          <th><span className="visually-hidden">Select</span></th><th>Time</th><th>Result</th><th>Computer</th><th><span className="visually-hidden">Details</span></th>
        </tr></thead><tbody>{listed.map((row) => {
          const checked = selection.picked.has(row.occurrence);
          const reach = reachOf(row);
          const time = formatJobTime(row.at, job.zone);
          return <tr key={row.occurrence} data-occurrence={row.occurrence} className={checked ? 'checked' : undefined}
            onClick={(event) => rowClick(event, row.occurrence, { checked, toggle: selection.toggle })}>
            <td><ListingCheckbox id={row.occurrence} label={time} checked={checked} toggle={selection.toggle} /></td>
            <td>{time}</td>
            <td><ResultMark run={row} /></td>
            <td>{row.computer ? name(row.computer) : '—'}</td>
            <td><div className="job-run-links">
              <button type="button" className="link-button" onClickCapture={(event) => rangeClick(event, row.occurrence, selection.toggle)} {...openReport(job, row.occurrence)}>View report</button>
              {reachable(reach) && <button type="button" className="link-button" {...opener((newTab) => openReach(job, row, reach, newTab))}>Open session<ArrowUpRight aria-hidden /></button>}
            </div></td>
          </tr>;
        })}</tbody></Listing>}
    </>}
  </PageSection>;
}

/** Several selected runs' reports on one page, each as its occurrence's own report says it. */
function JobRunReports({ job, occurrences, name }: { job: Job; occurrences: string[]; name: (id: string) => string }) {
  const words = useOccurrenceWords(job);
  const rows = occurrences.flatMap((occurrence) => job.runRows.filter((row) => row.occurrence === occurrence));
  const back = <div className="report-back"><a role="link" tabIndex={0} {...opener((newTab) => openView({ kind: 'jobs', id: job.id }, newTab))}><ChevronLeft size={15} aria-hidden />Recent runs</a></div>;
  return <>
    {back}
    <PageHeader title="Run reports" line={`${job.def.name} · All times in ${job.zone}`} />
    {rows.length === 0 && <p className="note">These runs are no longer in the job’s recent history.</p>}
    {rows.map((row) => {
      const w = words(row);
      return <PageSection key={row.occurrence} title={`${formatJobTime(row.at, job.zone)} · ${jobOutcomeWords(row.outcome)} · ${row.computer ? name(row.computer) : 'this computer'}`}
        headingAction={<a role="link" tabIndex={0} className="report-link" {...opener((newTab) => openView(runPage(job, row.occurrence), newTab))}>Full report<ArrowUpRight size={14} aria-hidden /></a>}>
        {w.text ? <p className="job-report-prose">{w.text}</p> : <p className="note">This run saved no report{row.outcome === 'running' ? ' yet' : ''}.</p>}
      </PageSection>;
    })}
  </>;
}

/** One occurrence's report on its own page (`#/jobs/<id>/runs/<occurrence>`), and its archived chat (`…/chat`). */
export function JobRunPage({ job, occurrence, chat, name }: { job: Job; occurrence: string; chat?: true; name: (id: string) => string }) {
  const occurrences = occurrence.split(REPORTS_SEPARATOR);
  if (occurrences.length > 1 && !chat) return <JobRunReports job={job} occurrences={occurrences} name={name} />;
  return <JobRunReport job={job} occurrence={occurrence} chat={chat} name={name} />;
}

function JobRunReport({ job, occurrence, chat, name }: { job: Job; occurrence: string; chat?: true; name: (id: string) => string }) {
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
    <PageHeader title={quiet ? `${jobOutcomeWords(row.outcome)} · ${reportParts(w.text).lead || (row.outcome === 'skipped' ? 'Nothing to do' : 'Detail not here')}` : w.title} line={line} />
    {quiet ? <PageSection title={row.outcome === 'skipped' ? 'Schedule check' : 'Run report'}>
      <p>{row.outcome === 'skipped' ? 'The job’s own check said there was nothing to do. No workflow or session started.'
        : 'The account recorded this run as finished without a failure. Its report was not brought to this computer, so whether it did its work or its own check skipped it is not known here.'}</p>
      {last && <p className="report-out"><a role="link" tabIndex={0} {...opener((newTab) => openView(runPage(job, last.occurrence), newTab))}>Review last run · {formatJobTime(last.at, job.zone)}</a></p>}
    </PageSection> : <>
      <PageSection title="Run report">
        {row.outcome === 'running' ? <SinceLine>{`Started ${formatJobTime(row.at, job.zone)} and still running. No report yet.`}</SinceLine>
          : <ReportPanel tone={toneOf(row.outcome)} toneLabel={jobOutcomeWords(row.outcome)} heading={reportHeading(jobOutcomeWords(row.outcome), w.text)} text={w.text} brief={2}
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
