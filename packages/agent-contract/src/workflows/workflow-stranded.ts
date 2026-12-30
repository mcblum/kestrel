// Whether some combination of answers strands a run (Factories design, section 15; workflow-stage-actions design, sections
// 6.6 and 8.13). `strandedProblem` checks every combination of the answers a definition's conditions depend on and refuses
// one that leaves a stage with no way out or no way to the end, or an option space too large to check.
//
// Options, gates' answers and what a stage came to are taken as fixed for the run, as they always were. What a stage hands
// over (`outputs`) is not: it is none before the stage passed, none again when it is tried again or fails, and new each
// time round a loop. A definition whose conditions name one is therefore checked over stages and values together: from
// every stage a run can be at, with every value it can then hold, the end can be reached. So is one with a failure way that
// has a condition, which is as new as outputs: no stored definition is judged anew by it. Pure and browser-safe.
import { holds, passThrough, refsOf, type Condition, type FieldScope, type FlatAnswers } from './workflow-conditions.ts';
import { answerWords, defaultOf, isAnswered, type AnswerValue, type Field } from './workflow-fields.ts';

/** Combinations of answers `strandedProblem` checks at most; a definition whose conditions depend on more is refused. */
export const COMBINATIONS_MAX = 4_096;

// ---- every combination of answers ---------------------------------------------------------------------------------------

/** What `strandedProblem` reads of a definition (shared/workflow.ts gives it). */
export interface CheckedStage {
  /** A gate, an action, a command, or a session stage. */
  kind: 'gate' | 'action' | 'command' | 'session';
  only?: Condition;
  to: readonly { stage: string; on?: 'pass' | 'fail'; if?: Condition }[];
  /** A gate whose every way has an `if`: it picks its own way, so exactly one must hold. */
  picksOwnWay?: boolean;
  /** The references to what it hands over, new at each visit and none until it passed. */
  outputs?: readonly string[];
  /** What else it answers, new each time it is left: its form, its outcome, what it reads. Read only with `outputs`. */
  renews?: readonly string[];
  /** Every reference its steps read, and those they may have read by how it is left (`readsAfter`): none when it is entered, and any or none each time. One no step can come to read is never there. */
  reads?: { all: readonly string[]; passed: readonly string[]; failed: readonly string[] };
  /** A step after it can make its pass a failure: it then goes by its failure way with nothing handed over. */
  mayFailAfter?: boolean;
  /** A command with an exit code that ends the run there. Read only with `outputs`. */
  mayEnd?: boolean;
  /**
   * Which one of its open ways a pass takes, where Kestrel picks: the first as written, or one marked pass first. All of
   * them when absent, since an agent or a person chooses. Read only where a condition names an output, so a definition
   * without one is judged as it always was.
   */
  picks?: 'first' | 'marked';
}

/** A field's values that matter to the conditions: those they name, one standing for every other, and none when unanswered. */
function domainOf(field: Field, ref: string, conditions: readonly Condition[], always: boolean, asBefore = false): (AnswerValue | undefined)[] {
  const named = new Set<unknown>();
  const walk = (c: Condition): void => {
    if ('all' in c) return c.all.forEach(walk);
    if ('any' in c) return c.any.forEach(walk);
    if ('not' in c) return walk(c.not);
    if (c.field !== ref) return;
    if ('equals' in c) named.add(c.equals);
    if ('includes' in c) named.add(c.includes);
  };
  conditions.forEach(walk);
  const none = always ? [] : [undefined];
  if (field.kind === 'toggle') return [true, false];
  if (field.kind === 'choice') return [...field.values!.map((v) => v.id), ...none];
  if (field.kind === 'choices') {
    const ids = field.values!.map((v) => v.id);
    const shown = ids.filter((id) => named.has(id));
    const other = ids.find((id) => !named.has(id));
    const pool = other ? [...shown, other] : shown;
    const sets: string[][] = [];
    for (let mask = 0; mask < 1 << pool.length; mask++) sets.push(pool.filter((_, i) => mask & (1 << i)));
    return always && field.required ? sets.filter((set) => set.length > 0) : sets;
  }
  // text and number: each value named, one that is none of them, and unanswered.
  const other = field.kind === 'number' ? otherNumber(field, named, asBefore) : '\u0000other';
  return [...named as Set<AnswerValue>, ...(other === undefined ? [] : [other]), ...none];
}

/**
 * A number the field takes that no condition names, or undefined when they name them all. A whole one where there is one,
 * else one between two of those named. `asBefore`: whole steps only, as definitions were checked before fractions counted.
 */
