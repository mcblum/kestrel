// A workflow run's report as design/run-review drew it: on the workflow's Runs tab, the last run (whatever the filters),
// with what its scheduled job did since; on a run's page, the report above the run's history, with the session that did
// the work and, when a scheduled job started the run, that occurrence.
import { useMemo } from 'react';
import { ArrowUpRight } from 'lucide-react';
import type { Run } from '@kestrel/agent-contract/workflows';
import { sessionOfStage } from '@kestrel/agent-contract/workflows';
import { sinceResult } from '@kestrel/factories';
import { PageSection } from '../components/PageSection.tsx';
import { ReportPanel, SessionAccess, SinceLine, useSessionReach, type ReportTone } from '../components/RunReport.tsx';
import { opener, openView } from '../route.ts';
import { useApp } from '../store.ts';
import { jobOfWorkflow, jobRunOfRun, leadOf } from '../runLinks.ts';
import { sinceWords } from '../pages/jobSince.ts';
import { failedOnTheWay, finishedWords, runStage, runStatus } from './floorModel.ts';
import { endedInFailure } from './runTrace.ts';
import { useRunTitle } from './runTitles.ts';
import { runSummaryOf } from './runSummary.ts';
import { runSpan, clockOf, dayOf, isOpenRun } from './runWords.ts';
import { useMachineName } from './workflowPageData.ts';

/** The run's result: what its checks came to, as its mark says it. */
export function runResult(run: Run): { tone: ReportTone; words: string } {
  const status = runStatus(run);
  if (status === 'Failed' || endedInFailure(run)) return { tone: 'failed', words: 'Failed' };
  if (status === 'Finished') return { tone: failedOnTheWay(run) ? 'warned' : 'done', words: finishedWords(run) ?? 'Succeeded' };
  if (status === 'Stopped') return { tone: 'quiet', words: 'Stopped' };
  if (status === 'Paused') return { tone: 'quiet', words: 'Paused' };
  if (status === 'Running' || status === 'Stopping') return { tone: 'live', words: status };
  return { tone: 'waiting', words: status };
}

/** How the workflow itself stands, apart from what its checks found: a workflow can finish investigating a failure. */
export function workflowWords(run: Run): string {
  const status = runStatus(run);
  if (status === 'Finished') return ['Workflow finished', failedOnTheWay(run)].filter(Boolean).join(' · ');
  if (status === 'Failed') return 'Workflow ended as failed';
  if (status === 'Stopped') return `Workflow stopped at ${runStage(run)}`;
  if (status === 'Stopping') return `Workflow stopping at ${runStage(run)}`;
  if (status === 'Paused') return `Workflow paused at ${runStage(run)}`;
  return `Workflow ${status === 'Running' ? 'running' : 'waiting'} at ${runStage(run)}`;
}

/** The session that did the run's work: its lead, else the session of its last stage. */
export function runSessionOf(run: Run): string | null {
  const stage = run.at ?? run.history.at(-1)?.stage;
  return leadOf(run) ?? (stage ? sessionOfStage(run, stage) : null) ?? null;
}

const runView = (run: Run, chat = false) => ({ kind: 'factories' as const, workflow: run.workflow.id, run: run.id, ...(chat ? { chat: true as const } : {}) });

function RunSession({ run }: { run: Run }) {
  const name = useMachineName(run.machine);
  // The account's sessions are all in view wherever they run, so a run's session is found by its id alone.
  const reach = useSessionReach(runSessionOf(run), { name, here: true }, 'No session started this run.');
  // An idle scheduled checkout is deleted after the run. Its results remain on the run.
  if (run.input.kind === 'schedule' && run.state === 'ended' && reach.kind === 'none') return null;
  return <SessionAccess reach={reach} readChat={(newTab) => openView(runView(run, true), newTab)} />;
}

/** The scheduled job occurrence that started a run, when one did. */
export function useJobRun(run: Run) {
  const jobs = useApp((s) => s.jobs);
  return useMemo(() => jobRunOfRun(jobs, run), [jobs, run]);
}

/**
 * The Runs tab's Last run: the newest run whatever the filters show. While one is under way, when it started, and the
 * run before it, with its own date. Under it, what the job that starts these runs has done since its last result.
 */
export function WorkflowLastRun({ runs }: { runs: readonly Run[] }) {
  const titleOf = useRunTitle();
  const ordered = useMemo(() => [...runs].sort((a, b) => b.startedAt - a.startedAt), [runs]);
  const newest = ordered[0];
  const shown = newest && isOpenRun(newest) ? ordered.find((r) => !isOpenRun(r)) : newest;
  const name = useMachineName(shown?.machine ?? '');
  const jobs = useApp((s) => s.jobs);
  const job = useMemo(() => jobOfWorkflow(jobs, runs), [jobs, runs]);
  if (!newest) return null;
  const result = shown && runResult(shown);
  // A short summary, never the whole report (Matt, 2026-12-20): its one line beside the title, a few plain sentences under.
  const { headline, summary } = shown ? runSummaryOf(shown) : { headline: '', summary: '' };
  const title = shown ? titleOf(shown) : '';
  return <PageSection title="Last run" headingAction={shown && <time className="muted">{runSpan(shown)} · {name}</time>}>
    {newest !== shown && <SinceLine>{`A run started ${dayOf(newest.startedAt)} at ${clockOf(newest.startedAt)} and is under way.${shown ? ' The last finished run is below, with its own date.' : ' No run has finished yet.'}`}</SinceLine>}
    {shown && result && <ReportPanel tone={result.tone} toneLabel={result.words} heading={headline && headline !== title ? `${title} · ${headline}` : title} text={headline || summary ? summary : ''}
      summary={headline || summary ? summary : undefined}
      actions={<>
        <button type="button" className="secondary-button small" {...opener((newTab) => openView(runView(shown), newTab))}>View report</button>
        <RunSession run={shown} />
      </>} note={workflowWords(shown)} />}
    {job && <JobSince job={job} />}
  </PageSection>;
}

function JobSince({ job }: { job: NonNullable<ReturnType<typeof jobOfWorkflow>> }) {
  const link = <a role="link" tabIndex={0} {...opener((newTab) => openView({ kind: 'jobs', id: job.id }, newTab))}>Scheduled job<ArrowUpRight size={14} aria-hidden /></a>;
  return <SinceLine link={link}>{sinceWords(sinceResult(job.runRows), job.zone)}</SinceLine>;
}
