// A workflow's own page (`#/factories/w/<id>`; docs/designs/factories.md sections 9, 15 and 16, drawn in
// design/factories-studio 16, 17 and the run pages): inside its factory's shell, Stage flow or Definition & versions, with
// Change this workflow; a stage opened (`…/stages/<id>`) or one run followed through (`…/runs/<id>`, RunFloor.tsx). A
// run another computer runs is read here, and the page says where it is controlled.
import { useCallback, useEffect } from 'react';
import { Monitor, ArrowUpRight, Play } from 'lucide-react';
import { NEST_ID, NEST_NAME } from '@kestrel/server/factory-ids';
import type { WorkflowSummary } from '@kestrel/server/workflows';
import type { Run } from '@kestrel/server/workflow-run';
import { BUILT_IN_REFUSAL } from '@kestrel/server/pr-workflow-definition';
import { openView } from '../route.ts';
import { useRoles, useScopes } from './agentsData.ts';
import { isHere, openChangeWorkflow, stageIcon, useWorkflowsLoaded, useWorkflow, useFactoryWork, useMachineHere, useMachineName, useRun } from './workflowPageData.ts';
import { DefinitionTab } from './DefinitionTab.tsx';
import { BackLink, StageKindIcon } from './FlowAtoms.tsx';
import { useFactory } from './factoryData.ts';
import { Floor, To } from './Floor.tsx';
import { RunFloor, useRunHeading } from './RunFloor.tsx';
import { SaveBar } from '../components/SaveBar.tsx';
import { FlowTab } from './FlowTab.tsx';
import { StagePage } from './StagePage.tsx';
import { useRemembered } from './remembered.ts';
import { focusWorkflowProblem, useWorkflowDraft } from './useWorkflowDraft.ts';
import './workflow-editor.css';
import './factories.css';
import './factory-flow.css';

export interface WorkflowPageProps {
  id: string;
  tab?: 'definition';
  stage?: string;
  run?: string;
}


/** The factory a workflow belongs to, for the shell its pages are drawn in. */
function useOwner(workflow: { factory: string } | undefined): { id: string; name: string; builtIn: boolean } {
  const f = useFactory(workflow?.factory ?? NEST_ID);
  return f ? { id: f.id, name: f.name, builtIn: f.builtIn === true } : { id: NEST_ID, name: NEST_NAME, builtIn: true };
}

/** "Its runs are on Worker 02. You can read them here. Open Kestrel on Worker 02 to control them." */
function Elsewhere({ machines }: { machines: readonly string[] }) {
  const first = useMachineName(machines[0] ?? '');
  if (machines.length === 0) return null;
  const where = machines.length === 1 ? first : 'other computers of the account';
  return <p className="ff-notice"><Monitor size={16} aria-hidden />Its runs are on {where}. You can read them here. Open Kestrel on {machines.length === 1 ? first : 'the computer each runs on'} to control them.</p>;
}

/** The computers other than this one that run open runs of the workflow. */
function useElsewhere(workflowId: string): string[] {
  const here = useMachineHere();
  const work = useFactoryWork(workflowId);
  return [...new Set(work.open.filter((w) => !isHere(w, here)).map((w) => w.machine))].sort();
}

/** "Workflow definition · <project>", or the factory's name when it serves every project of it. */
function scopeLine(f: WorkflowSummary, scopes: ReturnType<typeof useScopes>, factory: string): string {
  const project = f.def.project === 'all' ? factory : (scopes.find((p) => p.keys.includes(f.def.project))?.name ?? f.def.project);
  return `${f.builtIn ? 'Built-in workflow' : 'Workflow definition'} · ${project}`;
}

