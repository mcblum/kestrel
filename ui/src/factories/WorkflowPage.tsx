// A workflow's own page (`#/factories/w/<id>`; docs/designs/factories.md sections 9, 15 and 16, drawn in
// design/factories-studio 16, 17 and the run pages): inside its factory's shell, Stage flow or Definition & versions, with
// Change this workflow; a stage opened (`…/stages/<id>`) or one run followed through (`…/runs/<id>`, RunFloor.tsx). A
// run another computer runs is controlled here alike; the page says which computer runs it.
import { useCallback, useEffect } from 'react';
import { Monitor, ArrowUpRight, ChevronLeft, Play } from 'lucide-react';
import { NEST_ID, NEST_NAME } from '@kestrel/agent-contract/shared/factory-ids';
import type { WorkflowSummary } from '@kestrel/server/workflows';
import type { Run } from '@kestrel/agent-contract/shared/workflow-run';
import { BUILT_IN_REFUSAL } from '@kestrel/agent-contract/shared/pr-workflow-definition';
import { openView } from '../route.ts';
import { useRoles, useScopes } from './agentsData.ts';
import { openChangeWorkflow, stageIcon, useWorkflowsLoaded, useWorkflow, useFactoryWork, useMachineName, useRun } from './workflowPageData.ts';
import { DefinitionTab } from './DefinitionTab.tsx';
import { BackLink, StageKindIcon } from './FlowAtoms.tsx';
import { useFactory } from './factoryData.ts';
import { Floor, To } from './Floor.tsx';
import { RunControls, RunFloor, useRunHeading } from './RunFloor.tsx';
import { StageSplit } from './StageSplit.tsx';
import { useStageSelection } from './StageFlow.tsx';
import { SaveBar } from '../components/SaveBar.tsx';
import { FlowTab } from './FlowTab.tsx';
import { StagePage } from './StagePage.tsx';
import { rememberChoice, useRemembered } from './remembered.ts';
import { PageHeader, PageHeaderTab } from '../pages/PageHeader.tsx';
import { WorkflowRuns } from './WorkflowRuns.tsx';
import { runSessionOf } from './runReview.tsx';
import { ArchivedChat } from '../components/ArchivedChat.tsx';
import { useApp } from '../store.ts';
import { jobRunOfRun } from '../runLinks.ts';
import { WorkflowResultsTab } from './ResultsTab.tsx';
import { runReference } from './runWords.ts';
import { linkTo } from './links.ts';
import { focusWorkflowProblem, useWorkflowDraft } from './useWorkflowDraft.ts';
import { SECRETS_CHECK } from './stageSecrets.ts';
import './workflow-editor.css';
import './factories.css';
import './factory-flow.css';
import './run-trace.css';

export interface WorkflowPageProps {
  id: string;
  tab?: 'definition';
  stage?: string;
  run?: string;
  /** The run's archived chat, read only. */
  chat?: true;
}


/** The factory a workflow belongs to, for the shell its pages are drawn in. */
function useOwner(workflow: { factory: string } | undefined): { id: string; name: string; builtIn: boolean } {
  const f = useFactory(workflow?.factory ?? NEST_ID);
  return f ? { id: f.id, name: f.name, builtIn: f.builtIn === true } : { id: NEST_ID, name: NEST_NAME, builtIn: true };
}

/** "Runs on Worker 02": where the open runs are held; each is controlled from any computer alike. */
function ControlledOn({ machines }: { machines: readonly string[] }) {
  const first = useMachineName(machines[0] ?? '');
  if (machines.length === 0) return null;
  return <span><Monitor size={14} aria-hidden />Runs on {machines.length === 1 ? first : 'several computers'}</span>;
}

/** The computers that run open runs of the workflow, this one included. */
function useElsewhere(workflowId: string): string[] {
  const work = useFactoryWork(workflowId);
  return [...new Set(work.open.map((w) => w.machine))].sort();
}

/** "Workflow definition · <project>", or the factory's name when it serves every project of it. */
function scopeLine(f: WorkflowSummary, scopes: ReturnType<typeof useScopes>, factory: string): string {
  const project = f.def.project === 'all' ? factory : (scopes.find((p) => p.keys.includes(f.def.project))?.name ?? f.def.project);
  return `${f.builtIn ? 'Built-in workflow' : 'Workflow definition'} · ${project}`;
}

