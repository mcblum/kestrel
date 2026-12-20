// Starting a workflow by hand and moving a run (design/factories-studio 31, 32), and the project and workflow choices they
// and an arrival's answer share. (Change <factory> is ChangeFactory.tsx.) The choices are the factory's own projects and workflows, a workflow for one project only there, as the
// server's `routeChoice` allows them.
import { useMemo } from 'react';
import { checkAnswers, unanswered, type AnswerValue } from '@kestrel/agent-contract/shared/workflow-fields';
import { firstMissing, missingWords, nextStageOf } from '@kestrel/server/workflow-gates';
import { AskField } from '../components/WorkflowAskCard.tsx';
import { answersOf, firstDraft } from '../components/gateDraft.ts';
import { clearAskDraft, useAskDraft } from '../components/askDrafts.ts';
import '../styles/workflow-ask.css';
import type { FactorySummary, FactoryWhole } from '@kestrel/server/factories';
import { useApp } from '../store.ts';
import { openView } from '../route.ts';
import { useAgents, useRoles, useScopes } from './agentsData.ts';
import { moveRun, startByHand, useFactories, useFactoryWhole } from './factoryData.ts';
import { routeWorkflows } from './floorModel.ts';
import { firstStageOf } from './firstStage.ts';
import { FirstStageStrip, InitialPrompt } from './RunStartParts.tsx';
import { useRunTitle } from './runTitles.ts';
import { useRemembered } from './remembered.ts';
import { useWorkflows } from './workflowsData.ts';

export interface RouteChoices {
  projects: { key: string; name: string }[];
  workflowsFor: (project: string) => { id: string; name: string }[];
}

export function useChoices(whole: FactoryWhole | null): RouteChoices {
  const workflows = useWorkflows();
  const here = useApp(s => s.jobComputerHere);
  const name = useApp(s => s.jobComputers.find(c => c.id === here)?.name);
  return useMemo(() => {
    const projects = (whole?.projectRows ?? []).map((p) => ({ key: p.key, name: p.name ?? p.key }));
    const list = whole ? routeWorkflows(workflows, whole.id, here, name) : [];
    return { projects, workflowsFor: (project) => list.filter((w) => w.project === 'all' || w.project === project).map((w) => ({ id: w.id, name: w.name })) };
  }, [whole, workflows, here, name]);
}

export function Choices({ choices, project, setProject, workflow, setWorkflow }: { choices: RouteChoices; project: string; setProject: (v: string) => void; workflow: string; setWorkflow: (v: string) => void }) {
  const valid = choices.workflowsFor(project);
  return <div className="choices">
    <label>Project<select aria-label="Project" value={project} onChange={(e) => setProject(e.target.value)}>{choices.projects.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}</select></label>
    <label>Workflow<select aria-label="Workflow" disabled={!valid.length} value={workflow} onChange={(e) => setWorkflow(e.target.value)}>
      {valid.length ? valid.map((w) => <option key={w.id} value={w.id}>{w.name}</option>) : <option value="">No workflow available here</option>}
    </select></label>
  </div>;
}