function otherNumber(field: Field, named: ReadonlySet<unknown>, asBefore: boolean): number | undefined {
  const min = field.min!;
  const max = field.max!;
  const first = field.whole ? Math.ceil(min) : min;
  // One more step than there are names finds a free one, if steps of one can.
  for (let i = 0; i <= named.size; i++) if (first + i <= max && !named.has(first + i)) return first + i;
  if (asBefore || field.whole) return undefined;
  if (!named.has(max)) return max;
  const points = [min, max, ...[...named].filter((v): v is number => typeof v === 'number')].sort((a, b) => a - b);
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1]!, points[i]!];
    const mid = a / 2 + b / 2;
    if (mid > a && mid < b) return mid;
  }
  return undefined;
}

/** A combination in words: each field's label and value, for a refusal. */
function comboWords(combo: FlatAnswers, scope: FieldScope): string {
  const parts = Object.entries(combo).map(([ref, v]) => {
    const field = scope.get(ref)!;
    if (v === '\u0000other') return `"${field.label}" answered otherwise`;
    return `"${field.label}" ${v === undefined ? 'not answered' : answerWords(field, v)}`;
  });
  return parts.length ? `with ${parts.join(', ')}` : 'always';
}

/**
 * Why some combination of answers the conditions depend on strands a stage, or null. Checked for every combination:
 * a stage left out by its `only` passes through by its first open pass way, which it must have; every stage entered
 * has an open way to go on by; from every stage reached the end can be reached; and a gate that picks its own way has
 * exactly one way open. `always`: references answered in every run (a required option, or one with a default).
 * Refused, with the reason, when the combinations number more than COMBINATIONS_MAX.
 */
export function strandedProblem(start: string, stages: Readonly<Record<string, CheckedStage>>, scope: FieldScope, always: ReadonlySet<string>): string | null {
  return strandedDetail(start, stages, scope, always)?.message ?? null;
}

/** `stored`: a definition read back, which is not refused for a fraction no way takes: it was saved before that was seen. */
export function strandedDetail(start: string, stages: Readonly<Record<string, CheckedStage>>, scope: FieldScope, always: ReadonlySet<string>, stored = false): { message: string; path: string } | null {
  const conditions = Object.values(stages).flatMap((s) => [...(s.only ? [s.only] : []), ...s.to.flatMap((t) => (t.if ? [t.if] : []))]);
  if (conditions.length === 0) return null;
  const refs = [...new Set(conditions.flatMap(refsOf))].sort();
  const byOutputs = refs.some((ref) => Object.values(stages).some((s) => s.outputs?.includes(ref) || s.reads?.all.includes(ref)));
  const byState = byOutputs || Object.values(stages).some((s) => s.to.some((t) => t.on === 'fail' && t.if));
  // There, what a gate always answers is there only once it was answered: a way may go round the gate, or leave it out.
  const later = new Set(byState ? Object.values(stages).flatMap((s) => s.renews ?? []) : []);
  // A required option with a blank default is taken unanswered; the check as it was before never saw that.
  const sure = (ref: string): boolean => always.has(ref) && !later.has(ref) && (!byState || !passable(scope.get(ref)!, undefined));
  const domains = refs.map((ref) => domainOf(scope.get(ref)!, ref, conditions, sure(ref), stored && !byState));
  const count = domains.reduce((n, d) => n * Math.max(1, d.length), 1);
  if (count > COMBINATIONS_MAX) return { path: "conditions", message: `conditions: they depend on ${count} combinations of answers (${refs.join(', ')}), more than the ${COMBINATIONS_MAX} Kestrel checks. Use fewer fields or values in conditions, so every combination can be checked.` };
  if (byState) return strandedByState(start, stages, scope, refs, domains, count, refs.flatMap((ref, i) => (always.has(ref) && later.has(ref) ? [i] : [])));
  const index = refs.map(() => 0);
  for (let n = 0; n < count; n++) {
    const combo: Record<string, AnswerValue | undefined> = {};
    refs.forEach((ref, i) => (combo[ref] = domains[i]![index[i]!]));
    const problem = comboProblem(start, stages, combo);
    if (problem) return { path: problem.where, message: `${problem.where}: ${comboWords(combo, scope)}, ${problem.what}` };
    for (let i = 0; i < index.length; i++) {
      index[i]! += 1;
      if (index[i]! < domains[i]!.length) break;
      index[i] = 0;
    }
  }
  return null;
}

