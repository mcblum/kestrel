// The steps after a stage's work in words (workflow-stage-actions design, section 8.10), for every place that lists
// them: as a definition has them (the Stage flow, a stage's page and editor, a proposal), and as a visit of a run left
// them (the run's page and history). One wording, so a step reads the same wherever it stands. Pure and browser-safe.
import { closingSteps, conditionWords, failedSteps, fieldScopeOf, stepIdOf, stepName, stepNamed, stepWhen, thisScope, type AfterOn, type AfterStep, type Field, type Run, type RunStep, type StepState, type Workflow } from '@kestrel/agent-contract/workflows';

/** When a step runs, as the views say it. */
export const STEP_WHEN_WORDS: Record<AfterOn, string> = { pass: 'On success', fail: 'On failure', always: 'Always' };

export interface StepFact {
  id: string;
  action: AfterStep['action'];
  /** Its own name, else what it does. */
  name: string;
  /** Where it goes (a channel, a collection), when it has a name of its own that does not say it. */
  where: string | null;
  when: string;
  /** `if "News to share" is on`, or null for a step with no condition. */
  condition: string | null;
  required: boolean;
  /** The message it sends or the fields it writes, as written, its references not filled in. */
  says: string | null;
}

const saysOf = (step: AfterStep): string | null =>
  step.text ?? (step.write ? Object.entries(step.write).map(([field, text]) => `${field}: ${text}`).join(', ') : null);

const whereOf = (step: AfterStep): string | null => {
  const where = step.channel ?? step.collection ?? null;
  return step.name && where && !step.name.toLowerCase().includes(where.toLowerCase()) ? where : null;
};

/** The steps after a stage; `scope` is the definition's (`fieldScopeOf`), given when many stages are read at once. */
export function stepFacts(def: Pick<Workflow, 'options' | 'stages'>, id: string, scope: ReadonlyMap<string, Field> = fieldScopeOf(def)): StepFact[] {
  const stage = def.stages[id];
  return (stage?.after ?? []).map((step, i) => ({
    id: stepIdOf(step, i), action: step.action, name: stepName(step), where: whereOf(step), when: STEP_WHEN_WORDS[stepWhen(step)],
    condition: step.if ? `if ${conditionWords(step.if, thisScope(id, stage!, i, scope))}` : null, required: !!step.required, says: saysOf(step),
  }));
}

/** What stands beside a step's name: "#ops · On failure · if "Live" is on · Required". */
export const stepFactWords = (fact: StepFact): string => [fact.where, fact.when, fact.condition, fact.required && 'Required'].filter(Boolean).join(' · ');

/** A step of a visit, as it stands or came out. */
export interface StepRow {
  id: string;
  name: string;
  state: StepState;
  /** What it did, why it failed or was left out, or that it waits its turn. */
  line: string;
}

/** The steps of one visit, by its line of the history; none for a line whose stage has none. */
export function stepRows(run: Pick<Run, 'def' | 'closing'>, step: Pick<RunStep, 'stage' | 'attempt' | 'after'>): StepRow[] {
  const closing = run.closing?.attempt === step.attempt ? run.closing : undefined;
  return (step.after ?? []).map((s) => {
    const found = stepNamed(run.def.stages[step.stage], s.id);
    const tried = (s.tries ?? 1) > 1;
    const line = s.state === 'failed' ? `Failed · ${s.line}${tried ? ` (${s.tries} tries)` : ''}`
      : s.state === 'running' ? `${closing?.wait ?? 'Under way'}${tried ? ` · Try ${s.tries}` : ''}`
      : s.state === 'waiting' ? 'Waiting its turn' : s.line;
    return { id: s.id, name: found ? stepName(found.step) : s.id, state: s.state, line };
  });
}

const steps = (n: number): string => `${n} ${n === 1 ? 'step' : 'steps'}`;
/** "1 failed step", or null when none failed. */
export function failedStepsWords(run: Pick<Run, 'history' | 'def'>): string | null {
  const n = failedSteps(run).length;
  return n ? `${n} failed ${n === 1 ? 'step' : 'steps'}` : null;
}
/** What a visit's card says of its steps: how many failed, that they are under way, else how many there were; null for none that ran. */
export function visitStepsWords(run: Pick<Run, 'closing'>, step: Pick<RunStep, 'attempt' | 'after'>): { words: string; failed: boolean } | null {
  const ran = (step.after ?? []).filter((s) => s.state !== 'left out');
  const failed = ran.filter((s) => s.state === 'failed').length;
  if (failed) return { words: `${failed} failed ${failed === 1 ? 'step' : 'steps'}`, failed: true };
  if (run.closing && run.closing.attempt === step.attempt) return { words: 'Finishing steps', failed: false };
  return ran.length ? { words: steps(ran.length), failed: false } : null;
}

/** How far a closing run is with its steps ("1 of 3 done") and which one is under way; null for a run that is not closing. */
export function closingProgress(run: Pick<Run, 'history' | 'closing' | 'def'>): { done: string; now: string | null } | null {
  if (!run.closing) return null;
  const all = closingSteps(run).filter((s) => s.state !== 'left out');
  const over = all.filter((s) => s.state !== 'waiting' && s.state !== 'running').length;
  const found = run.closing.step ? stepNamed(run.def.stages[run.closing.stage], run.closing.step) : null;
  return { done: `${over} of ${all.length} done`, now: found ? stepName(found.step) : null };
}
