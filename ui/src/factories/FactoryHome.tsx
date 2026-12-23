// The top level's two pages (design/factory-floor, drawn into design/factories-studio's shell): Factory overview, with
// what waits on the user across factories, what is running, and then every factory with what it covers, its foreman,
// inputs and counts (design/factory-floor directory); and All runs. They are reached from the level's list down the
// left, not tabs (Matt, 2026-12-11). Nothing is pre-selected anywhere. The first visit puts "Create your first factory"
// above The Nest.
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowRight, ChevronRight, GitBranch, Plus } from 'lucide-react';
import { ToneMark } from './RunMarks.tsx';
import './run-trace.css';
import type { FactorySummary } from '@kestrel/factories';
import { isRunningNow, type Run } from '@kestrel/agent-contract/workflows';
import { runFactoryOf } from '@kestrel/agent-contract/factories';
import { failedAt, recentFailures, recentlyCompleted, RECENT_FAILURES_MAX, RUNS_SEEN_MAX, unseenFailures } from '@kestrel/factories';
import { endedAtOf } from '@kestrel/factories';
import { useModelNames } from '../components/controls/useModelChoice.ts';
import type { ModelNamer } from '@kestrel/agent-contract';
import { AGENT_LABEL } from '@kestrel/agent-contract/core';
import { act, call, useApp } from '../store.ts';
import { InteractionCard } from '../components/InteractionCard.tsx';
import { toasts } from '../toasts.ts';
import { useScopes } from './agentsData.ts';
import { useFactories, usePushedArrivals } from './factoryData.ts';
import { Floor, Section, To } from './Floor.tsx';
import { FactoryMark, Mark, ProjectByKey } from './Marks.tsx';
import { ago, ANSWER_WORDS, runsOf, runStage, runStatus, waitingByFactory, waitingItems } from './floorModel.ts';
import { projectLabel, useRunProject, useRunTitle } from './runTitles.ts';
import { rememberTopPage } from './floorMemory.ts';
import { Queue, RunsTable } from './Queue.tsx';
import { useMinuteNow as useNow } from '../useNow.ts';
import { useRuns, useWorkflows } from './workflowsData.ts';
import { DraftLink } from './ChangeFactory.tsx';

export function CreateFirstFactory() {
  return <InteractionCard className="first-factory" compact minimizable={false} onExit={null} title="Create your first factory" heading={<><FactoryMark /><span>Create your first factory</span></>}>
    <p>Define the steps yourself or describe the work and have an agent draft them for you.</p>
    <To className="primary-button" view={{ kind: 'factories', page: 'new' }}>New factory<ArrowRight aria-hidden /></To>
  </InteractionCard>;
}

const ownCount = (factories: readonly FactorySummary[]) => factories.filter((f) => !f.builtIn).length;
const useNames = (): ((id: string) => string) => {
  const factories = useFactories();
  return useMemo(() => {
    const byId = new Map(factories.map((f) => [f.id, f.name]));
    return (id: string) => byId.get(id) ?? id;
  }, [factories]);
};

export function RunningRow({ run, factoryName }: { run: Run; factoryName?: string }) {
  const project = projectLabel(run, useRunProject(run));
  const titleOf = useRunTitle();
  return <To className="home-run" view={{ kind: 'factories', workflow: run.workflow.id, run: run.id }}>
    <GitBranch aria-hidden />
    <div><b>{titleOf(run)}</b><small>{factoryName && `${factoryName} · `}{project} · {runStage(run)}</small></div>
    <span className="state"><i className="working-pulse" aria-hidden />Running</span>
    <ChevronRight aria-hidden />
  </To>;
}

