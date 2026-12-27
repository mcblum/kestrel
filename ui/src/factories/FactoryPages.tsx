// One factory's pages (design/factories-studio 15, 16, 24, and the sections they open): its Overview with the foreman's
// request box, Runs, Workflows, and the dispatcher to the rest. The Nest is drawn by the same pages, as built in: no
// foreman, inputs or changes of the user's.
import { useEffect, useMemo, type ReactNode } from 'react';
import { ArtifactsLibrary, ArtifactViewSwitch } from '../artifacts/ArtifactsLibrary.tsx';
import { AddFileButton } from '../artifacts/AddFileButton.tsx';
import { ArrowRight, ArrowUp, ArrowUpRight, Bot, ChevronRight, Folders, GitBranch, Hand, Play, Plus, Rows3, Workflow as WorkflowIcon } from 'lucide-react';
import type { FactorySummary } from '@kestrel/factories';
import { NEST_NAME } from '@kestrel/agent-contract/factories';
import { SaveBar } from '../components/SaveBar.tsx';
import { PageHeaderTab } from '../pages/PageHeader.tsx';
import { localOpener, opener, openSession, type View } from '../route.ts';
import { useScopes } from './agentsData.ts';
import { sendRequest, useFactory, useForemanSession, usePushedArrivals } from './factoryData.ts';
import { Floor, Section, To } from './Floor.tsx';
import { ProjectByKey } from './Marks.tsx';
import { ago, arrivalTitle, runsOf, sourceLine, waitingItems } from './floorModel.ts';
import { Queue, RunsTable } from './Queue.tsx';
import { useRemembered } from './remembered.ts';
import { useMinuteNow as useNow } from '../useNow.ts';
import { openNewWorkflow, useRuns, useWorkflows } from './workflowsData.ts';
import { ArrivalPage, ArrivalsList } from './FactoryArrivals.tsx';
import { FactoryTeams } from './FactoryTeams.tsx';
import { FactoryData } from './data/FactoryData.tsx';
import { FactoryContext } from './FactoryContext.tsx';
import { RouteForm } from './RouteForm.tsx';
import { FactoryCardTemplates } from './FactoryCardTemplates.tsx';
import { ChangeFactory, DraftLink } from './ChangeFactory.tsx';
import { InputPage } from './InputPage.tsx';
import { KIND_NAME } from './inputWords.ts';
import { CHANGE_SECTIONS, type ChangeSection, changeTitle, isSection, useChangeSection } from './changeSections.ts';
import { isRunningNow } from '@kestrel/agent-contract/workflows';
import { OverviewRuns } from './OverviewRuns.tsx';
import { useRunTitle } from './runTitles.ts';

type FactoryView = Extract<View, { kind: 'factories' }>;

/** What a factory's Send does, said under its request box (Matt, 2026-12-11). */
export const SEND_WORDS = 'Send gives this to the foreman, which routes it to a project and workflow or asks you.';

