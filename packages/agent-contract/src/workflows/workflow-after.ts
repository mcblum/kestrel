// The steps after a stage's work (workflow-stage-actions design, sections 4 to 6 and 8): `after` on a stage, small
// deliveries (notify, store, followup) carried out one after another once its work is over, before the run goes on. A
// step has no way out, asks nobody and waits for nothing: what does is a stage. Here is the format: what a step may say,
// what its texts and conditions may name (`this`, the stage it belongs to), and its words. How a run carries steps out is
// workflow-closing.ts. Pure and browser-safe.
import { holdsKey } from '../projects/project-material-record.ts';
import { conditionJson, holds, refsOf, type Condition } from './workflow-conditions.ts';
import { FIELD_NUMBER_LIMIT, STAGE_OUTCOME_FIELDS, type Field } from './workflow-fields.ts';
import { isRunRef, isStepAction, notifyChannelProblem, NOTIFY_TEXT_MAX, readStepParams, stepFields, stepOf, StepProblem, textRefsProblem, type StepParams } from './workflow-steps.ts';
import type { WorkflowStage } from './workflow.ts';

// ---- bounds (workflow-stage-actions design, section 8.9; changed only with the doc) -------------------------------------

/** Steps of one stage, and in a whole definition. */
export const AFTER_STEPS_MAX = 8;
export const AFTER_STEPS_PER_WORKFLOW_MAX = 120;
/** A step's own retries, and how many it has when it says nothing. */
export const AFTER_RETRIES_MAX = 2;
export const AFTER_DEFAULT_RETRIES = 1;
/** How long one try of a step may take. */
export const AFTER_STEP_MINUTES = 5;
const NAME_MAX = 80;

/** What a step may do: the pre-made actions that finish by themselves. */
export const AFTER_ACTIONS = ['notify', 'store', 'followup'] as const;
export type AfterAction = (typeof AFTER_ACTIONS)[number];
/** When a step runs, by how the stage came out. */
export const AFTER_ON = ['pass', 'fail', 'always'] as const;
export type AfterOn = (typeof AFTER_ON)[number];

/** A step as it is written: its action with the parameters it takes, and when and how it runs. */
export interface AfterStep extends Omit<StepParams, 'id'> {
  action: AfterAction;
  /** notify: the message, which may use `{{ref}}`. */
  text?: string;
  /** A store step's record; any other step's short name, by which a later one reads how it came out (`this.<id>`). */
  id?: string;
  /** A store step's short name: its `id` is the record's, as in a store stage. */
  stepId?: string;
  /** What the views call it; what it does when left out. */
  name?: string;
  /** `pass` when left out. */
  on?: AfterOn;
  if?: Condition;
  /** Its failure is the stage's: the stage has failed for good and its work is not run again. */
  required?: true;
  /** Its own tries after the first; AFTER_DEFAULT_RETRIES when left out. */
  retries?: number;
}

const OWN_KEYS = ['text', 'stepId', 'name', 'on', 'if', 'required', 'retries'] as const;
const STEP_ID = /^[A-Za-z][\w-]{0,39}$/;
const obj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const has = (v: unknown): boolean => v !== undefined && v !== null;
const fail = (where: string, what: string): never => {
  throw new StepProblem(where, what);
};

export const stepWhen = (step: Pick<AfterStep, 'on'>): AfterOn => step.on ?? 'pass';
/** What a step is called by later ones, by its place when it names itself nothing. */
export const stepIdOf = (step: Pick<AfterStep, 'action' | 'id' | 'stepId'>, index: number): string => (step.action === 'store' ? step.stepId : step.id) ?? `after-${index + 1}`;
/** Its action and parameters as an action stage's `does` holds them, for the rules both share. */
export function stepDoes(step: AfterStep): { action: AfterAction } & StepParams {
  const { text: _text, stepId: _stepId, name: _name, on: _on, if: _if, required: _required, retries: _retries, id, ...does } = step;
  return step.action === 'store' && id !== undefined ? { ...does, id } : does;
}
/** The step of a stage with this id, and its place. */
export function stepNamed(stage: Pick<WorkflowStage, 'after'> | undefined, id: string): { step: AfterStep; index: number } | null {
  const index = (stage?.after ?? []).findIndex((s, i) => stepIdOf(s, i) === id);
  return index < 0 ? null : { step: stage!.after![index]!, index };
}
/** The fields a stage's steps read from the store, kept under the stage as a store stage's are. */
export const afterFields = (stage: Pick<WorkflowStage, 'after'>): Field[] => (stage.after ?? []).flatMap((s) => stepFields(stepDoes(s)));

