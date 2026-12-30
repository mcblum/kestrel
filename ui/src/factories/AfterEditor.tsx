// The After section of the stage editor (design/workflow-steps, "notify"): the steps Kestrel carries out once the
// stage's work is over, in their order. Add a step starts with the commonest one, a message when the stage fails. A step
// folds into the row the Stage flow draws; opened, it is edited with the editor's own fields. All of it is one draft.
import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronRight, Plus } from 'lucide-react';
import {
  AFTER_DEFAULT_RETRIES, AFTER_RETRIES_MAX, AFTER_STEPS_MAX, stepDoes, stepIdOf, stepWhen, thisScope,
  type ActionDoes, type AfterOn, type AfterStep, type FieldScope, type WorkflowStage,
} from '@kestrel/agent-contract/workflows';
import { stepFactWords, type StepFact } from '@kestrel/factories';
import { Check, ConditionEditor, Input, Pick, type Choice } from './WorkflowFields.tsx';
import { StepFields } from './StepFields.tsx';
import { StepIcon } from './StageSteps.tsx';
import { reorderedSteps } from './workflowEdits.ts';

const ACTIONS: readonly Choice[] = [['notify', 'Notify'], ['store', 'Store'], ['followup', 'Update a followup']];
const WHEN: readonly Choice[] = [['pass', 'When the stage passes'], ['fail', 'When the stage fails'], ['always', 'Always, also when stopped']];
const RETRIES: readonly Choice[] = Array.from({ length: AFTER_RETRIES_MAX + 1 }, (_, n) => [String(n), String(n)]);

/** The step Add a step starts with: a message to Kestrel's own notifications when the stage fails. */
export const NEW_STEP: AfterStep = { action: 'notify', channel: 'Kestrel', text: '{{this.name}} failed: {{this.error}}', on: 'fail' };

/** A step made to do something else: when it runs and how stay, and what only its old action took goes. */
export function withAction(step: AfterStep, index: number, action: AfterStep['action']): AfterStep {
  if (action === step.action) return step;
  const { name, on, if: condition, required, retries } = step;
  const short = step.action === 'store' ? step.stepId : step.id;
  return {
    action,
    ...(action === 'notify' ? { channel: 'Kestrel', text: '' } : action === 'store' ? { collection: '', id: '{{this.key}}' } : { key: '', title: '' }),
    ...(short && short !== stepIdOf({ action }, index) ? (action === 'store' ? { stepId: short } : { id: short }) : {}),
    ...(name ? { name } : {}), ...(on ? { on } : {}), ...(condition ? { if: condition } : {}), ...(required ? { required } : {}), ...(retries !== undefined ? { retries } : {}),
  };
}

/** A step that runs at another time: only one that runs when the stage passed can fail it. */
export function withWhen(step: AfterStep, on: AfterOn): AfterStep {
  const { on: _on, required, ...rest } = step;
  return { ...rest, ...(on === 'pass' ? {} : { on }), ...(on === 'pass' && required ? { required } : {}) };
}

/** The step a refusal is about, by the path from its stage (`after[1].if`). */
export const refusedStep = (field: string | undefined): number | undefined => {
  const at = /^after\[(\d+)\]/.exec(field ?? '')?.[1];
  return at === undefined ? undefined : Number(at);
};

/** The scope of a step's condition, what its own stage came to first. */
function scopeOf(id: string, stage: WorkflowStage, index: number, all: FieldScope): FieldScope {
  const entries = [...thisScope(id, stage, index, all)];
  const own = ([ref]: readonly [string, unknown]) => ref.startsWith('this.');
  return new Map([...entries.filter(own), ...entries.filter((entry) => !own(entry))]);
}