export function RouteForm({ f, mode, runId, workflowId }: { f: FactorySummary; mode: 'start' | 'move'; runId: string | null; workflowId?: string }) {
  const whole = useFactoryWhole(f.id);
  const choices = useChoices(whole);
  const run = useApp((s) => (runId ? s.workflows?.runs.find((r) => r.id === runId) : undefined));
  const scopes = useScopes();
  const key = mode === 'move' ? `move.${runId}` : `start.${f.id}${workflowId ? `.${workflowId}` : ''}`;
  const runKey = run?.project ? scopes.find((p) => p.projectId === run.project)?.keys.find((k) => f.projects.includes(k)) : undefined;
  const [project, setProject] = useRemembered(`${key}.project`, '');
  const titleOf = useRunTitle();
  const [workflow, setWorkflow] = useRemembered(`${key}.workflow`, workflowId ?? '');
  const [text, setText] = useRemembered(`${key}.text`, '');
  const workflows = useWorkflows();
  const p = project || runKey || choices.projects.find(({ key }) => choices.workflowsFor(key).some((choice) => choice.id === workflowId))?.key || choices.projects[0]?.key || '';
  const valid = choices.workflowsFor(p);
  const w = valid.some((x) => x.id === workflow) ? workflow : (run && valid.some((x) => x.id === run.workflow.id) ? run.workflow.id : valid[0]?.id ?? '');
  const def = workflows.find((x) => x.id === w)?.def;
  const optionsId = `workflow-start:${f.id}:${w}`;
  const optionDraft = useAskDraft(optionsId, useMemo(() => firstDraft(def?.options ?? [], undefined), [def]));
  const roles = useRoles();
  const agents = useAgents();
  const factories = useFactories();
  const computers = useApp((s) => s.jobComputers);
  const here = useApp((s) => s.jobComputerHere);
  if (mode === 'move' && !run) return <p className="note">This run is not on this computer, or it is over.</p>;
  // Opening Start on a specific workflow must never silently substitute another workflow.
  if (whole && workflowId && !choices.projects.some(({ key }) => choices.workflowsFor(key).some(w => w.id === workflowId))) {
    const target = workflows.find(w => w.id === workflowId);
    return <p className="note">{target?.def.on.length ? `${target.def.name} runs on ${target.def.on.join(', ')}. Open it on one of those computers.` : 'This workflow is unavailable here.'}</p>;
  }
  const request = mode === 'move' && run ? titleOf(run) : text;
  const fields = def?.options ?? [];
  const answers = answersOf(fields, optionDraft.values);
  const blocked = unanswered(fields, answers).length > 0 || !checkAnswers(fields, answers, 'The options').ok;
  const next = def ? nextStageOf({ def, options: {}, answers: {}, route: null, startWait: null }, { options: true, stage: '' }, answers as Record<string, AnswerValue>) : null;
  const missing = firstMissing(fields, answers);
  const apply = async () => {
    if (mode === 'move' && run) {
      const moved = await moveRun(f.id, run.id, { project: p, workflow: w });
      if (moved) openView({ kind: 'factories', factory: f.id, section: 'runs' });
      return;
    }
    const started = await startByHand(f.id, { project: p, workflow: w, text: text.trim(), ...(fields.length ? { options: answersOf(fields, optionDraft.values) } : {}) });
    if (!started) return;
    setText('');
    clearAskDraft(optionsId);
    openView(started.runs[0] ? { kind: 'factories', workflow: w, run: started.runs[0] } : { kind: 'factories', factory: f.id, section: 'runs' });
  };
  if (mode === 'move') return <section className="reading form">
    <label>Request<input value={request} disabled onChange={(e) => setText(e.target.value)} /></label>
    <Choices choices={choices} project={p} setProject={setProject} workflow={w} setWorkflow={setWorkflow} />
    <p>Resume at the first stage of the selected workflow.</p>
    <button type="button" className="primary-button small" disabled={!request.trim() || !p || !w} onClick={() => void apply()}>Move run</button>
  </section>;
  // Starting by hand, as Design drew it (design/workflow-start; Matt, "Looks right", 2026-12-17): the project and
  // workflow, the folded Initial prompt, the workflow's declared options, and one strip naming the first stage with Start
  // run. The prompt is optional (Matt, 2026-12-17): a workflow whose first stage is a command needs none, and the server
  // starts a run with no text.
  const first = def && next ? firstStageOf(def, next, { roles, agents, workflows, factories, computers, here }) : null;
  return <section className="reading form run-start">
    <Choices choices={choices} project={p} setProject={setProject} workflow={w} setWorkflow={setWorkflow} />
    <InitialPrompt formKey={key} text={text} setText={setText} />
    {fields.length > 0 && <h3>Run options</h3>}
    {fields.map((field) => <AskField key={field.id} field={field} value={optionDraft.values[field.id]} busy={false} onChange={(value) => optionDraft.set({ ...optionDraft.values, [field.id]: value })} />)}
    {def && <FirstStageStrip stage={first} missing={missing && missing.kind === 'choice' ? missingWords(missing) : null} disabled={!p || !w || blocked} onStart={() => void apply()} />}
  </section>;
}