/** The factory's own runs and workflows, from the store's one copy. */
function useFactoryWork(id: string) {
  const runs = useRuns();
  const workflows = useWorkflows();
  const mine = useMemo(() => runsOf(runs, workflows, id), [runs, workflows, id]);
  const defs = useMemo(() => workflows.filter((w) => w.factory === id), [workflows, id]);
  return { runs: mine, workflows: defs, all: workflows };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function ForemanDesk({ f }: { f: FactorySummary }) {
  const session = useForemanSession(f.id);
  const [draft, setDraft] = useRemembered(`request.${f.id}`, '');
  const send = async () => {
    const text = draft.trim();
    if (!text || !(await sendRequest(f.id, text))) return;
    setDraft('');
  };
  if (f.builtIn) return <Section title="Foreman"><p className="note">{NEST_NAME} has no foreman: its pull request workflow starts from a session, in any project.</p></Section>;
  const person = <><span className="small-symbol"><Bot aria-hidden /></span><div><b>{f.name} foreman</b><small>Routes work to a project and workflow</small></div></>;
  return <Section title="Foreman">
    {session ? <a className="person" role="link" tabIndex={0} {...opener((newTab) => openSession(session, newTab))}>{person}</a> : <div className="person">{person}</div>}
    <div className="foreman-request">
      <textarea aria-label="Request for the foreman" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Give the foreman a request…" />
      <button type="button" className="primary-button small" disabled={!draft.trim()} onClick={() => void send()}>Send <ArrowUp aria-hidden /></button>
    </div>
    <small className="composer-note">{SEND_WORDS}</small>
  </Section>;
}

function FactoryOverview({ f }: { f: FactorySummary }) {
  const scopes = useScopes();
  const arrivals = usePushedArrivals();
  const now = useNow();
  const { runs, workflows, all } = useFactoryWork(f.id);
  const titleOf = useRunTitle();
  const waiting = useMemo(() => waitingItems(arrivals, runs, all, f.id, titleOf), [arrivals, runs, all, f.id, titleOf]);
  const running = useMemo(() => runs.filter(isRunningNow).length, [runs]);
  const latest = arrivals.find((a) => a.factory === f.id);
  const at = (section?: FactoryView['section']): FactoryView => ({ kind: 'factories', factory: f.id, ...(section ? { section } : {}) });
  const more = (section: FactoryView['section'], label: string) => <To view={at(section)}>{label} <ArrowRight aria-hidden /></To>;
  const strip: [typeof Folders, number, string, FactoryView['section']][] = [[Folders, f.projects.length, f.projects.length === 1 ? 'project' : 'projects', 'teams'], [WorkflowIcon, workflows.length, workflows.length === 1 ? 'workflow' : 'workflows', 'workflows'], [Rows3, running, 'running', 'runs'], [Hand, waiting.length, 'waiting on you', 'runs']];
  return <>
    {!f.builtIn && <DraftLink factory={f.id} />}
    <div className="strip">{strip.map(([Icon, n, label, section]) => <To key={label} view={at(section)}><Icon aria-hidden /><strong>{n}</strong>{label}</To>)}</div>
    <div className="overview-grid">
      <div>
        {waiting.length > 0 && <Section title="Waiting on you" count={waiting.length}><Queue items={waiting} names={null} now={now} /></Section>}
        <OverviewRuns page={`factory.${f.id}`} runs={runs} names={null} builtIn={f.builtIn === true} more={more('runs', 'View runs')} />
        <Section title="Workflows" count={workflows.length} action={more('workflows', 'View all')}>
          {!workflows.length && <p className="note">Give your foreman a workflow for incoming requests. <AddWorkflow f={f} /></p>}
          {workflows.map((w) => {
            const n = runs.filter((r) => r.workflow.id === w.id).length;
            return <To className="line" key={w.id} view={{ kind: 'factories', workflow: w.id }}><GitBranch aria-hidden /><b>{w.def.name}</b><span className="end">{plural(n, 'run', 'runs')}</span><ChevronRight aria-hidden /></To>;
          })}
        </Section>
      </div>
      <aside className="desk">
        <ForemanDesk f={f} />
        <Section title="Projects" count={f.projects.length}>
          {f.projects.slice(0, 4).map((p) => <To className="line" key={p} view={{ ...at('teams'), item: p }}><ProjectByKey repo={p} scopes={scopes} /><ChevronRight className="end" aria-hidden /></To>)}
          {f.builtIn && <p className="note">Pull request runs work in the project of the session that starts them.</p>}
          {more('teams', 'View teams')}
        </Section>
        <Section title="Latest arrival">
          {latest ? <To view={{ ...at('arrival'), item: latest.id }}><b>{arrivalTitle(latest)}</b><small>{sourceLine(latest)} · {ago(latest.at, now)}</small></To> : <p>No arrivals yet.</p>}
          {more('arrivals', 'Arrival history')}
        </Section>
      </aside>
    </div>
  </>;
}

/** Add workflow: a New session that drafts one with the user and ends in `workflow_propose` (its card saves it). */
function AddWorkflow({ f }: { f: FactorySummary }) {
  return <button type="button" className="secondary-button small" onClick={() => openNewWorkflow(f)}>Add workflow<ArrowUpRight aria-hidden /></button>;
}

function FactoryWorkflows({ f }: { f: FactorySummary }) {
  const { runs, workflows } = useFactoryWork(f.id);
  return <Section title="Workflow definitions" count={workflows.length} action={!f.builtIn && <AddWorkflow f={f} />}>
    {workflows.map((w) => {
      const n = runs.filter((r) => r.workflow.id === w.id).length;
      return <To className="line" key={w.id} view={{ kind: 'factories', workflow: w.id }}><WorkflowIcon aria-hidden /><b>{w.def.name}</b><small className="stage-count">{plural(Object.keys(w.def.stages).length, 'stage', 'stages')}</small><span className="end">{plural(n, 'run', 'runs')}</span><ChevronRight aria-hidden /></To>;
    })}
  </Section>;
}

function FactoryRuns({ f }: { f: FactorySummary }) {
  const arrivals = usePushedArrivals();
  const now = useNow();
  const { runs, all } = useFactoryWork(f.id);
  const before = useMemo(() => waitingItems(arrivals, [], all, f.id), [arrivals, all, f.id]);
  return <>
    {before.length > 0 && <Section title="Before a run can start"><Queue items={before} names={null} now={now} /></Section>}
    <RunsTable key={f.id} page={`factory.${f.id}`} runs={runs} names={null} />
  </>;
}

const TITLES: Partial<Record<NonNullable<FactoryView['section']>, string>> = {
  arrivals: 'Arrivals', runs: 'Runs', teams: 'Projects & agents', workflows: 'Workflows', artifacts: 'Artifacts', data: 'Data', context: 'Context & inputs',
  address: 'Add input', start: 'Start a workflow', move: 'Move run',
};
const LINES: Partial<Record<NonNullable<FactoryView['section']>, string>> = {
  arrivals: 'What came in and where the foreman sent it.',
  teams: 'The team that takes each project’s work.',
};

/** Start a workflow: a primary action with Play, so it is never taken for Add workflow (Matt, 2026-12-11). */
function StartWorkflow({ f, workflows }: { f: FactorySummary; workflows: number }) {
  if (f.builtIn || f.projects.length === 0 || workflows === 0) return null;
  return <To className="primary-button small" view={{ kind: 'factories', factory: f.id, section: 'start' }}><Play aria-hidden />Start a workflow</To>;
}

export function FactoryPage({ view }: { view: FactoryView & { factory: string } }) {
  const f = useFactory(view.factory);
  const { workflows } = useFactoryWork(view.factory);
  const arrivals = usePushedArrivals();
  const section = view.section;
  const [changing, remember] = useChangeSection(view.factory, view.item);
  useEffect(() => {
    if (section === 'change' && isSection(view.item)) remember(view.item);
  }, [section, view.item, remember]);
  if (!f) return <Floor factory={null} crumb="Factory" title="No such factory"><p className="note">This factory is not in the account, or it was deleted.</p></Floor>;
  if (section === 'data' && !f.builtIn) return <FactoryData f={f} collection={view.item} record={view.record} edit={view.edit === true} />;
  const arrival = section === 'arrival' ? arrivals.find((a) => a.id === view.item) : undefined;
  const editing = section === 'address' && view.item ? f.inputs.find((i) => i.id === view.item) ?? null : null;
  const title = section === 'address' && view.item ? 'Edit input' : section === 'arrival' ? (arrival ? arrivalTitle(arrival) : 'Arrival') : section === 'change' ? (view.item === 'describe' ? 'Describe the change' : changeTitle(changing)) : section ? TITLES[section] ?? f.name : f.name;
  const line = editing ? `${KIND_NAME[editing.kind]} · ${editing.on ? 'On' : 'Off'}` : section ? LINES[section] ?? null : f.purpose;
  const actions: ReactNode = !section
    ? f.builtIn ? <span className="num">Built in</span> : <To className="secondary-button small" view={{ kind: 'factories', factory: f.id, section: 'change' }}>Change factory<ArrowUpRight aria-hidden /></To>
    : section === 'context' && !f.builtIn ? <To className="primary-button small" view={{ kind: 'factories', factory: f.id, section: 'address' }}><Plus aria-hidden />Add input</To>
    : section === 'address' ? <To className="secondary-button small" view={{ kind: 'factories', factory: f.id, section: 'context' }}>Back to inputs</To>
    : section === 'runs' || section === 'workflows' ? <StartWorkflow f={f} workflows={workflows.length} />
    : section === 'artifacts' && !f.builtIn ? <><ArtifactViewSwitch /><AddFileButton owner={{ kind: 'factory', id: f.id }} /></> : undefined;
  const views = section === 'change' && !f.builtIn && view.item !== 'describe' && <nav className="local-tabs" aria-label="Factory configuration">
    {(Object.keys(CHANGE_SECTIONS) as ChangeSection[]).map(item =>
      <PageHeaderTab key={item} label={CHANGE_SECTIONS[item]} selected={changing === item} aria-pressed={changing === item}
        {...localOpener({ kind: 'factories', factory: f.id, section: 'change', item })} />)}
  </nav>;
  return <Floor views={views} factory={f} section={section} parent={section === 'address' ? { label: 'Context & inputs', view: { kind: 'factories', factory: f.id, section: 'context' } } : undefined} crumb={section ? title : undefined} title={title} line={line} actions={actions}>
    {!section ? <FactoryOverview f={f} />
      : section === 'arrivals' ? <ArrivalsList f={f} />
      : section === 'arrival' ? <ArrivalPage f={f} id={view.item ?? ''} />
      : section === 'runs' ? <FactoryRuns f={f} />
      : section === 'teams' ? <FactoryTeams f={f} project={view.item ?? null} />
      : section === 'workflows' ? <><FactoryWorkflows f={f} /><FactoryCardTemplates f={f} /></>
      : section === 'artifacts' ? <ArtifactsLibrary list="all" owner={{ kind: 'factory', id: f.id }} />
      : section === 'data' ? <p className="note">{NEST_NAME} keeps no data of its own.</p>
      : section === 'context' ? <FactoryContext f={f} />
      : section === 'address' ? <><InputPage key={`${f.id}:${view.item ?? ''}`} f={f} id={view.item ?? null} /><SaveBar sticky watch={view.item ?? ''} /></>
      : section === 'change' ? <ChangeFactory f={f} section={view.item === 'describe' ? 'describe' : changing} />
      : <RouteForm f={f} mode={section === 'move' ? 'move' : 'start'} runId={section === 'move' ? view.item ?? null : null} workflowId={section === 'start' ? view.item : undefined} />}
  </Floor>;
}