function WorkflowTabs({ workflow, tab: initialTab }: { workflow: WorkflowSummary; tab?: 'definition' }) {
  const scopes = useScopes();
  const elsewhere = useElsewhere(workflow.id);
  const owner = useOwner(workflow);
  const [tab, setTab] = useRemembered(`workflow.${workflow.id}.tab`, initialTab ?? 'flow');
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
  const tabs = [{ key: 'flow', label: 'Stage flow' }, { key: 'definition', label: 'Definition & versions' }];
  const change = !workflow.builtIn && <button type="button" className="secondary-button small" onClick={() => openChangeWorkflow(workflow)}>Ask an agent<ArrowUpRight aria-hidden /></button>;
  return <Floor className="workflow-page" factory={owner} section="workflows" crumb={workflow.def.name} eyebrow={`${owner.name} factory / workflow`} title={workflow.def.name} line={`Version ${workflow.version} · ${Object.keys(workflow.def.stages).length} stages · ${scopeLine(workflow, scopes, owner.name)}`} actions={<>{change}{!workflow.builtIn && !owner.builtIn && <To className="primary-button small" view={{ kind: 'factories', factory: owner.id, section: 'start', item: workflow.id }}><Play aria-hidden />Start workflow</To>}</>}>
    <Elsewhere machines={elsewhere} />
    {workflow.def.quiet && <p className="note">Successful runs finish quietly.</p>}
    <nav className="detail-tabs" aria-label="Workflow sections">{tabs.map((t) => <button type="button" key={t.label} aria-current={tab === t.key ? 'page' : undefined}
      onClick={() => setTab(t.key)}>{t.label}</button>)}</nav>
    {workflow.builtIn && <p className="note">{BUILT_IN_REFUSAL}</p>}
    <span className="draft-anchor" ref={draft.anchor} />
    {draft.error && !localProblem && <p className="wf-error" role="alert" tabIndex={-1}>{draft.error.problem}</p>}
    <div className="factory-flow workflow-editor" inert={draft.saving}>{tab === 'definition'
      ? <DefinitionTab workflow={workflow} raw={draft.raw} setRaw={draft.setRaw} />
      : <FlowTab workflow={workflow} def={draft.editable} set={draft.set} opened={opened} toggle={toggle}
        problem={draft.error?.problem} field={draft.error?.path} locked={draft.locked} />}</div>
    {!workflow.builtIn && <SaveBar watch={tab} sticky status={`Draft for version ${workflow.version + 1}. Runs under way stay on their versions.`} />}
  </Floor>;
}

function StageView({ workflow, stageId }: { workflow: WorkflowSummary; stageId: string }) {
  const roles = useRoles();
  const stage = workflow.def.stages[stageId];
  const ids = Object.keys(workflow.def.stages);
  const owner = useOwner(workflow);
  const back = () => openView({ kind: 'factories', workflow: workflow.id });
  return <Floor factory={owner} section="workflows" crumb={stage?.name ?? 'Stage'} eyebrow={`${owner.name} factory / ${workflow.def.name}`} title={stage?.name ?? 'Stage'}
    line={stage ? `Stage ${ids.indexOf(stageId) + 1} of ${ids.length} · ${workflow.def.name} v${workflow.version}` : null}>
    <div className="factory-flow">
      <BackLink label="Stage flow" open={back} />
      {stage ? <><StageKindIcon icon={stageIcon(stage, roles)} size={20} /><StagePage workflow={workflow} stageId={stageId} /></>
        : <p className="ff-gone">Version {workflow.version} of {workflow.def.name} has no stage "{stageId}".</p>}
    </div>
  </Floor>;
}

function RunView({ workflow, runId }: { workflow: WorkflowSummary; runId: string }) {
  const run = useRun(runId);
  const owner = useOwner(workflow);
  if (!run) return <Floor factory={owner} section="runs" crumb="Run" eyebrow={`${owner.name} factory / run`} title="Run"><p className="note">This run is not held here any more.</p></Floor>;
  return <RunShell run={run} workflow={workflow} owner={owner} />;
}

function RunShell({ run, workflow, owner }: { run: Run; workflow: WorkflowSummary; owner: { id: string; name: string; builtIn: boolean } }) {
  const { title, line } = useRunHeading(run);
  return <Floor factory={owner} section="runs" crumb={title} eyebrow={`${owner.name} factory / run`} title={title} line={line}>
    <RunFloor run={run} workflow={workflow} factory={owner} />
  </Floor>;
}

export function WorkflowPage({ id, tab, stage, run }: WorkflowPageProps) {
  const workflow = useWorkflow(id);
  const loaded = useWorkflowsLoaded();
  if (!workflow) return <Floor factory={null} crumb="Workflow" eyebrow="Factories" title="Workflow"><p className="note">{loaded ? 'This workflow no longer exists.' : 'Loading the workflow…'}</p></Floor>;
  if (stage) return <StageView workflow={workflow} stageId={stage} />;
  if (run) return <RunView workflow={workflow} runId={run} />;
  return <WorkflowTabs key={`${workflow.id}:${workflow.version}:${tab ?? "flow"}`} workflow={workflow} tab={tab} />;
}
