import { COMMAND_INPUT_HELP, END, fieldScopeOf, isSessionStage, WAY_OUTCOMES, WORKFLOW_ACTIONS, type Workflow, type WorkflowStage } from '@kestrel/server/workflow';
import { actionLabel } from '@kestrel/server/request-actions';
import { NEST_ID } from '@kestrel/server/factory-ids';
import { inboundWays } from './workflowEdits.ts';
import { askDialog } from '../components/askDialog.ts';
import { useAgents, useRoles } from './agentsData.ts';
import { useFactories } from './factoryData.ts';
import { useWorkflows } from './workflowsData.ts';
import { AnswerEditor, Check, ConditionEditor, Fields, Input, Pick, type Choice } from './WorkflowFields.tsx';
import type { WorkflowSummary } from '@kestrel/server/workflows';

export function WorkflowStageEditor({ workflow, def, id, update, remove }: {
  workflow: WorkflowSummary; def: Workflow; id: string; update: (stage: WorkflowStage) => void;
  remove: () => void;
}) {
  const stage = def.stages[id]!;
  const roles = useRoles();
  const agents = useAgents().filter(agent => agent.def.factory === workflow.factory);
  const workflows = useWorkflows().filter(target => target.factory === workflow.factory && target.id !== workflow.id && !target.builtIn);
  const factories = useFactories().filter(target => target.id !== workflow.factory && target.id !== NEST_ID);
  const targets: Choice[] = Object.entries(def.stages).map(([key, value]) => [key, value.name]);
  const does = stage.does;
  const scope = fieldScopeOf(def);
  const earlier = new Map([...scope].filter(([ref]) => !ref.startsWith(`${id}.`)));
  const patch = (change: Partial<WorkflowStage>) => update({ ...stage, ...change });
  const from = inboundWays(def, id);
  const removeStage = async () => {
    const impact = from.length ? ` ${from.join(', ')} lead here. Their ways remain in the draft and must be retargeted before saving.` : '';
    const start = def.start === id ? ' Choose another start stage before saving.' : '';
    if (await askDialog(`Remove ${stage.name}?${impact}${start}`, 'Remove stage')) remove();
  };
  return <div className="wf-form">
    <Input label="Stage name" path="name" value={stage.name} set={name => patch({ name })} />
    {('role' in does || 'agent' in does) && <div className="wf-fields">
      <Pick label="Run as" value={'role' in does ? 'role' : 'agent'} choices={[[ 'role', 'Role' ], [ 'agent', 'Named agent' ]]} set={kind =>
        patch({ does: kind === 'role' ? { role: roles[0]?.id ?? '' } : { agent: agents[0]?.id ?? '' } })} />
      {'role' in does ? <Pick label="Role" path="does.role" value={does.role} choices={roles.map(role => [role.id, role.name])} set={role => patch({ does: { role } })} />
        : <Pick label="Named agent" path="does.agent" value={does.agent} choices={agents.map(agent => [agent.id, agent.def.name])} set={agent => patch({ does: { agent } })} />}
    </div>}
    {'command' in does && <div><Input label="Shell command" path="does.command" multiline value={does.command} set={command => patch({ does: { command } })} />
      <p className="settings-help">{COMMAND_INPUT_HELP}</p></div>}
    {'action' in does && <Pick label="Request action" path="does.action" value={does.action} choices={WORKFLOW_ACTIONS.map(action => [action, actionLabel(action)])}
      set={action => patch({ does: { action: action as typeof does.action } })} />}
    {('workflow' in does || 'factory' in does) && <div className="wf-fields">
      {'workflow' in does ? <>
        <Pick label="Workflow" path="does.workflow" value={does.workflow} choices={workflows.map(target => [target.id, target.def.name])} set={target => patch({ does: { ...does, workflow: target, options: undefined } })} />
        {workflows.find(target => target.id === does.workflow)?.def.options?.map(field => <AnswerEditor key={field.id} field={field} value={does.options?.[field.id]}
          set={answer => {
            const options = { ...does.options };
            if (answer === undefined) delete options[field.id];
            else options[field.id] = answer;
            patch({ does: { ...does, options } });
          }} />)}
      </> : <Pick label="Factory" path="does.factory" value={does.factory} choices={factories.map(target => [target.id, target.name])} set={factory => patch({ does: { ...does, factory, project: undefined } })} />}
      <Input label="Project (optional)" path="does.project" value={does.project ?? ''} set={project => patch({ does: { ...does, project: project || undefined } })} />
      <Check label="Wait for the outcome" value={does.waits} set={waits => patch({ does: { ...does, waits } })} />
    </div>}
    <Input label={'gate' in does ? 'Question' : 'Prompt'} path="prompt" multiline value={stage.prompt} set={prompt => patch({ prompt })} />
    <div className="wf-section"><strong>{'gate' in does ? 'Choices' : 'Ways out'}</strong>
      <button type="button" className="secondary-button small" onClick={() => patch({ to: [...stage.to, { when: 'Continue', stage: END }] })}>Add way</button></div>
    {stage.to.map((way, index) => {
      const change = (next: typeof way) => patch({ to: stage.to.map((current, i) => i === index ? next : current) });
      return <div className="wf-fields" key={index}>
        {!('gate' in does) && <Pick label="Outcome" path={`to[${index}].on`} value={way.on ?? ''} choices={[[ '', 'Default' ], ...WAY_OUTCOMES.map(outcome => [outcome, outcome === 'pass' ? 'Pass' : 'Fail'] as const)]} set={on => change({ ...way, on: (on || undefined) as typeof way.on, if: on === 'fail' ? undefined : way.if })} />}
        <Input label="When" path={`to[${index}].when`} value={way.when} set={when => change({ ...way, when })} />
        <Pick label="Go to" path={`to[${index}].stage`} value={way.stage} choices={[...targets, [END, 'Finish']]} set={stage => change({ ...way, stage })} />
        <button type="button" className="secondary-button small" onClick={() => patch({ to: stage.to.filter((_, i) => index !== i) })}>Remove way</button>
        {way.on !== 'fail' && <ConditionEditor label="Way condition" path={`to[${index}].if`} value={way.if} scope={isSessionStage(stage) ? earlier : scope} set={condition => change({ ...way, if: condition })} />}
      </div>;
    })}
    {'gate' in does && <details><summary data-workflow-field="form">Gate form</summary><Fields fields={stage.form ?? []} set={form => patch({ form: form.length ? form : undefined })} /></details>}
    <ConditionEditor label="Stage condition" path="only" value={stage.only} scope={earlier} set={only => patch({ only })} />
    <details><summary>Stage settings · {stage.retries} retries · {stage.timeoutMinutes} min</summary>
      <div className="wf-fields">
        <Input label="Retries" path="retries" value={String(stage.retries)} set={value => patch({ retries: Number(value) })} />
        <Input label="Time limit (minutes)" path="timeoutMinutes" value={String(stage.timeoutMinutes)} set={value => patch({ timeoutMinutes: Number(value) })} />
        {isSessionStage(stage) && <>
          <Pick label="Continue session from" path="same" value={stage.same ?? ''} choices={[[ '', 'New session' ], ...targets.filter(([key]) => key !== id && isSessionStage(def.stages[key]!))]} set={same => patch({ same: same || null })} />
          <Check label="Read-only session" value={!!stage.readOnly} set={readOnly => patch({ readOnly: readOnly || undefined })} />
        </>}
        <Pick label="Part of" path="partOf" value={stage.partOf ?? ''} choices={[[ '', 'Separate stage' ], ...targets.filter(([key]) => key !== id)]} set={partOf => patch({ partOf: partOf || undefined })} />
      </div>
    </details>
    <button type="button" className="secondary-button" onClick={() => void removeStage()}>Remove stage</button>
  </div>;
}
