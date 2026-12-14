// Starting a workflow by hand and moving a run (design/factories-studio 31, 32), and the project and workflow choices they
// and an arrival's answer share. (Change <factory> is ChangeFactory.tsx.) The choices are the factory's own projects and workflows, a workflow for one project only there, as the
// server's `routeChoice` allows them.
import { useMemo } from 'react';
import { ArrowRight } from 'lucide-react';
import { checkAnswers, unanswered, type AnswerValue } from '@kestrel/server/workflow-fields';
import { firstMissing, missingWords, nextStageOf, stageNameOf } from '@kestrel/server/workflow-gates';
import { AskField, NextLine } from '../components/WorkflowAskCard.tsx';
import { answersOf, firstDraft } from '../components/gateDraft.ts';
import { clearAskDraft, useAskDraft } from '../components/askDrafts.ts';
import '../styles/workflow-ask.css';
import type { FactorySummary, FactoryWhole } from '@kestrel/server/factories';
import { useApp } from '../store.ts';
import { openView } from '../route.ts';
import { useScopes } from './agentsData.ts';
import { moveRun, startByHand, useFactoryWhole } from './factoryData.ts';
import { useRunTitle } from './runTitles.ts';
import { useRemembered } from './remembered.ts';
import { useWorkflows } from './workflowsData.ts';

export interface RouteChoices {
  projects: { key: string; name: string }[];
  workflowsFor: (project: string) => { id: string; name: string }[];
}

export function useChoices(whole: FactoryWhole | null): RouteChoices {
  return useMemo(() => {
    const projects = (whole?.projectRows ?? []).map((p) => ({ key: p.key, name: p.name ?? p.key }));
    const list = (whole?.workflowList ?? []).filter((w) => !w.builtIn);
    return { projects, workflowsFor: (project) => list.filter((w) => w.project === 'all' || w.project === project).map((w) => ({ id: w.id, name: w.name })) };
  }, [whole]);
}

export function Choices({ choices, project, setProject, workflow, setWorkflow }: { choices: RouteChoices; project: string; setProject: (v: string) => void; workflow: string; setWorkflow: (v: string) => void }) {
  return <div className="choices">
    <label>Project<select aria-label="Project" value={project} onChange={(e) => setProject(e.target.value)}>{choices.projects.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}</select></label>
    <label>Workflow<select aria-label="Workflow" value={workflow} onChange={(e) => setWorkflow(e.target.value)}>{choices.workflowsFor(project).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></label>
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
  if (mode === 'move' && !run) return <p className="note">This run is not on this computer, or it is over.</p>;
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
  // Starting by hand, as Design drew it (design/workflow-inputs, "Start"): the workflow, the work, its declared options
  // between the work and Start run, and where the run goes first.
  return <section className="reading form run-start">
    <Choices choices={choices} project={p} setProject={setProject} workflow={w} setWorkflow={setWorkflow} />
    {def && <h2>{def.name}</h2>}
    <label className="run-start-work"><b>Work to run</b><textarea value={text} rows={4} onChange={(e) => setText(e.target.value)} /></label>
    {fields.length > 0 && <h3>Run options</h3>}
    {fields.map((field) => <AskField key={field.id} field={field} value={optionDraft.values[field.id]} busy={false} onChange={(value) => optionDraft.set({ ...optionDraft.values, [field.id]: value })} />)}
    {def && (missing && missing.kind === 'choice' ? <div className="wa-next"><ArrowRight aria-hidden /> {missingWords(missing)}</div> : next && <NextLine to={stageNameOf(def, next)} />)}
    <div className="run-start-actions"><button type="button" className="primary-button" disabled={!text.trim() || !p || !w || blocked} onClick={() => void apply()}>Start run</button></div>
  </section>;
}