/** Keep the link and its action separate so opening a run never acknowledges it. */
const FailedRow = memo(function FailedRow({ run, factoryName, acknowledge, busy, now }: {
  run: Run; factoryName: string; acknowledge: ((runs: readonly Run[]) => void) | null; busy: boolean; now: number;
}) {
  const project = projectLabel(run, useRunProject(run));
  const title = useRunTitle()(run);
  return <div className="failed-run">
    <To className="home-run" view={{ kind: 'factories', workflow: run.workflow.id, run: run.id }}>
      <ToneMark tone="failed" label="Failed" size={15} />
      <div><b>{title}</b><small>{factoryName && `${factoryName} · `}{project} · {runStage(run)}{run.reason ? ` · ${run.reason}` : ''}</small></div>
      <span className="state">{acknowledge ? 'New · ' : ''}{ago(endedAtOf(run), now)}</span>
      <ChevronRight aria-hidden />
    </To>
    {acknowledge && <button type="button" className="secondary-button small" disabled={busy}
      aria-label={`Acknowledge ${title}`} onClick={() => acknowledge([run])}>Acknowledge</button>}
  </div>;
});

/** Marks these failed runs in batches: acknowledged (`cleared` left out), cleared from the list, or shown again. */
/** Posts in batches; resolves to how many runs the server cleared (or showed again), or acknowledged. */
async function postRuns(selected: readonly Run[], cleared?: boolean): Promise<number> {
  let count = 0;
  for (let i = 0; i < selected.length; i += RUNS_SEEN_MAX) {
    const batch = selected.slice(i, i + RUNS_SEEN_MAX);
    const answer = await call<{ count?: number }>('/api/seen', { method: 'POST', body: JSON.stringify({ runs: batch.map(r => r.id), failedAt: batch.map(failedAt), ...(cleared === undefined ? {} : { cleared }) }) });
    count += answer?.count ?? batch.length;
  }
  return count;
}

const runsWord = (n: number) => `${n} failed ${n === 1 ? 'run' : 'runs'}`;

function FailedSection({ names }: { names: (run: Run) => string }) {
  const runs = useRuns();
  const seen = useApp((s) => s.seen);
  const now = useNow();
  const [limit, setLimit] = useState(RECENT_FAILURES_MAX);
  const [busy, setBusy] = useState(false);
  const pending = useMemo(() => seen === null ? [] : unseenFailures(runs, seen), [runs, seen]);
  const counted = useMemo(() => new Set(pending.map((r) => r.id)), [pending]);
  const failed = useMemo(() => recentFailures(runs, now, counted, seen), [runs, now, counted, seen]);
  const acknowledge = useCallback(async (selected: readonly Run[]) => {
    setBusy(true);
    await act(() => postRuns(selected));
    setBusy(false);
  }, []);
  // Clear hides every failure listed (not only those shown) from this list and the Factories count, on every computer of
  // the account, until a run fails again; Undo shows them again the same way.
  const clear = useCallback(async (selected: readonly Run[]) => {
    setBusy(true);
    const count = await act(() => postRuns(selected, true));
    setBusy(false);
    // What the server cleared: a run that failed again since the list was drawn is left listed.
    if (count) toasts.show(`Cleared ${runsWord(count)} from the overview.`, async () => { await act(() => postRuns(selected, false)); });
  }, []);
  if (!failed.length) return null;
  return <Section title="Failed" count={failed.length} action={<>
    {pending.length > 0 && <button type="button" className="secondary-button small" disabled={busy}
      onClick={() => void acknowledge(pending)}>Acknowledge all ({pending.length})</button>}
    <button type="button" className="secondary-button small" disabled={busy} title="Hide these runs from the overview until one fails again"
      onClick={() => void clear(failed)}>Clear</button>
    <To view={{ kind: 'factories', page: 'all' }}>All runs ↗</To>
  </>}>
    {failed.slice(0, limit).map((r) => <FailedRow key={r.id} run={r} factoryName={names(r)} acknowledge={counted.has(r.id) ? acknowledge : null} busy={busy} now={now} />)}
    {failed.length > limit && <div className="block-more"><button type="button" className="secondary-button small" onClick={() => setLimit(n => n + RECENT_FAILURES_MAX)}>Show more</button></div>}
  </Section>;
}

