import { END, refsOf, stepDoes, stepFields, stepIdOf, stepName, STAGE_OUTCOME_FIELDS, THIS_NAMES, type AfterStep, type Condition, type Workflow, type WorkflowStage } from '@kestrel/agent-contract/workflows';

/** Insert on exactly one way. The new stage continues to that way's original destination. */
export function insertStage(def: Workflow, after: string, edge: number, id: string, stage: WorkflowStage): Workflow {
  const source = def.stages[after];
  const way = source?.to[edge];
  const inserted = { ...stage, to: [{ stage: way?.stage ?? END, when: 'Continue' }] };
  if (!source) return { ...def, start: id, stages: { ...def.stages, [id]: inserted } };
  const rewired = { ...source, to: way ? source.to.map((current, i) => i === edge ? { ...current, stage: id } : current) : [{ stage: id, when: 'Continue' }] };
  const stages = Object.fromEntries(Object.entries(def.stages).flatMap(([key, value]) => key === after
    ? [[key, rewired], [id, inserted]]
    : [[key, value]]));
  return { ...def, stages };
}

export function inboundWays(def: Workflow, id: string): string[] {
  return Object.entries(def.stages).filter(([key, stage]) => key !== id && stage.to.some(way => way.stage === id)).map(([, stage]) => stage.name);
}

/** Keep the inbound ways so the editor can show the parser's repair location. */
export function removeStage(def: Workflow, id: string): Workflow {
  const stages = { ...def.stages };
  delete stages[id];
  return { ...def, stages };
}

const REFS = /(\{\{\s*)([\w.-]+)(\s*\}\})/g;

/**
 * Who reads a value a stage hands over, by name: the stages whose conditions, texts or environment name it, and the
 * stage's own steps. Read from the text, as a draft may be half written.
 */
export function readersOf(def: Workflow, id: string, field: string): string[] {
  const inText = (value: unknown, ref: string): boolean => typeof value === 'string' ? [...value.matchAll(REFS)].some(match => match[2] === ref)
    : typeof value === 'object' && value !== null && Object.values(value).some(item => inText(item, ref));
  // Only a stage, a way and a step hold conditions, under these names: a store field may be called "if" and is a text.
  const inCondition = (value: Condition | undefined, ref: string): boolean => !!value && refsOf(value).includes(ref);
  const inEach = (parts: readonly { if?: Condition }[] | undefined, ref: string): boolean =>
    (parts ?? []).some(({ if: condition, ...part }) => inCondition(condition, ref) || inText(part, ref));
  const ref = `${id}.${field}`;
  const others = Object.entries(def.stages).filter(([key, { only, to, after, ...stage }]) =>
    inCondition(only, ref) || inText(stage, ref) || (key !== id && (inEach(to, ref) || inEach(after, ref)))).map(([, stage]) => stage.name);
  const own = def.stages[id];
  return [...others,
    ...(inEach(own?.to, ref) ? ['this stage’s ways out'] : []),
    ...(inEach(own?.after, ref) || inEach(own?.after, `this.${field}`) ? ['this stage’s steps'] : [])];
}

/** The texts of a step that may name something of the run. */
const textsOf = (step: AfterStep): string[] => [step.text, step.dedupKey, step.action === 'store' ? step.id : undefined, ...Object.values(step.write ?? {})].filter(text => text !== undefined);

/** A step whose conditions and texts name something else by these references. */
function withRefs(step: AfterStep, renamed: ReadonlyMap<string, string>): AfterStep {
  const said = (value: string) => value.replace(REFS, (whole, open: string, ref: string, close: string) => renamed.has(ref) ? `${open}${renamed.get(ref)}${close}` : whole);
  const test = (condition: Condition): Condition => 'all' in condition ? { all: condition.all.map(test) } : 'any' in condition ? { any: condition.any.map(test) }
    : 'not' in condition ? { not: test(condition.not) } : { ...condition, field: renamed.get(condition.field) ?? condition.field };
  return {
    ...step,
    ...(step.text !== undefined ? { text: said(step.text) } : {}),
    ...(step.dedupKey !== undefined ? { dedupKey: said(step.dedupKey) } : {}),
    ...(step.action === 'store' && step.id !== undefined ? { id: said(step.id) } : {}),
    ...(step.write ? { write: Object.fromEntries(Object.entries(step.write).map(([name, value]) => [name, said(value)])) } : {}),
    ...(step.if ? { if: test(step.if) } : {}),
  };
}

/** A step's name as a short name ("Notify #ops" is "notify-ops"), so a reason that names it says which step is meant. */
function shortName(step: AfterStep): string {
  const name = stepName(step).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+/, '').slice(0, 28).replace(/-+$/, '');
  return !name || /^after-\d+$/.test(name) ? 'step' : name;
}

/**
 * A stage's steps in another order, or without some (`order`: the places they had). A step with no short name is known by
 * its place, so one that is read by another and changes place is given a name, and its readers say that name. What read a
 * step taken out then names nothing there is, which a save refuses, and never the step that comes to its place.
 */
export function reorderedSteps(stage: Pick<WorkflowStage, 'after' | 'outputs' | 'form' | 'does'>, order: readonly number[]): AfterStep[] {
  const steps = stage.after ?? [];
  const read = new Set(steps.flatMap(step => [...(step.if ? refsOf(step.if) : []), ...textsOf(step).flatMap(text => [...text.matchAll(REFS)].map(match => match[2]!))]));
  const fields = [...(stage.outputs ?? []), ...(stage.form ?? []), ...stepFields(stage.does), ...steps.flatMap(step => stepFields(stepDoes(step)))];
  const taken = new Set([...THIS_NAMES, ...STAGE_OUTCOME_FIELDS.map(field => field.id), 'workflow', ...steps.map(stepIdOf), ...fields.map(field => field.id), ...[...read].map(ref => ref.replace(/^this\./, ''))]);
  const free = (base: string, n = 1): string => {
    const name = n === 1 ? base : `${base}-${n}`;
    return taken.has(name) ? free(base, n + 1) : name;
  };
  const renamed = new Map<string, string>();
  const names = new Map<number, string>();
  steps.forEach((step, i) => {
    const id = stepIdOf(step, i);
    const to = order.indexOf(i);
    const byPlace = (step.action === 'store' ? step.stepId : step.id) === undefined;
    // Taken out, whatever named it "after-2" would be the next step there.
    const loses = to < 0 ? /^after-\d+$/.test(id) : byPlace && to !== i;
    if (!loses || !read.has(`this.${id}`)) return;
    const name = free(to < 0 ? `removed-${shortName(step)}` : shortName(step));
    taken.add(name);
    renamed.set(`this.${id}`, `this.${name}`);
    if (to >= 0) names.set(i, name);
  });
  return order.map(i => {
    const step = renamed.size ? withRefs(steps[i]!, renamed) : steps[i]!;
    const name = names.get(i);
    return name === undefined ? step : step.action === 'store' ? { ...step, stepId: name } : { ...step, id: name };
  });
}
