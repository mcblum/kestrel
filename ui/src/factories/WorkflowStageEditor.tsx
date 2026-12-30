import { COMMAND_INPUT_HELP, conditionWords, END, fieldScopeOf, isSessionStage, outputRefs, refsOf, retargetWay, routedByOutputs, WAY_OUTCOMES, WORKFLOW_ACTIONS, type FieldScope, type Workflow, type WorkflowStage } from '@kestrel/agent-contract/workflows';
import { actionLabel } from '@kestrel/code-review';
import { NEST_ID } from '@kestrel/agent-contract/factories';
import { kindOf } from '@kestrel/agent-contract/core';
import { AfterEditor } from './AfterEditor.tsx';
import { inboundWays, readersOf } from './workflowEdits.ts';
import { askDialog } from '../components/askDialog.ts';
import { useAgents, useRoles } from './agentsData.ts';
import { useFactories } from './factoryData.ts';
import { useWorkflows } from './workflowsData.ts';
import { AnswerEditor, Check, ConditionEditor, Fields, Input, Pick, type Choice } from './WorkflowFields.tsx';
import { StepFields } from './StepFields.tsx';
import { stepSendsPrompt } from '@kestrel/agent-contract/workflows';
import { stageFacts, type WorkflowSummary } from '@kestrel/factories';
import { useVaultInventory } from '../data/vault.ts';
import { StageSecrets } from './StageSecrets.tsx';
import { isSecretsPath, secretRowsOf, withSecretRows } from './stageSecrets.ts';
import { RUNS_ON_LABEL, stagePresetChoices, withStagePreset } from './stagePreset.ts';
import { useWhoDoesWhat } from '../whoDoesWhat.ts';

type Way = WorkflowStage['to'][number];

/** What a way out's condition says, in the words of its outcome and destination (design/workflow-editor, "Route condition revision"). */
export function routeHelp(way: Way, destination: string, gate: boolean, conditional: boolean, routed = false): string {
  // The stage's own values pick the way, so nobody else does.
  if (routed && way.on !== 'fail') return conditional ? `Kestrel takes the first route that matches the values this stage hands over. This one goes to ${destination}.` : `If no earlier route matches, it goes to ${destination}.`;
  const lead = gate ? 'When someone makes this choice' : way.on === 'pass' ? 'When the stage passes' : 'When the stage reports this way';
  return conditional
    ? `${lead}, the workflow can go to ${destination} only if this condition is met.`
    : `${lead}, it goes to ${destination}. Add a condition to offer this way only for certain earlier answers.`;
}

/**
 * What a failure way's place among the others means (workflow-stage-actions design, 6.6): Kestrel takes the first one that
 * matches, and the last is where every other failure goes, so it takes no condition. `own`: the values its condition
 * reads of the stage itself, which a failed stage does not hand over; the condition stays until the person changes it.
 */
export function failureHelp(way: Way, destination: string, last: boolean, own: readonly string[]): { strong?: string; text: string } {
  if (own.length > 0) return { text: `This condition reads ${own.join(' and ')}, which this stage hands over only when it passes. Choose an earlier value, or remove the condition.` };
  if (last && way.if) return { text: 'The last failure route is where every other failure goes, so it takes no condition. Remove the condition, or add another way that fails.' };
  if (last) return { strong: 'Otherwise', text: `All other failures go to ${destination}.` };
  return { text: way.if ? 'Kestrel takes the first matching failure route. Only earlier values are available.' : 'Every failure takes this route, so the ones below are never used. Add a condition.' };
}

/** The values a stage hands over, edited as a gate's form is, with who reads each: renaming or removing one leaves those to be changed. */
function OutputsEditor({ def, id, stage, outputs, patch }: { def: Workflow; id: string; stage: WorkflowStage; outputs: { ref: string }[]; patch: (change: Partial<WorkflowStage>) => void }) {
  const example = <code>{outputs[0]?.ref ?? `${id}.field1`}</code>;
  const readers = outputs.flatMap(({ ref }) => {
    const names = readersOf(def, id, ref.slice(id.length + 1));
    return names.length ? [{ ref, names }] : [];
  });
  return <details className="wf-part"><summary data-workflow-field="outputs">Values to hand over{outputs.length > 0 && ` · ${outputs.length}`}</summary>
    <p className="settings-help">{'command' in stage.does ? <>The command writes these as JSON to the file named by <code>KESTREL_OUTPUT_FILE</code>.</> : 'The agent reports these values when it finishes.'} Use {example} in conditions and messages.</p>
    {readers.map(({ ref, names }) => <p className="settings-help" key={ref}><code>{ref}</code> is used by {names.join(', ')}. If you rename or remove it, change it there too.</p>)}
    <Fields fields={stage.outputs ?? []} set={fields => patch({ outputs: fields.length ? fields : undefined })} />
  </details>;
}