const CompletedRow = memo(function CompletedRow({ run, factoryName, now }: { run: Run; factoryName: string; now: number }) {
  const project = projectLabel(run, useRunProject(run));
  const title = useRunTitle()(run);
  return <To className="home-run" view={{ kind: 'factories', workflow: run.workflow.id, run: run.id }}>
    <ToneMark tone="done" label="Completed" size={15} />
    <div><b>{title}</b><small>{factoryName && `${factoryName} · `}{project}</small></div>
    <span className="state">{ago(endedAtOf(run), now)}</span>
    <ChevronRight aria-hidden />
  </To>;
});

/** The last few runs that ended done (`recentlyCompleted`), newest first. */
function CompletedSection({ names }: { names: (run: Run) => string }) {
  const runs = useRuns();
  const now = useNow();
  const completed = useMemo(() => recentlyCompleted(runs), [runs]);
  if (!completed.length) return null;
  return <Section title="Recently completed" action={<To view={{ kind: 'factories', page: 'all' }}>All runs ↗</To>}>
    {completed.map((r) => <CompletedRow key={r.id} run={r} factoryName={names(r)} now={now} />)}
  </Section>;
}

function OverviewDesk() {
  const factories = useFactories();
  const arrivals = usePushedArrivals();
  const runs = useRuns();
  const workflows = useWorkflows();
  const names = useNames();
  const titleOf = useRunTitle();
  const waiting = useMemo(() => waitingItems(arrivals, runs, workflows, undefined, titleOf), [arrivals, runs, workflows, titleOf]);
  const running = useMemo(() => runs.filter(isRunningNow).sort((a, b) => b.updatedAt - a.updatedAt), [runs]);
  const first = ownCount(factories) === 0;
  return <div className="overview-desk">
    {first && <CreateFirstFactory />}
    <DraftLink factory={null} />
    {waiting.length > 0 && <Section title="Waiting on you" count={waiting.length}>
      {waiting.map((item) => <To key={item.key} className="home-decision" view={item.kind === 'arrival' ? { kind: 'factories', factory: item.factory, section: 'arrival', item: item.id } : { kind: 'factories', workflow: runs.find((r) => r.id === item.id)?.workflow.id ?? '', run: item.id }}>
        <i />
        <div><b>{item.title}</b><small>{names(item.factory)} · {item.kind === 'run' ? <WaitingWhere run={runs.find(r => r.id === item.id)} stage={item.stage} /> : `Foreman / ${item.source}`}</small></div>
        <span>{ANSWER_WORDS[item.status]}</span>
        <ChevronRight aria-hidden />
      </To>)}
    </Section>}
    <FailedSection names={(r) => names(runFactoryOf(r, workflows) ?? '')} />
    {running.length > 0 && <Section title="Running now" count={running.length} action={<To view={{ kind: 'factories', page: 'all' }}>All runs ↗</To>}>
      {running.map((r) => <RunningRow key={r.id} run={r} factoryName={names(runFactoryOf(r, workflows) ?? '')} />)}
    </Section>}
    <CompletedSection names={(r) => names(runFactoryOf(r, workflows) ?? '')} />
    {!first && !running.length && !waiting.length && <p className="note">Nothing is waiting on you and nothing is running.</p>}
    <Directory />
  </div>;
}

function WaitingWhere({ run, stage }: { run: Run | undefined; stage: string | null }) {
  const name = projectLabel(run, useRunProject(run));
  return <>{name} / {stage}</>;
}

/** What Factory overview's list says of a factory: what it covers, its foreman, its inputs, its counts. */
export function directoryFacts(f: FactorySummary, foremanRunner: string | null): string {
  if (f.builtIn) return 'Pull request workflow · no foreman or inputs';
  const parts = [
    `Foreman on ${foremanRunner ?? 'the Orchestrate presets'}`,
    `${f.inputs.length} ${f.inputs.length === 1 ? 'input' : 'inputs'}`,
    `${f.agents} ${f.agents === 1 ? 'agent' : 'agents'}`,
    `${f.workflows} ${f.workflows === 1 ? 'workflow' : 'workflows'}`,
  ];
  return parts.join(' · ');
}