/** Whether a condition may hold for a stage that came out so, all else it names being open; what never holds is `false`. */
function mayHold(c: Condition, result: VisitResult): boolean | null {
  if ('all' in c || 'any' in c) {
    const parts = ('all' in c ? c.all : c.any).map((one) => mayHold(one, result));
    const decides = 'any' in c;
    return parts.includes(decides) ? decides : parts.includes(null) ? null : !decides;
  }
  if ('not' in c) {
    const inner = mayHold(c.not, result);
    return inner === null ? null : !inner;
  }
  return c.field === 'this.result' ? holds(c, { 'this.result': result }) : null;
}
/**
 * The fields a stage's steps may have read once it is left passed or failed. A stage that failed by a required step had
 * passed before, so what the steps in front of that one read stands. A step's other conditions are taken as open.
 */
export function readsAfter(stage: Pick<WorkflowStage, 'after'>, passed: boolean): string[] {
  const steps = stage.after ?? [];
  const last = steps.findLastIndex((s) => s.required);
  return steps.flatMap((step, i) => {
    const results: VisitResult[] = [...(passed || i < last ? ['passed' as const] : []), ...(passed ? [] : ['failed' as const, 'timed out' as const])];
    const runs = results.some((r) => (stepWhen(step) === 'always' || (stepWhen(step) === 'pass') === (r === 'passed')) && (!step.if || mayHold(step.if, r) !== false));
    return runs ? stepFields(stepDoes(step)).map((f) => f.id) : [];
  });
}

// ---- what is not a step --------------------------------------------------------------------------------------------------

const LATER_STEP: Record<string, string> = {
  command: 'a step cannot run a command yet. Put a command stage after this one.',
  check: 'a step cannot check the work yet. Put a command stage after this one, with a way for "fail".',
  use: 'named steps are not there yet. Write the step out here.',
};
const COMMAND_ONLY = ['minutes', 'skipOn', 'secrets', 'artifacts', 'env'];
const STAGE_ONLY: Record<string, string> = { role: 'an agent\'s work', agent: 'an agent\'s work', gate: 'a question to a person', workflow: 'another workflow\'s run', factory: 'a request to another factory' };
const LATER_ACTIONS = ['propose-ticket-move', 'ticket-comment', 'create-ticket', 'request-comment', 'request-label'];

/** A key of the plan's later parts, refused by its name: ignored, the workflow would run without what it says. */
export function laterKeyProblem(raw: Record<string, unknown>, keys: Readonly<Record<string, string>>, where: string): { problem: string; path: string } | null {
  const key = Object.keys(keys).find((k) => has(raw[k]));
  if (!key) return null;
  const path = where ? `${where}.${key}` : key;
  return { path, problem: `${path}: ${keys[key]}` };
}
export const LATER_STAGE_KEYS: Readonly<Record<string, string>> = {
  before: 'steps before a stage are not there yet. Put a stage in front of this one.',
  without: 'there are no steps to leave out: steps for every stage are not there yet.',
};
const EACH_STAGE = 'steps for every stage are not there yet. Write the step in each stage\'s "after".';
const EACH_RUN = 'steps for every run are not there yet.';
export const LATER_WORKFLOW_KEYS: Readonly<Record<string, string>> = {
  steps: 'named steps are not there yet. Write each step in its stage\'s "after".',
  beforeEachStage: EACH_STAGE,
  afterEachStage: EACH_STAGE,
  beforeEachRun: `${EACH_RUN} Put a stage first.`,
  afterEachRun: `${EACH_RUN} Write the step in the "after" of the stages it is about.`,
};