const WORKFLOW_TABS = [{ key: 'runs', label: 'Runs' }, { key: 'results', label: 'Results' }, { key: 'flow', label: 'Stage flow' }, { key: 'definition', label: 'Definition & versions' }] as const;
/** The built-in pull request workflow has no Results: its runs are kept by its card, not stage by stage. */
const tabsOf = (builtIn: boolean | undefined) => WORKFLOW_TABS.filter((t) => !builtIn || t.key !== 'results');
const isWorkflowTab = (v: string): boolean => WORKFLOW_TABS.some((t) => t.key === v);
/** The tab a workflow's page opens on: the one last chosen there, Runs until then. */
const tabKey = (workflow: string) => `workflow.${workflow}.tab`;

function WorkflowTabs({ workflow, tab: initialTab }: { workflow: WorkflowSummary; tab?: 'definition' }) {
  const scopes = useScopes();
  const elsewhere = useElsewhere(workflow.id);
  const owner = useOwner(workflow);
  const [tab, setTab] = useRemembered(tabKey(workflow.id), initialTab ?? 'runs', isWorkflowTab);
  useEffect(() => { if (initialTab) setTab(initialTab); }, [initialTab, setTab]);
  const [opened, setOpened] = useRemembered(`workflow.${workflow.id}.stage`, '');
  const toggle = useCallback((id: string) => setOpened(opened === id ? '' : id), [opened, setOpened]);
  const reveal = (path?: string) => {
    const stage = path?.match(/^stages\.([\w-]+)/)?.[1];
    if (stage && !draft.locked) {
      setTab('flow');
      setOpened(stage);
    }
    focusWorkflowProblem(draft.locked ? undefined : path);
  };
  const draft = useWorkflowDraft(workflow, reveal);
  const stageProblem = tab === 'flow' && /^stages\.([\w-]+)/.exec(draft.error?.path ?? '')?.[1];
  const localProblem = stageProblem && draft.editable.stages[stageProblem];
  const change = !workflow.builtIn && <button type="button" className="secondary-button small" onClick={() => openChangeWorkflow(workflow)}>Ask an agent<ArrowUpRight aria-hidden /></button>;
  const start = !workflow.builtIn && !owner.builtIn && <To className="primary-button small" view={{ kind: 'factories', factory: owner.id, section: 'start', item: workflow.id }}><Play aria-hidden />Start workflow</To>;
  const stageCount = Object.keys(workflow.def.stages).length;
  const header = <>
    <div className="wf-context">
      <span>{scopeLine(workflow, scopes, owner.name)} · Version {workflow.version} · {stageCount} {stageCount === 1 ? 'stage' : 'stages'}</span>
      <ControlledOn machines={elsewhere} />
    </div>
    <PageHeader title={workflow.def.name} actions={(change || start) && <>{change}{start}</>}
      views={<div className="local-tabs" role="tablist" aria-label="Workflow sections">{tabsOf(workflow.builtIn).map((t) =>
        <PageHeaderTab key={t.key} role="tab" aria-selected={tab === t.key} label={t.label} selected={tab === t.key} onClick={() => setTab(t.key)} />)}</div>} />
  </>;
  return <Floor className="workflow-page" factory={owner} section="workflows" crumb={workflow.def.name} title={workflow.def.name} header={header}>
    {workflow.def.quiet && <p className="note">Successful runs finish quietly.</p>}
    {tab === 'runs' ? <WorkflowRuns workflowId={workflow.id} /> : tab === 'results' && !workflow.builtIn ? <WorkflowResultsTab workflowId={workflow.id} /> : <>
      {workflow.builtIn && <p className="note">{BUILT_IN_REFUSAL}</p>}
      <span className="draft-anchor" ref={draft.anchor} />
      {draft.error && !localProblem && <p className="wf-error" role="alert" tabIndex={-1}>{draft.error.problem}</p>}
      <div className="factory-flow workflow-editor" inert={draft.saving}>{tab === 'definition'
        ? <DefinitionTab workflow={workflow} raw={draft.raw} setRaw={draft.setRaw} />
        : <FlowTab workflow={workflow} def={draft.editable} set={draft.set} opened={opened} toggle={toggle}
          problem={draft.error?.problem} field={draft.error?.path} locked={draft.locked} />}</div>
    </>}
    {!workflow.builtIn && <SaveBar watch={tab} sticky status={/^stages\.[\w-]+\.secrets(\.|$)/.test(draft.error?.path ?? '') ? SECRETS_CHECK
      : `Draft for version ${workflow.version + 1}. Runs under way stay on their versions.`} />}
  </Floor>;
}

