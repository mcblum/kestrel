// A stage opened (design/factory-flow, "stage"): its instructions, its ways out with their conditions, the runs at it
// now; and beside them who does it (the agent `whoDoes` picks for the role in the workflow's project, which opens its
// page; the preset Who does what gives the role when no agent fills it), its retries, its time limit, its session, where
// it runs, and its last 30 days.
import { memo } from 'react';
import type { AccountAgent } from '@kestrel/agent-contract/factories';
import { whoDoes } from '@kestrel/agent-contract/factories';
import type { WorkflowSummary } from '@kestrel/factories';
import { END, isSessionStage, type WorkflowStage } from '@kestrel/agent-contract/workflows';
import { flowStatus, stageFacts } from '@kestrel/factories';
import type { Run } from '@kestrel/agent-contract/workflows';
import { kindOf, presetRoleOf, type RoleDef } from '@kestrel/agent-contract/core';
import type { WhoDoesWhat } from '@kestrel/agent-contract';
import { opener, openView } from '../route.ts';
import { useWhoDoesWhat } from '../whoDoesWhat.ts';
import { useAccountComputers } from './workflowsData.ts';
import { useAgents, useRoles } from './agentsData.ts';
import { useRunTitle } from './runTitles.ts';
import { useFactoryWork } from './workflowPageData.ts';
import { FlowStatusMark } from './FlowAtoms.tsx';
import { runsOn } from './FlowTab.tsx';
import { StageSteps } from './StageSteps.tsx';
import { actionLabel } from '@kestrel/code-review';

/** Who runs a session stage: the agent (with its id, for its page), else the preset its role's kind is given; null for any other stage. */
export function runnerOf(stage: Pick<WorkflowStage, 'does'>, project: string, agents: readonly AccountAgent[], roles: readonly RoleDef[], who: WhoDoesWhat, factory: string | null = null): { agent: AccountAgent } | { preset: string } | null {
  const does = stage.does;
  if ('agent' in does) {
    const agent = agents.find((a) => a.id === does.agent);
    return agent ? { agent } : { preset: does.agent };
  }
  if (!('role' in does)) return null;
  const agent = whoDoes(does.role, project === 'all' ? [] : [project], factory, agents);
  if (agent) return { agent };
  const kind = kindOf(does.role, roles);
  const presetRole = kind ? presetRoleOf(kind) : null;
  const presetId = presetRole ? who.roles[presetRole] : null;
  return { preset: who.presets.find((p) => p.id === presetId)?.name ?? 'The caller’s own agent' };
}

const Here = memo(function Here({ run, workflowId }: { run: Run; workflowId: string }) {
  const title = useRunTitle()(run);
  return <div className="ff-entry"><button type="button" {...opener((newTab) => openView({ kind: 'factories', workflow: workflowId, run: run.id }, newTab))}>{title} ↗</button><FlowStatusMark status={flowStatus(run)} /></div>;
});

export function StagePage({ workflow, stageId }: { workflow: WorkflowSummary; stageId: string }) {
  const stage = workflow.def.stages[stageId]!;
  const agents = useAgents();
  const roles = useRoles();
  const who = useWhoDoesWhat();
  const computers = useAccountComputers();
  const work = useFactoryWork(workflow.id);
  const here = work.byStage[stageId] ?? [];
  const runner = runnerOf(stage, workflow.def.project, agents, roles, who, workflow.factory ?? null);
  const openStage = (id: string) => openView({ kind: 'factories', workflow: workflow.id, stage: id });
  const instructions = 'command' in stage.does ? stage.does.command : 'action' in stage.does ? `Kestrel carries out "${actionLabel(stage.does.action)}" on the run's branch, as the pull request workflow does.` : stage.prompt;
  const session = !isSessionStage(stage) ? '—' : stage.same ? `Continue ${workflow.def.stages[stage.same]?.name ?? stage.same} on return` : 'New session';
  const runBy = runner === null ? (('gate' in stage.does) ? 'You' : 'Kestrel')
    : 'agent' in runner ? <button type="button" {...opener((newTab) => openView({ kind: 'factories', agent: runner.agent.id }, newTab))}>{runner.agent.def.name} ↗</button>
    : runner.preset;
  const facts = stageFacts(workflow.def, stageId);
  const execution: [string, React.ReactNode][] = [['Run by', runBy], ['Retries', stage.retries], ['Time limit', `${stage.timeoutMinutes} min`], ['Session', session], ['Computer', runsOn(workflow.def.on, computers)]];
  return <div className="ff-detailgrid">
    <section>
      <h2>Stage instructions</h2><p className="instruction-paper">{instructions}</p>
      <h2>Ways out</h2>
      {stage.to.map((t, i) => <div className="ff-entry" key={i}><span>{t.when || (t.on === 'fail' ? 'On failure.' : 'On success.')}{facts.ways[i] && <small> {facts.ways[i]}</small>}</span>
        {t.stage === END ? <b>Finish</b> : <button type="button" onClick={() => openStage(t.stage)}>→ {workflow.def.stages[t.stage]?.name ?? t.stage}</button>}</div>)}
      {facts.outputs.length > 0 && <><h2>Hands over</h2>{facts.outputs.map((o) => <div className="ff-entry" key={o.ref}><code>{o.ref}</code><span>{o.takes}</span></div>)}</>}
      {facts.env.length > 0 && <><h2>Environment</h2>{facts.env.map((e) => <div className="ff-entry" key={e.name}><code>{e.name}</code><span>{e.text}</span></div>)}</>}
      {facts.after.length > 0 && <><h2>After</h2><StageSteps steps={facts.after} says /></>}
      <h2>Runs here</h2>
      {here.map((w) => <Here key={w.id} run={w} workflowId={workflow.id} />)}
      {here.length === 0 && <p>No runs at this stage.</p>}
    </section>
    <aside>
      <h2>Execution</h2>
      {execution.map(([k, v]) => <div className="ff-entry" key={k}><small>{k}</small>{v}</div>)}
      <h2>Last 30 days</h2>
      <div className="ff-entry"><small>waits</small><b>{workflow.lately.waits[stageId] ?? 0}</b></div>
      <div className="ff-entry"><small>failed attempts</small><b>{workflow.lately.failures[stageId] ?? 0}</b></div>
    </aside>
  </div>;
}
