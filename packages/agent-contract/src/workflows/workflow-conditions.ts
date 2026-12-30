// Conditions (Factories design, section 15, "Options at start, conditions and gates that ask"): deterministic and closed,
// so no model ever reads one. A stage may carry `only` and a way out may carry `if`, each a small condition over the
// run's answers: a field equals a value, a field includes a value, a toggle is on or off, a field is answered, and
// `all` / `any` / `not` of those. Nothing else: no expressions, no text matching beyond equality.
//
// A condition names a field by reference: an option by its id ("draft"), a gate's field by the gate's stage id and the
// field's ("approve.notes"), and what a session stage came to by its stage id and `outcome`, `sentBack` or `failures`
// ("design.outcome"; shared/workflow-fields.ts `STAGE_OUTCOME_FIELDS`), and what a stage hands over by its stage id and
// the output's ("triage.issue"; workflow-outputs.ts). That no combination of answers strands a run is checked by
// workflow-stranded.ts. Pure and browser-safe.
import { answerWords, givenFor, isAnswered, valueProblem, type AnswerValue, type Field } from './workflow-fields.ts';

// ---- bounds (changed only with the doc) ---------------------------------------------------------------------------------

/** How deep `all` / `any` / `not` may nest. */
export const CONDITION_DEPTH_MAX = 4;
/** Tests in one condition, every level together. */
export const CONDITION_PARTS_MAX = 16;

export type Condition =
  | { field: string; equals: string | number | boolean }
  | { field: string; includes: string }
  | { field: string; on: boolean }
  | { field: string; answered: boolean }
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition };

/** The fields a condition may name at its place, by reference. */
export type FieldScope = ReadonlyMap<string, Field>;
/** A run's answers by reference, as conditions read them. */
export type FlatAnswers = Readonly<Record<string, AnswerValue | undefined>>;

const obj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const CONDITION_TESTS = ['equals', 'includes', 'on', 'answered'] as const;

export type ConditionRead = { ok: true; condition: Condition } | { ok: false; problem: string };

class Problem extends Error {}
const fail = (where: string, what: string): never => {
  throw new Problem(`${where}: ${what}`);
};

export function testsForField(field: Field) {
  return CONDITION_TESTS.filter(test => field.kind === 'toggle' ? test === 'on' :
    test === 'answered' || (field.kind === 'choices' ? test === 'includes' : test === 'equals'));
}

function readTest(raw: Record<string, unknown>, where: string, scope: FieldScope): Condition {
  const ref = raw.field;
  if (typeof ref !== 'string' || !ref) return fail(`${where}.field`, 'name the field: an option\'s id, or a stage\'s id and its field\'s ("approve.notes").');
  const field = scope.get(ref);
  if (!field) return fail(`${where}.field`, `there is no field "${ref}" here.${scope.size ? ` The fields are: ${[...scope.keys()].join(', ')}.` : ' The workflow has none.'}`);
  const tests = CONDITION_TESTS.filter((t) => t in raw);
  if (tests.length !== 1) return fail(where, 'test the field one way: "equals", "includes", "on" or "answered".');
  const test = tests[0]!;
  const extra = Object.keys(raw).filter((k) => k !== 'field' && k !== test);
  if (extra.length > 0) fail(where, `"${extra[0]}" is not part of a condition.`);
  const value = raw[test];
  if (test === 'on') {
    if (field.kind !== 'toggle') fail(`${where}.on`, `"${ref}" is not a toggle: test it with "equals"${field.kind === 'choices' ? ' or "includes"' : ''}.`);
    if (typeof value !== 'boolean') fail(`${where}.on`, 'write true or false.');
    return { field: ref, on: value as boolean };
  }
  if (test === 'answered') {
    if (value !== true && value !== false) fail(`${where}.answered`, 'write true or false.');
    if (field.kind === 'toggle') fail(`${where}.answered`, 'a toggle is always on or off: test it with "on".');
    return { field: ref, answered: value as boolean };
  }
  if (test === 'includes') {
    if (field.kind !== 'choices') fail(`${where}.includes`, `only a choices field includes values; test "${ref}" with "equals".`);
    if (typeof value !== 'string' || !field.values!.some((v) => v.id === value)) fail(`${where}.includes`, `one of ${field.values!.map((v) => `"${v.id}"`).join(', ')}.`);
    return { field: ref, includes: value as string };
  }
  if (field.kind === 'choices') fail(`${where}.equals`, `"${ref}" holds several values: test it with "includes".`);
  if (field.kind === 'toggle') fail(`${where}.equals`, `"${ref}" is a toggle: test it with "on".`);
  const problem = valueProblem(field, value);
  if (problem) fail(`${where}.equals`, problem);
  return { field: ref, equals: (typeof value === 'string' ? value.trim() : value) as string | number };
}