/** The ways of a stage that are open for these answers; its own references counted as answered. */
const openWays = (s: CheckedStage, combo: FlatAnswers) => s.to.filter((t) => !t.if || holds(t.if, combo));
/** Those a run can take: a failure that chooses its way takes the first open one. */
const takenWays = (s: CheckedStage, open: readonly CheckedStage['to'][number][]): CheckedStage['to'][number][] => {
  if (!s.to.some((t) => t.on === 'fail' && t.if)) return [...open];
  const fail = open.find((t) => t.on === 'fail');
  return open.filter((t) => t.on !== 'fail' || t === fail);
};
const isPass = (t: { on?: 'pass' | 'fail' }): boolean => t.on !== 'fail';
function comboProblem(start: string, stages: Readonly<Record<string, CheckedStage>>, combo: FlatAnswers): { where: string; what: string } | null {
  const next = new Map<string, string[]>();
  for (const [id, s] of Object.entries(stages)) {
    const open = openWays(s, combo);
    if (s.only && !holds(s.only, combo)) {
      const way = passThrough(open);
      if (!way) return { where: `stages.${id}.only`, what: 'it is left out and has no open way to pass on by.' };
      next.set(id, [way.stage]);
      continue;
    }
    if (!open.some(isPass)) return { where: `stages.${id}.to`, what: 'none of its ways is open.' };
    if (s.picksOwnWay && open.length !== 1) return { where: `stages.${id}.to`, what: `${open.length} of its ways are open, and a gate that picks its own way needs exactly one.` };
    next.set(id, takenWays(s, open).map((t) => t.stage));
  }
  // Reached from the start, and each with a way to the end.
  const reached = new Set([start]);
  const queue = [start];
  while (queue.length) for (const to of next.get(queue.shift()!) ?? []) if (to !== 'end' && !reached.has(to)) (reached.add(to), queue.push(to));
  const ends = new Set<string>();
  let grew = true;
  while (grew) {
    grew = false;
    for (const [id, tos] of next) if (!ends.has(id) && tos.some((t) => t === 'end' || ends.has(t))) (ends.add(id), (grew = true));
  }
  const stuck = [...reached].find((id) => !ends.has(id));
  return stuck ? { where: `stages.${stuck}`, what: 'there is no way from this stage to the end.' } : null;
}

// ---- with what stages hand over ----------------------------------------------------------------------------------------

/** What a session stage's report always answers (workflow-run.ts `stageOutcome`): the rest only where a card was shown. */
const SESSION_ALWAYS_ANSWERS = ['outcome', 'sentBack', 'failures'];

/** Whether a field can come to this value: a required one is there, and one with a default never missing, unless that default is blank. */
const passable = (field: Field, value: AnswerValue | undefined): boolean => {
  if (isAnswered(value)) return true;
  const fallback = defaultOf(field);
  return fallback === undefined ? !field.required : !isAnswered(fallback);
};

/**
 * Whether some values a stage may hand over (`own`, its outputs by reference) open a way with this condition, every
 * other answer as it stands: which way a person may name when the stage is skipped. A definition's combinations are
 * bounded when it is read, and these are among them.
 */
export function canOpen(condition: Condition, answers: FlatAnswers, own: FieldScope): boolean {
  const refs = refsOf(condition).filter((ref) => own.has(ref));
  const values = refs.map((ref) => domainOf(own.get(ref)!, ref, [condition], false).filter((v) => passable(own.get(ref)!, v)));
  const tryFrom = (i: number, over: FlatAnswers): boolean =>
    i === refs.length ? holds(condition, over) : values[i]!.some((v) => tryFrom(i + 1, { ...over, [refs[i]!]: v }));
  return tryFrom(0, answers);
}

/**
 * The check where a condition names a value a stage hands over, or a failure way has one. A state is a stage and one value for every reference,
 * numbered as `n` (each reference's place in its domain, in mixed radix). A stage entered loses its own outputs; a pass
 * sets them anew, to any the fields allow, and a failure leaves them unset. What else a stage answers (`renews`) is unset
 * until it is first left, and new each time after: a session answers when it passes and when it fails, a gate when it is
 * answered, an action only when it passes, so one that fails leaves what it read before. Every other reference stays as it
 * is. What a stage will replace is no part of the state it is entered in, so a loop back to it is one state and not one
 * for each value it had.
 *
 * Every stage must have a way open for every combination, reached or not, since a person may skip a stage. Only what a
 * gate always answers (`gated`, places in `refs`) is taken as there in that, and looked at unset where a run can be so.
 */