/** A command stage's Vault secrets, with the account's Vault keys (never a value) from the one inventory in the store. */
function CommandSecrets({ stage, update, refusal }: { stage: WorkflowStage; update: (stage: WorkflowStage) => void; refusal?: { problem: string; path: string } }) {
  const inventory = useVaultInventory().value;
  return <StageSecrets rows={secretRowsOf(stage)} set={rows => update(withSecretRows(stage, rows))} inventory={inventory} refusal={refusal} />;
}

/** A failure way's condition, over earlier values only, and what its place means. The last has none to add, and keeps showing one it has. */
function FailureRule({ way, index, earlier, change, help, last }: { way: Way; index: number; earlier: FieldScope; change: (way: Way) => void; help: ReturnType<typeof failureHelp>; last: boolean }) {
  return <div className="wf-way-rule">
    {(way.if || !last) && <ConditionEditor label={way.if ? `If ${conditionWords(way.if, earlier)}` : 'Route condition'} path={`to[${index}].if`} value={way.if} scope={earlier} set={condition => change({ ...way, if: condition })} />}
    <p className="settings-help">{help.strong && <><strong>{help.strong}</strong> · </>}{help.text}</p>
  </div>;
}

export function WorkflowStageEditor({ workflow, def, id, update, remove, problem, field }: {
  workflow: WorkflowSummary; def: Workflow; id: string; update: (stage: WorkflowStage) => void;
  remove: () => void;
  /** A refused save about this stage: its reason and the path from the stage (`secrets.PATH`). */
  problem?: string; field?: string;
}) {
  const stage = def.stages[id]!;
  const roles = useRoles();
  const who = useWhoDoesWhat();
  const agents = useAgents().filter(agent => agent.def.factory === workflow.factory);
  const workflows = useWorkflows().filter(target => target.factory === workflow.factory && target.id !== workflow.id && !target.builtIn);
  const factories = useFactories().filter(target => target.id !== workflow.factory && target.id !== NEST_ID);
  const targets: Choice[] = Object.entries(def.stages).map(([key, value]) => [key, value.name]);
  const does = stage.does;
  const scope = fieldScopeOf(def);
  const earlier = new Map([...scope].filter(([ref]) => !ref.startsWith(`${id}.`)));
  // What the stage hands over itself may choose its own way once it passes; nothing else of itself can.
  const own = new Set(outputRefs(id, stage));
  const wayScope = isSessionStage(stage) ? new Map([...scope].filter(([ref]) => earlier.has(ref) || own.has(ref))) : scope;
  const facts = stageFacts(def, id, scope);
  const routed = routedByOutputs(id, stage);
  const fails = stage.to.flatMap((way, i) => way.on === 'fail' ? [i] : []);
  // A verify stage reports claims and no values: only what it already has is shown, to be taken out.
  const handsOver = 'command' in does || (isSessionStage(stage) && !('role' in does && kindOf(does.role, roles) === 'verify')) || !!stage.outputs;
  const patch = (change: Partial<WorkflowStage>) => update({ ...stage, ...change });
  const from = inboundWays(def, id);
  const removeStage = async () => {
    const impact = from.length ? ` ${from.join(', ')} lead here. Their ways remain in the draft and must be retargeted before saving.` : '';
    const start = def.start === id ? ' Choose another start stage before saving.' : '';
    if (await askDialog(`Remove ${stage.name}?${impact}${start}`, 'Remove stage')) remove();
  };
  return <div className="wf-form">
    <Input label="Stage name" path="name" value={stage.name} set={name => patch({ name })} />
    <div className="wf-form wf-part"><strong>Work</strong>
    {('role' in does || 'agent' in does) && <div className="wf-fields">
      <Pick label="Run as" value={'role' in does ? 'role' : 'agent'} choices={[[ 'role', 'Role' ], [ 'agent', 'Named agent' ]]} set={kind =>
        patch({ does: kind === 'role' ? { role: roles[0]?.id ?? '' } : { agent: agents[0]?.id ?? '' } })} />
      {'role' in does ? <Pick label="Role" path="does.role" value={does.role} choices={roles.map(role => [role.id, role.name])} set={role => patch({ does: { role } })} />
        : <Pick label="Named agent" path="does.agent" value={does.agent} choices={agents.map(agent => [agent.id, agent.def.name])} set={agent => patch({ does: { agent } })} />}
      <Pick label={RUNS_ON_LABEL} path="preset" value={stage.preset ?? ''} choices={stagePresetChoices(who, stage)} set={preset => update(withStagePreset(stage, preset))} />
    </div>}
    {'command' in does && <div><Input label="Shell command" path="does.command" multiline value={does.command} set={command => patch({ does: { command } })} />
      <p className="settings-help">{COMMAND_INPUT_HELP}</p></div>}
    {'command' in does && <CommandSecrets stage={stage} update={update} refusal={problem && isSecretsPath(field) ? { problem, path: field! } : undefined} />}
    {'action' in does && <>
      <Pick label="Action" path="does.action" value={does.action} choices={WORKFLOW_ACTIONS.map(action => [action, actionLabel(action)])}
        set={action => patch({ does: { action: action as typeof does.action } })} />
      <StepFields does={does} set={next => patch({ does: next })} />
    </>}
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
 <Input label={'gate' in does ? 'Question' : 'action' in does && does.event === 'resolve' ? "Text for the run's history (may use {{ref}})" : 'action' in does && stepSendsPrompt(does.action) ? 'Text it sends (may use {{ref}})' : 'Prompt'} path="prompt" multiline value={stage.prompt} set={prompt => patch({ prompt })} />
    {facts.env.length > 0 && <div className="wf-routes"><strong>Environment</strong>
      {facts.env.map(entry => <div className="wf-route" key={entry.name}><code>{entry.name}</code><span>{entry.text}</span></div>)}</div>}
    </div>
    {handsOver && <OutputsEditor def={def} id={id} stage={stage} outputs={facts.outputs} patch={patch} />}
    <AfterEditor id={id} stage={stage} facts={facts.after} scope={scope} set={after => patch({ after })} field={field} problem={problem} />
    <div className="wf-section wf-part"><strong>{'gate' in does ? 'Choices' : 'Ways out'}</strong>
      <button type="button" className="secondary-button small" onClick={() => patch({ to: [...stage.to, { when: 'Continue', stage: END }] })}>Add way</button></div>
    {stage.to.map((way, index) => {
      const change = (next: typeof way) => patch({ to: stage.to.map((current, i) => i === index ? next : current) });
      const gate = 'gate' in does;
      const destination = way.stage === END ? 'Finish' : def.stages[way.stage]?.name ?? way.stage;
      return <div className={`wf-fields wf-way-row${gate ? ' gate' : ''}`} key={index}>
        {!gate && <Pick label="Outcome" path={`to[${index}].on`} value={way.on ?? ''} choices={[[ '', 'Default' ], ...WAY_OUTCOMES.map(outcome => [outcome, outcome === 'pass' ? 'Pass' : 'Fail'] as const)]} set={on => change({ ...way, on: (on || undefined) as typeof way.on })} />}
        <Input label="When" path={`to[${index}].when`} value={way.when} set={when => change({ ...way, when })} />
        <Pick label="Go to" path={`to[${index}].stage`} value={way.stage} choices={[...targets, [END, 'Finish']]} set={stage => change(retargetWay(way, stage))} />
        <button type="button" className="secondary-button small" onClick={() => patch({ to: stage.to.filter((_, i) => index !== i) })}>Remove way</button>
        {way.on !== 'fail' ? <div className="wf-way-rule">
          <ConditionEditor label={way.if ? `If ${conditionWords(way.if, wayScope)}` : 'Route condition (optional)'} path={`to[${index}].if`} value={way.if} scope={wayScope} set={condition => change({ ...way, if: condition })} />
          <p className="settings-help">{routeHelp(way, destination, gate, !!way.if, routed)}</p>
        </div> : (fails.length > 1 || way.if) && <FailureRule way={way} index={index} earlier={earlier} change={change}
          help={failureHelp(way, destination, index === fails.at(-1), way.if ? refsOf(way.if).filter(ref => own.has(ref)) : [])} last={index === fails.at(-1)} />}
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