function StepBody({ id, stage, index, scope, set, remove, done }: {
  id: string; stage: WorkflowStage; index: number; scope: FieldScope; set: (step: AfterStep) => void; remove: () => void; done: () => void;
}) {
  const step = stage.after![index]!;
  const path = `after[${index}]`;
  const when = stepWhen(step);
  const retries = step.retries ?? AFTER_DEFAULT_RETRIES;
  const store = step.action === 'store';
  const put = (change: { [K in keyof AfterStep]?: AfterStep[K] | undefined }) => {
    const next = { ...step, ...change } as Record<string, unknown>;
    for (const key of Object.keys(next)) if (next[key] === undefined || (next[key] === '' && key !== 'text')) delete next[key];
    set(next as unknown as AfterStep);
  };
  // What the step does is edited as a stage's own step is; what says when and how it runs stays.
  const does = (next: ActionDoes) => {
    const { text, stepId, name, on, if: condition, required, retries: tries } = step;
    const short = store ? {} : { id: step.id };
    const kept = { text, stepId, name, on, if: condition, required, retries: tries, ...short };
    set({ ...next, ...Object.fromEntries(Object.entries(kept).filter(([, value]) => value !== undefined)) } as AfterStep);
  };
  return <div className="wf-form wf-step-body">
    <StepFields does={stepDoes(step) as ActionDoes} set={does} path={path}
      lead={<Pick label="Step" path={`${path}.action`} value={step.action} choices={ACTIONS} set={(action) => set(withAction(step, index, action as AfterStep['action']))} />}
      after={<Pick label="When" path={`${path}.on`} value={when} choices={WHEN} set={(on) => set(withWhen(step, on as AfterOn))} />} />
    {step.action === 'notify' && <Input label={step.event === 'resolve' ? "Text for the run's history (may use {{ref}})" : 'Message (may use {{ref}})'} path={`${path}.text`} multiline value={step.text ?? ''} set={(text) => put({ text })} />}
    {when === 'pass' && <Check label="Required" value={!!step.required} set={(required) => put({ required: required || undefined })} />}
    <p className="settings-help">{step.required ? 'If this step fails, the stage fails. Its work is not run again.' : 'If this step fails, it is recorded and you are told. It won’t change the stage’s result.'}</p>
    <ConditionEditor label="Condition (optional)" path={`${path}.if`} value={step.if} scope={scopeOf(id, stage, index, scope)} set={(condition) => put({ if: condition })} />
    <details><summary>Step settings · {retries} {retries === 1 ? 'retry' : 'retries'}</summary>
      <div className="wf-fields">
        <Input label="Name (optional)" path={`${path}.name`} value={step.name ?? ''} set={(name) => put({ name })} />
        <Pick label="Retries" path={`${path}.retries`} value={String(retries)} choices={RETRIES} set={(value) => put({ retries: Number(value) === AFTER_DEFAULT_RETRIES ? undefined : Number(value) })} />
        <Input label={`Short name (a later step reads this one as this.${stepIdOf(step, index)})`} path={`${path}.${store ? 'stepId' : 'id'}`} value={(store ? step.stepId : step.id) ?? ''} set={(short) => put(store ? { stepId: short } : { id: short })} />
      </div>
    </details>
    <div className="wf-step-foot">
      <button type="button" className="secondary-button small" onClick={remove}>Remove step</button>
      <button type="button" className="secondary-button small" onClick={done}>Done</button>
    </div>
  </div>;
}

export function AfterEditor({ id, stage, facts, scope, set, field, problem }: {
  id: string; stage: WorkflowStage; facts: readonly StepFact[]; scope: FieldScope; set: (after: AfterStep[] | undefined) => void;
  /** A refusal and its path from the stage: a step it is about opens, and says why. */
  field?: string | undefined; problem?: string | undefined;
}) {
  const steps = stage.after ?? [];
  const [open, setOpen] = useState<number | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const refused = refusedStep(field);
  useEffect(() => { if (refused !== undefined) setOpen(refused); }, [refused]);
  const focus = (selector: string) => requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(selector)?.focus());
  const change = (next: AfterStep[]) => set(next.length ? next : undefined);
  const add = () => {
    change([...steps, NEW_STEP]);
    setOpen(steps.length);
    focus(`[data-workflow-field="after[${steps.length}].channel"]`);
  };
  const move = (from: number, to: number) => {
    const order = steps.map((_, i) => i);
    order.splice(to, 0, ...order.splice(from, 1));
    change(reorderedSteps(stage, order));
    if (open !== null) setOpen(open === from ? to : open === to ? from : open);
    // The step that moved keeps the focus; at an end only the other direction is left.
    focus(`[data-step="${to}"] [data-order="${to === 0 ? 'down' : to === steps.length - 1 ? 'up' : to < from ? 'up' : 'down'}"]`);
  };
  const full = steps.length >= AFTER_STEPS_MAX;
  return <div className="wf-part">
    <div className="wf-section"><strong>After</strong>
      <button type="button" className="secondary-button small" data-workflow-field="after" disabled={full} title={full ? `A stage has at most ${AFTER_STEPS_MAX} steps` : undefined} onClick={add}><Plus aria-hidden />Add a step</button></div>
    {steps.length > 0 ? <div className="wf-steps" ref={list}>{steps.map((_, index) => {
      const fact = facts[index]!;
      const shown = open === index;
      return <div className={`wf-step${shown ? ' open' : ''}`} key={index} data-step={index}>
        <div className="wf-step-head">
          <button type="button" className="wf-step-toggle" aria-expanded={shown} data-workflow-field={`after[${index}]`} onClick={() => setOpen(shown ? null : index)}>
            <StepIcon action={fact.action} /><span><b>{fact.name}</b> · {stepFactWords(fact)}</span><ChevronRight className="wf-chevron" size={14} aria-hidden />
          </button>
          {steps.length > 1 && <div className="wf-step-order">
            <button type="button" className="icon-button" data-order="up" aria-label={`Move ${fact.name} up`} title="Move up" disabled={index === 0} onClick={() => move(index, index - 1)}><ArrowUp aria-hidden /></button>
            <button type="button" className="icon-button" data-order="down" aria-label={`Move ${fact.name} down`} title="Move down" disabled={index === steps.length - 1} onClick={() => move(index, index + 1)}><ArrowDown aria-hidden /></button>
          </div>}
        </div>
        {problem && refused === index && <p className="wf-error" role="alert" tabIndex={-1}>{problem}</p>}
        {shown && <StepBody id={id} stage={stage} index={index} scope={scope} set={(next) => change(steps.map((step, i) => i === index ? next : step))}
          remove={() => { change(reorderedSteps(stage, steps.flatMap((_, i) => i === index ? [] : [i]))); setOpen(null); }} done={() => { setOpen(null); focus(`[data-step="${index}"] .wf-step-toggle`); }} />}
      </div>;
    })}</div> : <p className="settings-help" ref={list}>Send a message, store a record or update a followup when this stage’s work is over.</p>}
  </div>;
}