function strandedByState(start: string, stages: Readonly<Record<string, CheckedStage>>, scope: FieldScope, refs: readonly string[], domains: readonly (AnswerValue | undefined)[][], count: number, gated: readonly number[]): { message: string; path: string } | null {
  const fields = refs.map((ref) => scope.get(ref)!);
  const strides: number[] = [];
  domains.reduce((stride, d, i) => ((strides[i] = stride), stride * Math.max(1, d.length)), 1);
  const placeOf = (n: number, i: number): number => Math.floor(n / strides[i]!) % domains[i]!.length;
  const placed = (n: number, i: number, at: number): number => n + (at - placeOf(n, i)) * strides[i]!;
  /** Where a reference stands with nothing answered: unset, a toggle's off, no choices (read only for what a stage answers). */
  const unset = domains.map((d) => Math.max(0, d.findIndex((v) => v === undefined || v === false || (Array.isArray(v) && v.length === 0))));
  const combos = Array.from({ length: count }, (_, n): FlatAnswers => Object.fromEntries(refs.map((ref, i) => [ref, domains[i]![placeOf(n, i)]])));
  const ids = Object.keys(stages);
  const among = (of: (s: CheckedStage) => readonly string[] | undefined) => new Map(ids.map((id) => [id, refs.flatMap((ref, i) => (of(stages[id]!)?.includes(ref) ? [i] : []))]));
  const own = among((s) => s.outputs);
  const renewed = among((s) => s.renews);
  const readPassed = among((s) => s.reads?.passed);
  const readFailed = among((s) => s.reads?.failed);
  const readAfter = among((s) => s.reads?.all);
  const without = (n: number, id: string): number => [...own.get(id)!, ...readAfter.get(id)!].reduce((m, i) => placed(m, i, unset[i]!), n);
  const leftOut = (id: string, n: number): boolean => !!stages[id]!.only && !holds(stages[id]!.only!, combos[n]!);
  /** An action that fails leaves what it answered before, so that is part of the state it is entered in. */
  const keeps = (id: string): boolean => stages[id]!.kind === 'action';
  const cleared = (n: number, id: string): number => renewed.get(id)!.reduce((m, i) => placed(m, i, 0), without(n, id));
  /** The state a stage is entered in: one left out answers nothing, so what it answered before stands. */
  const entered = (id: string, n: number): number => (id === 'end' || leftOut(id, n) ? n : keeps(id) ? without(n, id) : cleared(n, id));
  /** Whether a stage left this way can have answered so: a session always says what it came to, and "failed" only when it failed. */
  const renews = (id: string, i: number, v: AnswerValue | undefined, passed: boolean): boolean => {
    if (stages[id]!.kind !== 'session') return passable(fields[i]!, v);
    if (refs[i] === `${id}.outcome`) return v !== undefined && (v === 'failed') !== passed;
    return v !== undefined || !SESSION_ALWAYS_ANSWERS.some((field) => refs[i] === `${id}.${field}`);
  };
  const spread = (ns: number[], i: number, may: (v: AnswerValue | undefined) => boolean): number[] => ns.flatMap((m) => domains[i]!.flatMap((v, at) => (may(v) ? [placed(m, i, at)] : [])));
  /** What its steps may have read by then: an "on failure" step reads nothing of a stage that passed. */
  const stepsRead = (ns: number[], id: string, passed: boolean): number[] => (passed ? readPassed : readFailed).get(id)!.reduce((all, i) => spread(all, i, () => true), ns);
  /** Every state the stage can be left in, passed or failed, from the one it was entered in (an action's failure changes none). */
  const left = (n: number, id: string, passed: boolean, failedLater = false): number[] => {
    const handed = passed ? own.get(id)!.reduce((ns, i) => spread(ns, i, (v) => passable(fields[i]!, v)), [n]) : [n];
    return stepsRead(renewed.get(id)!.reduce((ns, i) => spread(ns, i, (v) => renews(id, i, v, passed)), handed), id, passed && !failedLater);
  };
  /** The states a stage fails in once it had passed, by a step after it: an action keeps what it answered, and nothing is handed over. */
  const failedAfter = (n: number, id: string): number[] => (stages[id]!.mayFailAfter && keeps(id) ? left(n, id, true, true) : []);
  const said = (where: string, n: number, what: string, hidden: readonly number[] = []) => ({ path: where, message: `${where}: ${comboWords(Object.fromEntries(Object.entries(combos[n]!).filter(([ref]) => !hidden.some((i) => refs[i] === ref))), scope)}, ${what}` });

  /** What is wrong with a stage's ways where it is left out, or passed, with these values. */
  const shut = (id: string, n: number): { message: string; path: string } | null => {
    const s = stages[id]!;
    if (leftOut(id, n)) return passThrough(openWays(s, combos[without(n, id)]!)) ? null : said(`stages.${id}.only`, n, 'it is left out and has no open way to pass on by.');
    const open = openWays(s, combos[n]!);
    if (!open.some(isPass)) return said(`stages.${id}.to`, n, 'none of its ways is open. What a stage hands over or answers may be missing: give the stage a last way with no "if".');
    return s.picksOwnWay && open.length !== 1 ? said(`stages.${id}.to`, n, `${open.length} of its ways are open, and a gate that picks its own way needs exactly one.`) : null;
  };
  for (let n = 0; n < count; n++) {
    if (!gated.every((i) => passable(fields[i]!, domains[i]![placeOf(n, i)]))) continue;
    for (const id of ids) {
      if (!leftOut(id, n) && !own.get(id)!.every((i) => passable(fields[i]!, domains[i]![placeOf(n, i)]))) continue;
      const problem = shut(id, n);
      if (problem) return problem;
    }
  }

  const picked = (s: CheckedStage, open: CheckedStage['to'][number][]) => (s.picks === 'first' ? open.find(isPass)! : passThrough(open)!);
  const passes = (id: string, ms: readonly number[]): [string, number][] => ms.flatMap((m) => {
    const s = stages[id]!;
    const open = openWays(s, combos[m]!);
    return (s.picks ? [picked(s, open)] : open.filter(isPass)).map((t): [string, number] => [t.stage, m]);
  });
  /** Where a stage goes but by passing, which the walk below follows from `cleared` values. */
  const others = (id: string, n: number): [string, number][] => {
    const s = stages[id]!;
    if (leftOut(id, n)) return [[picked(s, openWays(s, combos[without(n, id)]!)).stage, n]];
    const fail = openWays(s, combos[n]!).find((t) => !isPass(t));
    return [
      ...(s.mayEnd ? [['end', n] as [string, number]] : []),
      ...(fail ? [...(keeps(id) ? stepsRead([n], id, false) : left(n, id, false)), ...failedAfter(n, id)].map((m): [string, number] => [fail.stage, m]) : []),
    ];
  };
  // Every state a run can be in, from the start with nothing answered yet; then those the end can be reached from. A
  // state is one number: its stage's place times `count`, and its values; the end is -1. A stage's passing is a state of
  // its own, numbered behind all of those: what it answered before does not matter to it, so it is followed once.
  const place = new Map(ids.map((id, i) => [id, i]));
  const reached = new Set<number>();
  const cameFrom = new Map<number, number[]>();
  const goTo = (to: number, from: number | null): void => {
    if (from !== null) {
      const before = cameFrom.get(to);
      if (!before) cameFrom.set(to, [from]);
      else if (before.at(-1) !== from) before.push(from);
    }
    if (to >= 0) reached.add(to);
  };
  const enter = (id: string, given: number, from: number | null): void => goTo(id === 'end' ? -1 : place.get(id)! * count + entered(id, given), from);
  const passing = ids.length * count;
  const answered = [...own.values(), ...renewed.values(), ...readAfter.values()].flat();
  for (let n = 0; n < count; n++) if (answered.every((i) => placeOf(n, i) === unset[i])) enter(start, n, null);
  for (const at of reached) {
    const n = at % count;
    const id = ids[Math.floor(at / count) % ids.length]!;
    if (at >= passing) {
      const ms = left(n, id, true);
      for (const m of ms) {
        const problem = shut(id, m);
        if (problem) return problem;
      }
      for (const [to, m] of passes(id, ms)) enter(to, m, at);
    } else {
      const problem = leftOut(id, n) ? shut(id, n) : null;
      if (problem) return problem;
      for (const [to, m] of others(id, n)) enter(to, m, at);
      if (!leftOut(id, n)) goTo(passing + place.get(id)! * count + cleared(n, id), at);
    }
  }
  const ends = new Set<number>([-1]);
  for (const at of ends) for (const from of cameFrom.get(at) ?? []) ends.add(from);
  const stuck = [...reached].find((at) => at < passing && !ends.has(at));
  if (stuck === undefined) return null;
  const id = ids[Math.floor(stuck / count)]!;
  return said(`stages.${id}`, stuck % count, 'there is no way from this stage to the end.', leftOut(id, stuck % count) || keeps(id) ? [] : renewed.get(id)!);
}