function readAction(raw: Record<string, unknown>, at: string, stage: string): AfterAction {
  for (const [key, why] of Object.entries(LATER_STEP)) if (has(raw[key])) fail(`${at}.${key}`, why);
  for (const [key, what] of Object.entries(STAGE_ONLY)) if (has(raw[key])) fail(`${at}.${key}`, `${what} is a stage of its own, never a step. Add a stage after "${stage}".`);
  const action = raw.action;
  if ((AFTER_ACTIONS as readonly unknown[]).includes(action)) return action as AfterAction;
  if (action === 'wait') fail(`${at}.action`, `"wait" is a stage of its own, since a run that waits should be seen waiting. Add a stage after "${stage}".`);
  if (LATER_ACTIONS.includes(action as string)) fail(`${at}.action`, `"${String(action)}" is not a step yet. Add a stage after "${stage}" that does it.`);
  if (typeof action === 'string' && action) fail(`${at}.action`, `"${action}" is not a step. A step's action is one of ${AFTER_ACTIONS.map((a) => `"${a}"`).join(', ')}; anything else is a stage of its own.`);
  return fail(`${at}.action`, `say what the step does: one of ${AFTER_ACTIONS.map((a) => `"${a}"`).join(', ')}.`);
}

function words(value: unknown, where: string, max: number): string | undefined {
  if (!has(value)) return undefined;
  if (typeof value !== 'string') return fail(where, 'write it as text.');
  const t = value.trim();
  if (t.length > max) fail(where, `at most ${max} characters (it has ${t.length}).`);
  if (holdsKey(t)) fail(where, 'it looks like it holds a secret (a key or a token). A workflow never holds one: name where it is kept instead.');
  return t || undefined;
}

// ---- reading -------------------------------------------------------------------------------------------------------------

/** What a stage's steps are checked against. */
export interface AfterKnown {
  /** The definition is The Nest's, which has no store. */
  nest?: boolean;
  channels?: readonly { name: string; kind: string }[];
}

/** A stage's `after`, read but for its conditions, which name what the whole definition has (`thisScope`). Throws a StepProblem. */
export function readAfter(value: unknown, stage: string, known: AfterKnown): AfterStep[] | undefined {
  if (!has(value)) return undefined;
  const where = `stages.${stage}.after`;
  if (!Array.isArray(value)) return fail(where, 'list the steps, each { "action", "on" } with what the action takes.');
  if (value.length > AFTER_STEPS_MAX) fail(where, `at most ${AFTER_STEPS_MAX} steps after one stage (it has ${value.length}).`);
  return value.length > 0 ? value.map((raw, i) => readOne(raw, `${where}[${i}]`, stage, known)) : undefined;
}