function readNode(raw: unknown, where: string, scope: FieldScope, depth: number, parts: { n: number }): Condition {
  if (!obj(raw)) return fail(where, 'write the condition as an object: { "field", "equals" }, { "all": [...] }, { "any": [...] } or { "not": {...} }.');
  if (depth > CONDITION_DEPTH_MAX) return fail(where, `conditions nest at most ${CONDITION_DEPTH_MAX} deep.`);
  const groups = ['all', 'any', 'not'].filter((k) => k in raw);
  if (groups.length > 1 || (groups.length === 1 && Object.keys(raw).length > 1)) return fail(where, `"${groups[0]}" stands alone in its object.`);
  if (groups.length === 0) {
    parts.n += 1;
    if (parts.n > CONDITION_PARTS_MAX) fail(where, `at most ${CONDITION_PARTS_MAX} tests in one condition.`);
    return readTest(raw, where, scope);
  }
  const group = groups[0]!;
  if (group === 'not') return { not: readNode(raw.not, `${where}.not`, scope, depth + 1, parts) };
  const list = raw[group];
  if (!Array.isArray(list) || list.length === 0) return fail(`${where}.${group}`, 'list at least one condition.');
  const read = list.map((c, i) => readNode(c, `${where}.${group}[${i}]`, scope, depth + 1, parts));
  return group === 'all' ? { all: read } : { any: read };
}

/** A condition read against the fields it may name: the condition, or the problem with its place. */
export function parseCondition(raw: unknown, where: string, scope: FieldScope): ConditionRead {
  try {
    return { ok: true, condition: readNode(raw, where, scope, 1, { n: 0 }) };
  } catch (error) {
    if (error instanceof Problem) return { ok: false, problem: error.message };
    throw error;
  }
}

/** Whether a condition holds for these answers. A field not answered equals nothing, includes nothing and is not on. */
export function holds(c: Condition, answers: FlatAnswers): boolean {
  if ('all' in c) return c.all.every((x) => holds(x, answers));
  if ('any' in c) return c.any.some((x) => holds(x, answers));
  if ('not' in c) return !holds(c.not, answers);
  const value = givenFor(answers, c.field);
  if ('on' in c) return (value === true) === c.on;
  if ('answered' in c) return isAnswered(value ?? null) === c.answered;
  if ('includes' in c) return Array.isArray(value) && value.includes(c.includes);
  return value === c.equals;
}

/** The fields a condition names, each once. */
export function refsOf(c: Condition): string[] {
  if ('all' in c) return [...new Set(c.all.flatMap(refsOf))];
  if ('any' in c) return [...new Set(c.any.flatMap(refsOf))];
  if ('not' in c) return refsOf(c.not);
  return [c.field];
}

/** A condition in words built from the field labels: `"Open as" is "Draft first"`, `"Skip review" is on`. */
export function conditionWords(c: Condition, scope: FieldScope): string {
  if ('all' in c) return c.all.map((x) => conditionWords(x, scope)).join(' and ');
  if ('any' in c) return c.any.length === 1 ? conditionWords(c.any[0]!, scope) : `either ${c.any.map((x) => conditionWords(x, scope)).join(' or ')}`;
  if ('not' in c) return `not (${conditionWords(c.not, scope)})`;
  const field = scope.get(c.field);
  const label = `"${field?.label ?? c.field}"`;
  if ('on' in c) return `${label} is ${c.on ? 'on' : 'off'}`;
  if ('answered' in c) return `${label} is ${c.answered ? 'answered' : 'not answered'}`;
  if ('includes' in c) return `${label} includes "${field ? answerWords(field, [c.includes]) : c.includes}"`;
  return `${label} is "${field ? answerWords(field, c.equals as AnswerValue) : String(c.equals)}"`;
}

/**
 * Why a stage whose `only` does not hold was left out, as a run's page says it (design/workflow-inputs, "Run · review
 * first"): what was answered, then what the stage needs. `Order is Review first. This stage requires Draft first.`
 */
export function leftOutWords(c: Condition, answers: FlatAnswers, scope: FieldScope, what: 'stage' | 'step' = 'stage'): string {
  const given = refsOf(c).map((ref) => {
    const field = scope.get(ref);
    const value = givenFor(answers, ref);
    return field ? `${field.label} is ${answerWords(field, value)}` : `${ref} is ${value === undefined ? 'not answered' : String(value)}`;
  });
  const single = 'field' in c ? scope.get(c.field) : undefined;
  const needs = single && 'equals' in c ? answerWords(single, c.equals as AnswerValue)
    : single && 'on' in c ? `${single.label} ${c.on ? 'on' : 'off'}`
      : single && 'answered' in c ? (c.answered ? `an answer to ${single.label}` : `${single.label} left unanswered`)
        : conditionWords(c, scope);
  return `${given.join(', ')}. This ${what} requires ${needs}.`;
}

/** The canonical shape of a condition, for a definition's text. */
export const conditionJson = (c: Condition): Condition => JSON.parse(JSON.stringify(c)) as Condition;

// ---- a pass's way ----------------------------------------------------------------------------------------------------

/** The way a stage passes by when it is left out or passes: its open way marked pass, else its first open unmarked one. */
export function passThrough<T extends { stage: string; on?: 'pass' | 'fail' }>(open: readonly T[]): T | null {
  return open.find((t) => t.on === 'pass') ?? open.find((t) => t.on === undefined) ?? null;
}