/** Who runs a factory's foreman, as the directory says it: a preset by name, or an agent and model; null for the Orchestrate presets. */
export const runnerName = (f: Pick<FactorySummary, 'foreman'>, nameOf: ModelNamer): string | null => {
  const r = f.foreman.runner;
  if (!r) return null;
  return 'preset' in r ? r.preset : `${AGENT_LABEL[r.agent]} · ${nameOf(r.agent, r.model)}`;
};

const DirectoryRow = memo(function DirectoryRow({ f, waiting }: { f: FactorySummary; waiting: number }) {
  const scopes = useScopes();
  const nameOf = useModelNames();
  return <To view={{ kind: 'factories', factory: f.id }} className="directory-row">
    <div className="stamp"><Mark builtIn={f.builtIn} /></div>
    <div className="fac-ident">
      <h3>{f.name} {f.builtIn && <small>Built in</small>}</h3>
      <p>{f.purpose}</p>
      <small className="fac-facts">{directoryFacts(f, runnerName(f, nameOf))}</small>
      {f.projects.length > 0 && <div className="chips">
        {f.projects.slice(0, 3).map((p) => <ProjectByKey key={p} repo={p} scopes={scopes} />)}
        {f.projects.length > 3 && <small>+{f.projects.length - 3}</small>}
      </div>}
    </div>
    <div className="count"><strong>{f.runs.running}</strong><small>running</small></div>
    <div className="count"><strong>{waiting > 0 && <i />}{waiting}</strong><small>waiting on you</small></div>
    <ChevronRight aria-hidden />
  </To>;
});

/** Every factory with what it covers, its foreman, inputs and counts (design/factory-floor directory), The Nest last. */
function Directory() {
  const factories = useFactories();
  const arrivals = usePushedArrivals();
  const waiting = useMemo(() => waitingByFactory(factories, arrivals), [factories, arrivals]);
  return <Section title="Factories" count={factories.length}>
    {factories.map((f) => <DirectoryRow key={f.id} f={f} waiting={waiting.get(f.id) ?? 0} />)}
  </Section>;
}

function AllRuns() {
  const arrivals = usePushedArrivals();
  const runs = useRuns();
  const workflows = useWorkflows();
  const names = useNames();
  const now = useNow();
  const before = useMemo(() => waitingItems(arrivals, [], workflows), [arrivals, workflows]);
  const listed = useMemo(() => runsOf(runs, workflows), [runs, workflows]);
  const runFactory = useMemo(() => (r: Run) => names(runFactoryOf(r, workflows) ?? ''), [names, workflows]);
  return <>
    {before.length > 0 && <Section title="Before a run can start"><Queue items={before} names={names} now={now} /></Section>}
    <RunsTable page="all" runs={listed} names={runFactory} />
  </>;
}

const HEADINGS = {
  overview: { title: 'Factory overview', line: null },
  all: { title: 'All runs', line: 'Work across your factories, with decisions first.' },
} as const;

export function FactoryHome({ page }: { page: 'all' | undefined }) {
  const factories = useFactories();
  const top = page ?? 'overview';
  const heading = HEADINGS[top];
  useEffect(() => rememberTopPage(top), [top]);
  const newFactory = ownCount(factories) > 0 && top === 'overview'
    ? <To className="primary-button small" view={{ kind: 'factories', page: 'new' }}><Plus aria-hidden />New factory</To>
    : undefined;
  return <Floor factory={null} page={top} crumb={top === 'all' ? 'All runs' : undefined} title={heading.title} line={heading.line} actions={newFactory}>
    {top === 'all' ? <AllRuns /> : <OverviewDesk />}
  </Floor>;
}
