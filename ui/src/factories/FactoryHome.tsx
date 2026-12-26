// The top level's two pages (design/factory-floor, drawn into design/factories-studio's shell): Factory overview, with
// what waits on the user across factories, one table of failed, running and completed runs, and then every factory with
// what it covers, its foreman, inputs and counts (design/factory-floor directory); and All runs. They are reached from the level's list down the
// left, not tabs (Matt, 2026-12-11). Nothing is pre-selected anywhere. The first visit puts "Create your first factory"
// above The Nest.
import { memo, useCallback, useEffect, useMemo } from 'react';
import { ArrowRight, ChevronRight, Plus } from 'lucide-react';
import type { FactorySummary } from '@kestrel/factories';
import type { Run } from '@kestrel/agent-contract/workflows';
import { runFactoryOf } from '@kestrel/agent-contract/factories';
import { useModelNames } from '../components/controls/useModelChoice.ts';
import type { ModelNamer } from '@kestrel/agent-contract';
import { AGENT_LABEL } from '@kestrel/agent-contract/core';
import { InteractionCard } from '../components/InteractionCard.tsx';
import { useScopes } from './agentsData.ts';
import { useFactories, usePushedArrivals } from './factoryData.ts';
import { Floor, Section, To } from './Floor.tsx';
import { FactoryMark, Mark, ProjectByKey } from './Marks.tsx';
import { ANSWER_WORDS, runsOf, waitingByFactory, waitingItems } from './floorModel.ts';
import { projectLabel, useRunProject, useRunTitle } from './runTitles.ts';
import { rememberTopPage } from './floorMemory.ts';
import { OverviewRuns } from './OverviewRuns.tsx';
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

function OverviewDesk() {
  const factories = useFactories();
  const arrivals = usePushedArrivals();
  const runs = useRuns();
  const workflows = useWorkflows();
  const names = useNames();
  const titleOf = useRunTitle();
  const waiting = useMemo(() => waitingItems(arrivals, runs, workflows, undefined, titleOf), [arrivals, runs, workflows, titleOf]);
  const runFactory = useCallback((r: Run) => names(runFactoryOf(r, workflows) ?? ''), [names, workflows]);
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
    {(!first || runs.length > 0) && <OverviewRuns page="top" runs={runs} names={runFactory} />}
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