function readOne(raw: unknown, at: string, stage: string, known: AfterKnown): AfterStep {
  if (!obj(raw)) return fail(at, 'write the step as an object: { "action", "on" } with what the action takes.');
  const action = readAction(raw, at, stage);
  const odd = COMMAND_ONLY.find((key) => has(raw[key]));
  if (odd) fail(`${at}.${odd}`, 'only a command takes it, and a step cannot run a command yet.');
  if (has(raw.prompt)) fail(`${at}.prompt`, 'a step\'s message is its "text".');
  const store = action === 'store';
  if (!store && has(raw.stepId)) fail(`${at}.stepId`, 'write the step\'s short name as "id"; only a store step, whose "id" is the record\'s, writes it as "stepId".');
  const named = store ? raw.stepId : raw.id;
  const idAt = `${at}.${store ? 'stepId' : 'id'}`;
  if (has(named) && (typeof named !== 'string' || !STEP_ID.test(named))) fail(idAt, 'a step\'s short name is a letter, then up to 39 letters, digits, - or _.');
  const params = readStepParams(action, Object.fromEntries(Object.entries(raw).filter(([key]) => !(OWN_KEYS as readonly string[]).includes(key) && (store || key !== 'id'))), at, known.nest);
  const channel = action === 'notify' && known.channels ? notifyChannelProblem(params, known.channels) : null;
  if (channel) fail(`${at}.${channel.field}`, channel.problem);
  if (/\{\{/.test(params.channel ?? '')) fail(`${at}.channel`, 'a channel is named as it is, never with a {{ref}}: who is told is fixed when the workflow is saved.');
  const text = words(raw.text, `${at}.text`, NOTIFY_TEXT_MAX);
  if (action === 'notify' && !text) fail(`${at}.text`, 'it is missing: write the message.');
  if (action !== 'notify' && text) fail(`${at}.text`, 'only a notify step sends a text.');
  if (has(raw.on) && !(AFTER_ON as readonly unknown[]).includes(raw.on)) fail(`${at}.on`, 'write "pass", "fail" or "always" ("pass" when left out).');
  const on = (raw.on ?? 'pass') as AfterOn;
  if (has(raw.required) && typeof raw.required !== 'boolean') fail(`${at}.required`, 'write true, or leave it out.');
  if (raw.required === true && on !== 'pass') fail(`${at}.required`, 'only a step that runs when the stage passed can fail it. A failed stage has failed already.');
  const retries = raw.retries ?? AFTER_DEFAULT_RETRIES;
  if (typeof retries !== 'number' || !Number.isInteger(retries) || retries < 0 || retries > AFTER_RETRIES_MAX) fail(`${at}.retries`, `a whole number from 0 to ${AFTER_RETRIES_MAX}.`);
  const name = words(raw.name, `${at}.name`, NAME_MAX);
  return {
    action,
    ...params,
    ...(text ? { text } : {}),
    ...(has(named) ? (store ? { stepId: named as string } : { id: named as string }) : {}),
    ...(name ? { name } : {}),
    ...(on !== 'pass' ? { on } : {}),
    ...(raw.required === true ? { required: true as const } : {}),
    ...(retries !== AFTER_DEFAULT_RETRIES ? { retries: retries as number } : {}),
  };
}

/** A step for the canonical text: its keys in one order. */
export const stepOut = ({ if: condition, required, retries, ...step }: AfterStep): Record<string, unknown> => ({
  ...step, ...(condition ? { if: conditionJson(condition) } : {}), ...(required ? { required } : {}), ...(retries !== undefined ? { retries } : {}),
});

// ---- `this` --------------------------------------------------------------------------------------------------------------

/** How a visit of a stage came out, as its steps read it (`this.result`). */
export const VISIT_RESULTS = ['passed', 'failed', 'timed out', 'stopped', 'skipped'] as const;
export type VisitResult = (typeof VISIT_RESULTS)[number];
/** How an earlier step came out, as a later one reads it (`this.<step id>`). */
export const STEP_RESULTS = ['passed', 'failed', 'left out'] as const;

const values = (ids: readonly string[]) => ids.map((id) => ({ id, label: id }));
const text = (id: string, label: string): Field => ({ id, label, kind: 'text', max: 2_000 });
const count = (id: string, label: string): Field => ({ id, label, kind: 'number', min: 0, max: FIELD_NUMBER_LIMIT });
/** What every stage's steps may read of it, a command's exit code and an artifact's link apart. */
const THIS_FIELDS: readonly Field[] = [
  { id: 'result', label: 'Result', kind: 'choice', values: values(VISIT_RESULTS) },
  text('error', 'Why it failed'), text('summary', 'Summary'), text('headline', 'Headline'), text('to', 'Goes to'),
  text('id', 'Stage id'), text('name', 'Stage name'), text('key', 'Visit key'), text('startedAt', 'Started'), text('endedAt', 'Ended'),
  count('visit', 'Visit'), count('tries', 'Tries'), count('seconds', 'Seconds'), count('workSeconds', 'Seconds working'),
];
const EXIT = count('exit', 'Exit code');
const LINK = 'artifactUrl';
/** The names `this` already has, which nothing the author names on a stage with steps may take. */
export const THIS_NAMES: ReadonlySet<string> = new Set([...THIS_FIELDS.map((f) => f.id), EXIT.id, LINK]);

const isSession = (s: Pick<WorkflowStage, 'does'>): boolean => 'role' in s.does || 'agent' in s.does;
const isCommand = (s: Pick<WorkflowStage, 'does'>): boolean => 'command' in s.does;
/** What a stage answers itself, by the names `this` reads them under. A created ticket's `key` stays "stage.key": `this.key` is the visit's. */
export const ownFields = (s: Pick<WorkflowStage, 'does' | 'form' | 'outputs'>): Field[] =>
  [...(s.form ?? []), ...(isSession(s) ? STAGE_OUTCOME_FIELDS : []), ...(s.outputs ?? []), ...stepFields(s.does).filter((f) => !THIS_NAMES.has(f.id))];

/**
 * What the step at `index` of a stage may name, by reference: every field of the definition (`all`), but for what its own
 * stage's later steps read, and the stage itself as `this`, with how the steps before it came out and what they read.
 */
export function thisScope(id: string, stage: Pick<WorkflowStage, 'does' | 'form' | 'outputs' | 'after'>, index: number, all: ReadonlyMap<string, Field>): Map<string, Field> {
  const scope = new Map(all);
  const steps = stage.after ?? [];
  for (const step of steps.slice(index)) for (const f of stepFields(stepDoes(step))) scope.delete(`${id}.${f.id}`);
  for (const f of [...THIS_FIELDS, ...(isCommand(stage) ? [EXIT] : []), ...ownFields(stage)]) scope.set(`this.${f.id}`, f);
  steps.slice(0, index).forEach((step, i) => {
    for (const f of stepFields(stepDoes(step))) scope.set(`this.${f.id}`, f);
    scope.set(`this.${stepIdOf(step, i)}`, { id: stepIdOf(step, i), label: stepName(step), kind: 'choice', values: values(STEP_RESULTS) });
  });
  return scope;
}

/** Why a reference to `this` (or to how the run ended) cannot stand in this step, or null. */
export function thisRefProblem(ref: string, id: string, stage: WorkflowStage, index: number, scope: ReadonlyMap<string, Field>): string | null {
  const [head, part] = ref.split('.');
  if (head === 'run' && part && RUN_END_REFS.includes(part)) return RUN_END_PROBLEM(ref);
  if (head !== 'this' || scope.has(ref)) return null;
  if (!part) return `"${ref}" is the stage this step belongs to: name what of it, such as "this.result" or "this.summary".`;
  if (part === LINK) return isSession(stage) || isCommand(stage) ? null : `"${ref}" links to an artifact, and "${id}" cannot save one.`;
  if (part === EXIT.id) return `"${ref}" is a command's exit code, and "${id}" runs no command.`;
  const later = (stage.after ?? []).findIndex((s, i) => i >= index && (stepIdOf(s, i) === part || stepFields(stepDoes(s)).some((f) => f.id === part)));
  if (later === index) return `"${ref}" is this step's own, which is known only once it is done.`;
  if (later > index) return `"${ref}" comes from step ${later + 1}, which runs after this one: put that step first.`;
  return `there is nothing called "${ref}" here. A step may name ${[...scope.keys()].filter((r) => r.startsWith('this.')).join(', ')}${isSession(stage) || isCommand(stage) ? ` and this.${LINK} (in a text)` : ''}.`;
}
const RUN_END_REFS = ['result', 'reason', 'failedStage', 'startedAt', 'endedAt', 'seconds'];
const RUN_END_PROBLEM = (ref: string): string => `"${ref}" is how the run ended, and the run is still going when this is written. A step names its own stage: "this.result", "this.error".`;

/** Each text of a step that may hold references, by where it is. */
export function afterTexts(step: AfterStep, at: string): { where: string; text: string }[] {
  return [
    ...(step.text ? [{ where: `${at}.text`, text: step.text }] : []),
    ...(step.dedupKey ? [{ where: `${at}.dedupKey`, text: step.dedupKey }] : []),
    ...(step.action === 'store' && step.id ? [{ where: `${at}.id`, text: step.id }] : []),
    ...Object.entries(step.write ?? {}).map(([name, t]) => ({ where: `${at}.write.${name}`, text: t })),
  ];
}

const REFS = /\{\{\s*([A-Za-z][\w-]*(?:\.[A-Za-z][\w-]*)?)\s*\}\}/g;
/** Why one text of a step cannot be used, or null. */
export function afterTextProblem(value: string, id: string, stage: WorkflowStage, index: number, scope: ReadonlyMap<string, Field>, ids: ReadonlySet<string>, savers: ReadonlySet<string>): string | null {
  for (const m of value.matchAll(REFS)) {
    const problem = thisRefProblem(m[1]!, id, stage, index, scope);
    if (problem) return problem;
  }
  return textRefsProblem(value, new Set([...ids, 'this']), scope, new Set([...savers, 'this']));
}

/** Names of a stage with steps that stand for two things, by their place, or null; and a stage no step could tell from `this`. */
export function afterNamesProblem(stages: Readonly<Record<string, WorkflowStage>>): { problem: string; path: string } | null {
  const no = (path: string, what: string) => ({ path, problem: `${path}: ${what}` });
  const withSteps = Object.entries(stages).filter(([, s]) => s.after);
  if (withSteps.length === 0) return null;
  const total = withSteps.reduce((n, [, s]) => n + s.after!.length, 0);
  if (total > AFTER_STEPS_PER_WORKFLOW_MAX) return no('stages', `at most ${AFTER_STEPS_PER_WORKFLOW_MAX} steps in one workflow (it has ${total}).`);
  if (stages.this) return no('stages.this', '"this" is what a step calls the stage it belongs to, so a workflow with steps has no stage of that name. Give the stage another id.');
  for (const [id, stage] of withSteps) {
    const at = `stages.${id}`;
    for (const [i, step] of stage.after!.entries()) {
      // `{{run.id}}` and `{{run.workflow}}` are the run's own in every text, so nothing of a stage called "run" has those names.
      const named = [...(step.read ?? []).map((name, j) => [name, `read[${j}]`] as const), [stepIdOf(step, i), step.action === 'store' ? 'stepId' : 'id'] as const];
      const ofRun = named.find(([name]) => isRunRef(`${id}.${name}`));
      if (ofRun) return no(`${at}.after[${i}].${ofRun[1]}`, `"run.${ofRun[0]}" is already the run's own in every text: give it or the stage another name.`);
    }
    const taken = new Map<string, string>();
    const own = 'action' in stage.does && stage.does.action === 'store' ? (stage.does.read ?? []).map((name, i) => [name, `${at}.does.read[${i}]`] as const) : [];
    const names: (readonly [string, string])[] = [
      ...(isSession(stage) ? STAGE_OUTCOME_FIELDS.map((f) => [f.id, ''] as const) : []),
      ...(stage.form ?? []).map((f, i) => [f.id, `${at}.form[${i}].id`] as const),
      ...(stage.outputs ?? []).map((f, i) => [f.id, `${at}.outputs[${i}].id`] as const),
      ...own,
      ...stage.after!.flatMap((step, i) => [
        ...(step.read ?? []).map((name, j) => [name, `${at}.after[${i}].read[${j}]`] as const),
        [stepIdOf(step, i), `${at}.after[${i}].${step.action === 'store' ? 'stepId' : 'id'}`] as const,
      ]),
    ];
    for (const [name, path] of names) {
      if (path && THIS_NAMES.has(name)) return no(path, `"this.${name}" already means something in this stage's steps. Give it another name.`);
      if (path && taken.has(name)) return no(path, `"${name}" is already something this stage has, and a step reads both as "this.${name}". Give it another name.`);
      taken.set(name, path);
    }
  }
  return null;
}

/**
 * A required step that fails makes a passed stage a failed one, and the steps for a failure run then, those written before
 * it too, so nobody goes untold. A step that had already gone by one of them being left out would be contradicted: refused.
 */
export function afterOrderProblem(id: string, steps: readonly AfterStep[]): { index: number; problem: string } | null {
  const last = steps.findLastIndex((s) => s.required);
  for (let index = 1; index <= last; index++) {
    const step = steps[index]!;
    if (stepWhen(step) === 'fail') continue;
    const named = new Set([...(step.if ? refsOf(step.if) : []), ...afterTexts(step, '').flatMap((t) => [...t.text.matchAll(REFS)].map((m) => m[1]!))]);
    const from = steps.slice(0, index).findIndex((s, i) => stepWhen(s) === 'fail' && (named.has(`this.${stepIdOf(s, i)}`) || stepFields(stepDoes(s)).some((f) => named.has(`this.${f.id}`) || named.has(`${id}.${f.id}`))));
    if (from >= 0) return { index, problem: `it goes by step ${from + 1}, which runs only on a failure, and a required step (step ${last + 1}) can still fail the stage after that was decided. Put this step after step ${last + 1}, or leave step ${from + 1} out of it.` };
  }
  return null;
}

// ---- words ---------------------------------------------------------------------------------------------------------------

/** What a step does, in a few words: "Notify #ops", "Store in stage-times". */
export function stepDoesWords(step: AfterStep): string {
  if (step.action === 'notify') return `${step.event === 'resolve' ? 'Resolve on' : 'Notify'} ${step.channel}`;
  if (step.action === 'followup') return `Update followup ${step.title}`;
  return `${step.write ? 'Store in' : 'Read'} ${step.collection}`;
}
/** What the views call a step: its name, else what it does. */
export const stepName = (step: AfterStep): string => step.name ?? stepDoesWords(step);

/** Whether something is a step's action at all, for a definition half written in an editor. */
export const isAfterStep = (value: unknown): value is AfterStep => obj(value) && isStepAction(value.action) && stepOf({ action: value.action }) !== null && (AFTER_ACTIONS as readonly unknown[]).includes(value.action);

/** The format's words (`WORKFLOW_FORMAT_WORDS`). */
export const AFTER_WORDS = `Any stage may set after: up to ${AFTER_STEPS_MAX} steps Kestrel carries out itself, in order, once the stage's work is over and before the run goes on. A step is {"action": "notify" (with "channel" and "text", which take what a notify stage and its prompt take), "store" or "followup" (with what those stages take)} and optionally "on": "pass" (the default), "fail" (the work failed for good: its tries are used up or it takes its failure way) or "always" (also when a person skips the stage or stops the run there); "if", a condition; "name"; "id", a short name a later step reads its result by ("stepId" on a store step, whose "id" is the record's); "retries", 0 to ${AFTER_RETRIES_MAX}, its own; and "required": true, only with on "pass". A step that fails is noted on the run and the user is told once, and the run goes on as if it had not; a required one that fails makes the stage fail for good, by its failure way or stopping the run, and the work is never run again for it. A step's texts and conditions may name the stage it belongs to as this: this.result (passed, failed, timed out, stopped or skipped), this.error, this.summary, this.headline, this.to, this.name, this.id, this.visit, this.key (one short id for this visit, for record ids), this.startedAt, this.endedAt, this.seconds, this.workSeconds, this.tries, this.exit (a command's), this.artifactUrl, this.<output>, this.<field a step before read>, and this.<id of a step before> ("passed", "failed" or "left out"). Write a step for a delivery that belongs to a stage and needs no answer: say in a channel that it failed, record how long it took. Write a stage when the run must wait, ask somebody, run an agent or a command, touch a ticket or a pull request, or go somewhere else by how it came out: a step has no ways, so never use one to save a stage that decides something.`;

