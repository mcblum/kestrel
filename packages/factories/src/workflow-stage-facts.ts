// What a stage carries beside its instructions, in words, for the places that list a stage's parts as text (the Stage
// flow, a stage's page, a factory draft's review): when each way is taken, what the stage hands over, and the
// environment a command is given. One wording, so nothing in a definition is invisible. Pure and browser-safe.
import { stepFacts, stepFactWords, type StepFact } from './workflow-step-views.ts';
import { conditionWords, fieldScopeOf, fieldTakes, type Field, type Workflow, type WorkflowStage } from '@kestrel/agent-contract/workflows';

export interface StageFacts {
  /** One for each way out, in order: `Only if "Live" is on`, or null for a way with no condition. */
  ways: (string | null)[];
  /** What it hands over: each value's reference, and its label with what it takes. */
  outputs: { ref: string; takes: string }[];
  /** A command's environment as written, its references not filled in. */
  env: { name: string; text: string }[];
  /** The steps after its work, in order. */
  after: StepFact[];
}

/** A stage's facts; `scope` is the definition's (`fieldScopeOf`), given when many stages are read at once. */
export function stageFacts(def: Pick<Workflow, 'options' | 'stages'>, id: string, scope: ReadonlyMap<string, Field> = fieldScopeOf(def)): StageFacts {
  const stage: WorkflowStage = def.stages[id]!;
  return {
    ways: stage.to.map((way) => (way.if ? `Only if ${conditionWords(way.if, scope)}` : null)),
    outputs: (stage.outputs ?? []).map((field) => ({ ref: `${id}.${field.id}`, takes: `${field.label}: ${fieldTakes(field)}${field.required && field.kind !== 'toggle' ? ', required' : ''}` })),
    env: Object.entries(stage.env ?? {}).map(([name, text]) => ({ name, text })),
    after: stepFacts(def, id, scope),
  };
}

/** The same facts as lines, for a view that has no columns. The ways' conditions stand with the ways there. */
export const factLines = (facts: StageFacts): string[] => [
  ...facts.outputs.map((o) => `Hands over ${o.ref} · ${o.takes}`),
  ...facts.env.map((e) => `${e.name} = ${e.text}`),
  ...facts.after.map((s) => `After: ${s.name} · ${stepFactWords(s)}${s.says ? ` · ${s.says}` : ''}`),
];