function StageView({ workflow, stageId }: { workflow: WorkflowSummary; stageId: string }) {
  const roles = useRoles();
  const stage = workflow.def.stages[stageId];
  const ids = Object.keys(workflow.def.stages);
  const owner = useOwner(workflow);
  const back = () => openView({ kind: 'factories', workflow: workflow.id });
  return <Floor factory={owner} section="workflows" crumb={stage?.name ?? 'Stage'} title={stage?.name ?? 'Stage'}
    line={stage ? `Stage ${ids.indexOf(stageId) + 1} of ${ids.length} · ${workflow.def.name} v${workflow.version}` : null}>
    <div className="factory-flow">
      <BackLink label="Stage flow" open={back} />
      {stage ? <><StageKindIcon icon={stageIcon(stage, roles)} size={20} /><StagePage workflow={workflow} stageId={stageId} /></>
        : <p className="ff-gone">Version {workflow.version} of {workflow.def.name} has no stage "{stageId}".</p>}
    </div>
  </Floor>;
}

function RunView({ workflow, runId, chat }: { workflow: WorkflowSummary; runId: string; chat?: true }) {
  const run = useRun(runId);
  const owner = useOwner(workflow);
  const machine = useMachineName(run?.machine ?? '');
  const scheduled = useJobRunOf(run);
  if (run && chat) {
    const session = runSessionOf(run);
    const back = (newTab: boolean) => openView({ kind: 'factories', workflow: workflow.id, run: run.id }, newTab);
    return <Floor className="workflow-page run-page" factory={owner} section="workflows" parent={{ label: workflow.def.name, view: { kind: 'factories', workflow: workflow.id } }} crumb="Archived chat" title="Archived chat" header={<></>}>
      {session ? <ArchivedChat sessionId={session} machine={machine} from={scheduled?.claimAt ?? run.startedAt} back={{ label: 'Run report', open: back }} />
        : <p className="note">No session started this run.</p>}
    </Floor>;
  }
  if (!run) return <Floor factory={owner} section="workflows" parent={{ label: workflow.def.name, view: { kind: 'factories', workflow: workflow.id } }} crumb="Run" title="Run">
    <BackToRuns workflow={workflow.id} />
    <p className="note">This run is not held here any more.</p>
  </Floor>;
  return <RunShell run={run} workflow={workflow} owner={owner} />;
}

/** When a scheduled job started the run: when its occurrence was claimed, where its chat starts in a reused session. */
function useJobRunOf(run: Run | undefined): { claimAt: number } | null {
  const jobs = useApp((s) => s.jobs);
  if (!run) return null;
  const found = jobRunOfRun(jobs, run);
  const claim = found?.job.runs.find((r) => r.occurrence === found.row.occurrence)?.claim;
  return claim ? { claimAt: claim.at } : null;
}

/** "‹ Workflow runs": back to the workflow's Runs tab, to the row the run was opened from. */
function BackToRuns({ workflow }: { workflow: string }) {
  return <a className="wf-back" {...linkTo((newTab) => { rememberChoice(tabKey(workflow), 'runs'); openView({ kind: 'factories', workflow }, newTab); }, { kind: 'factories', workflow })}>
    <ChevronLeft size={14} aria-hidden />Workflow runs</a>;
}

function RunShell({ run, workflow, owner }: { run: Run; workflow: WorkflowSummary; owner: { id: string; name: string; builtIn: boolean } }) {
  const { title, line } = useRunHeading(run);
  const runsOn = useMachineName(run.machine);
  const ref = runReference(run);
  const selection = useStageSelection(run);
  const header = <>
    <div className="wf-context">
      <BackToRuns workflow={workflow.id} />
      <span><Monitor size={14} aria-hidden />Runs on {runsOn}</span>
    </div>
    <PageHeader title={title} line={line} actions={<RunControls run={run} />} />
  </>;
  return <Floor className="workflow-page run-page" factory={owner} section="workflows" parent={{ label: workflow.def.name, view: { kind: 'factories', workflow: workflow.id } }}
    crumb={ref ? `Run ${ref}` : 'Run'} title={title} header={header} lower={<StageSplit key={run.id} run={run} selection={selection} />}>
    <RunFloor key={run.id} run={run} workflow={workflow} factory={owner} selection={selection} />
  </Floor>;
}

export function WorkflowPage({ id, tab, stage, run, chat }: WorkflowPageProps) {
  const workflow = useWorkflow(id);
  const loaded = useWorkflowsLoaded();
  if (!workflow) return <Floor factory={null} crumb="Workflow" title="Workflow"><p className="note">{loaded ? 'This workflow no longer exists.' : 'Loading the workflow…'}</p></Floor>;
  if (stage) return <StageView workflow={workflow} stageId={stage} />;
  if (run) return <RunView workflow={workflow} runId={run} chat={chat} />;
  return <WorkflowTabs key={`${workflow.id}:${workflow.version}:${tab ?? 'runs'}`} workflow={workflow} tab={tab} />;
}
