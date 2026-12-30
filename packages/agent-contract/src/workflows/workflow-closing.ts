// The closing of a visit (workflow-stage-actions design, sections 8.3 to 8.5): once a stage's work is over for good, the
// steps after it run one after another, and only then does the run go where it was going. `Run.closing` holds how the
// work came out, where the run goes next and which step is under way; how each step came out is kept with the visit's own
// line of the history (`RunStep.after`), the one record of it. A run that is closing is still a run under way, so
// nothing else takes its worktree meanwhile. These are the moves on that record; `workflowStep` (workflow-run.ts) makes
// them and picks up where the run goes. Nothing here sends anything. Pure and browser-safe.
import { digestOf } from '../core/sha256.ts';
import { afterFields, AFTER_STEP_MINUTES, AFTER_DEFAULT_RETRIES, ownFields, stepDoes, stepIdOf, stepName, stepNamed, stepWhen, thisScope, THIS_NAMES, VISIT_RESULTS, type AfterStep, type VisitResult } from './workflow-after.ts';
import { attemptOf } from './workflow-attempt.ts';
import { holds, leftOutWords, type FlatAnswers } from './workflow-conditions.ts';
import { givenFor, type AnswerValue, type Answers } from './workflow-fields.ts';
import { withoutFields } from './workflow-outputs.ts';
import { stepAnswers } from './workflow-steps.ts';
import { withTold } from './workflow-told.ts';
import { failWay, flatAnswers } from './workflow-ways.ts';
import { fieldScopeOf, type EndAs, type WorkflowStage } from './workflow.ts';
import type { Landed, Run, RunStep } from './workflow-run.ts';

/** How a step of a visit stands. `not run`: the run was stopped again before it was done. */
export const STEP_STATES = ['waiting', 'running', 'done', 'failed', 'left out', 'not run'] as const;
export type StepState = (typeof STEP_STATES)[number];
/** What one step came to, kept with its visit's line. */
export interface StepLine {
  /** Its short name (`stepIdOf`). */
  id: string;
  state: StepState;
  /** What it did, why it failed or why it was left out; empty while it waits its turn. */
  line: string;
  /** When it was done, failed or was cut short. */
  at?: number;
  /** Which try it is at, or ended with. */
  tries?: number;
}
export const STEP_LINE_MAX = 300;

/** Why a closing ends with the run stopped, and whether a person stopped it. */
export interface ClosingStop {
  reason: string;
  by: 'user' | 'failure';
}

/** A visit whose work is over and whose steps are still to be done. */
export interface Closing {
  stage: string;
  /** The try whose work ended (`attemptOf`): what each step's own record is keyed by. */
  attempt: string;
  result: VisitResult;
  error: string;
  summary: string;
  headline: string;
  /** A command's exit code. */
  exit?: number;
  /** When the work ended. */
  endedAt: number;
  /** Where the run goes next, unless it stops. */
  to: string | null;
  as?: EndAs;
  stop?: ClosingStop;
  /** Stopped while closing, or at the work: only its `always` steps still run. */
  stopping?: true;
  /** The step under way, by its short name; null while none is (paused between two). */
  step: string | null;
  /** What the step under way waits for, in words. */
  wait?: string;
  /** The work turned out done after the run was stopped at it: the stage the run is then stopped at, null for none. */
  landed?: { at: string | null };
}

/** How a visit's work ended, and where the run goes after its steps. */
export type VisitEnd = Pick<Closing, 'result' | 'error' | 'summary' | 'headline'> & Partial<Pick<Closing, 'exit' | 'to' | 'as' | 'stop'>>;

/** How carrying a step out came out. */
export type AfterResult =
  | { outcome: 'done'; line: string; answers?: Answers; told?: string; landed?: Landed }
  | { outcome: 'failed'; reason: string; landed?: Landed }
  /** It cannot be done yet (what it links to is still on its way); it is looked at again until its time is up. */
  | { outcome: 'waiting'; line: string };

const MINUTE = 60_000;
const clip = (s: string, max = STEP_LINE_MAX): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** What a step's carrying out is known by, in what it did outside the run and to a receiver: its visit's try and its name. */
export const stepKeyOf = (attempt: string, step: string): string => `${attempt}#${step}`;

/** Whether a stage's visit is open: its work began and its steps have not. Only a stage with steps has visits that close. */
export const visitOpen = (run: Run, id: string): boolean => {
  const rec = run.stages[id];
  return !!run.def.stages[id]?.after && rec?.enteredAt !== undefined && rec.closed !== attemptOf(run, id);
};

/** The closing a run is in the middle of, with its stage, or null. */
export const closingOf = (run: Pick<Run, 'closing' | 'def'>): { closing: Closing; stage: WorkflowStage } | null => {
  const stage = run.closing ? run.def.stages[run.closing.stage] : undefined;
  return run.closing && stage ? { closing: run.closing, stage } : null;
};

/** Whether a run is on its way to Stopped, its last steps still to be done. */
export const isStopping = (run: Pick<Run, 'state' | 'closing'>): boolean => !!run.closing?.stop && (run.state === 'running' || run.state === 'paused');

// ---- the visit's lines ----------------------------------------------------------------------------------------------------

/** The line of the history that carries a visit's steps, by its place; -1 when it is gone. */
export function closedLineOf(run: Pick<Run, 'history'>, attempt: string): number {
  for (let i = run.history.length - 1; i >= 0; i--) if (run.history[i]!.after && run.history[i]!.attempt === attempt) return i;
  return -1;
}
/** The steps of the visit that is closing, as they stand. */
export const closingSteps = (run: Pick<Run, 'history' | 'closing'>): readonly StepLine[] => (run.closing ? run.history[closedLineOf(run, run.closing.attempt)]?.after ?? [] : []);

const withLineAt = (run: Run, at: number, change: (line: RunStep) => RunStep): Run => (at < 0 ? run : { ...run, history: run.history.map((line, i) => (i === at ? change(line) : line)) });
const withSteps = (run: Run, attempt: string, change: (step: StepLine) => StepLine): Run => withLineAt(run, closedLineOf(run, attempt), (line) => ({ ...line, after: line.after!.map(change) }));
const withStep = (run: Run, attempt: string, id: string, change: Partial<StepLine>): Run => withSteps(run, attempt, (s) => (s.id === id ? { ...s, ...change, ...(change.line !== undefined ? { line: clip(change.line) } : {}) } : s));

const runsOn = (step: AfterStep, c: Pick<Closing, 'result' | 'stopping'>): boolean => {
  const on = stepWhen(step);
  if (on === 'always') return true;
  if (c.stopping) return false;
  return on === 'pass' ? c.result === 'passed' : c.result === 'failed' || c.result === 'timed out';
};
const whyNot = (c: Pick<Closing, 'result' | 'stopping'>): string =>
  `Left out · ${c.result === 'skipped' ? 'the stage was skipped' : c.stopping ? 'the run was stopped' : c.result === 'passed' ? 'the stage passed' : 'the stage failed'}`;

/** The steps brought in line with how the visit now stands: those not begun wait or are left out, as their `on` says. */
function sorted(run: Run): Run {
  const at = closingOf(run)!;
  const c = at.closing;
  return withSteps(run, c.attempt, (s) => {
    const index = at.stage.after!.findIndex((step, i) => stepIdOf(step, i) === s.id);
    const step = at.stage.after![index];
    if (!step || (s.state !== 'waiting' && s.state !== 'left out')) return s;
    if (!runsOn(step, c)) return s.state === 'waiting' ? { ...s, state: 'left out', line: whyNot(c) } : s;
    // A failure step was left out while the stage counted as passed; any other left out was so by its own condition.
    return s.state === 'left out' && stepWhen(step) === 'fail' ? { id: s.id, state: 'waiting', line: '' } : s;
  });
}

// ---- opening and closing -----------------------------------------------------------------------------------------------------

/** A stage with steps begins a visit: when, and how long it had worked before, so its steps can say how long this one took. */
export function openVisit(run: Run, id: string, now: number): Run {
  const rec = run.stages[id];
  if (!run.def.stages[id]?.after || !rec || rec.enteredAt !== undefined) return run;
  return { ...run, stages: { ...run.stages, [id]: { ...rec, enteredAt: now, workedBefore: rec.tally?.workMs ?? 0 } } };
}

/**
 * A run whose stage's work just answered: which try did, for a stage with steps. Its fields may still hold what an earlier
 * try or visit answered, which later stages read and a step never takes for this one's (`ownAnswered`).
 */
export function withAnswered(run: Run, id: string): Run {
  return run.def.stages[id]?.after && run.stages[id] ? { ...run, stages: { ...run.stages, [id]: { ...run.stages[id]!, answered: attemptOf(run, id) } } } : run;
}
/** Whether what the closing stage's own work answers came from the try that is closing. */
const ownAnswered = (run: Run, c: Closing): boolean => run.stages[c.stage]?.answered === c.attempt;

/** A visit's work is over for good: its steps are laid out on its line, the last written for the stage, none begun yet. */
export function beginClosing(run: Run, id: string, now: number, end: VisitEnd): Run {
  const steps = run.def.stages[id]!.after!;
  const attempt = attemptOf(run, id);
  const { to = null, stop, ...came } = end;
  const closing: Closing = { stage: id, attempt, ...came, endedAt: now, to: stop ? null : to, ...(stop ? { stop } : {}), ...(came.result === 'stopped' ? { stopping: true as const } : {}), step: null };
  const last = run.history.map((h) => h.stage).lastIndexOf(id);
  const laid = withLineAt(run, last, (line) => ({ ...line, attempt, after: steps.map((step, i): StepLine => ({ id: stepIdOf(step, i), state: 'waiting', line: '' })) }));
  return sorted({ ...laid, at: id, state: 'running', paused: null, held: null, wait: null, ask: null, deadline: null, closing, stages: { ...laid.stages, [id]: { ...laid.stages[id]!, closed: attempt } } });
}

/**
 * On to the next step in order: the first still waiting whose condition holds is under way, with its own time; one whose
 * condition does not hold is left out, saying why. With none left `closing.step` is null.
 */
export function nextStep(given: Run, now: number): Run {
  const at = closingOf(given)!;
  const { attempt } = at.closing;
  let run: Run = { ...given, deadline: null, closing: { ...bare(at.closing), step: null } };
  for (const s of closingSteps(run)) {
    if (s.state !== 'waiting') continue;
    const index = at.stage.after!.findIndex((step, i) => stepIdOf(step, i) === s.id);
    const step = at.stage.after![index]!;
    if (step.if) {
      const answers = closingAnswers(run);
      if (!holds(step.if, answers)) {
        run = withStep(run, attempt, s.id, { state: 'left out', line: `Left out · ${leftOutWords(step.if, answers, thisScope(at.closing.stage, at.stage, index, fieldScopeOf(run.def)), 'step')}` });
        continue;
      }
    }
    return { ...withStep(run, attempt, s.id, { state: 'running', tries: (s.tries ?? 0) + 1 }), deadline: now + AFTER_STEP_MINUTES * MINUTE, closing: { ...run.closing!, step: s.id } };
  }
  return run;
}
const bare = ({ wait: _wait, ...closing }: Closing): Closing => closing;

/** The step a closing run has under way, or null. */
export function stepUnderWay(run: Pick<Run, 'closing' | 'def' | 'history'>): { stage: string; attempt: string; id: string; step: AfterStep; index: number; try: number; name: string } | null {
  const at = closingOf(run);
  if (!at?.closing.step) return null;
  const { step: id, attempt } = at.closing;
  const index = at.stage.after!.findIndex((step, i) => stepIdOf(step, i) === id);
  const step = at.stage.after![index];
  const line = closingSteps(run).find((s) => s.id === id);
  return step && line ? { stage: at.closing.stage, attempt, id, step, index, try: line.tries ?? 1, name: stepName(step) } : null;
}

// ---- how a step came out -------------------------------------------------------------------------------------------------------

/** What came of the step under way: done, tried again, or failed for good. The next step is not begun here. */
export function settleStep(run: Run, result: Exclude<AfterResult, { outcome: 'waiting' }>, now: number): Run {
  const at = stepUnderWay(run)!;
  const { attempt, id, stage, step } = at;
  const free = (r: Run): Run => ({ ...r, deadline: null, closing: { ...bare(r.closing!), step: null } });
  if (result.outcome === 'done') {
    const read = stepAnswers(stepDoes(step), result.answers);
    const kept: Run = Object.keys(read).length > 0 ? { ...run, answers: { ...run.answers, [stage]: { ...run.answers[stage], ...read } } } : run;
    const told = result.told ? withTold(kept, { key: `${stage}:${run.visits}:${id}:${now}`, stage, text: result.told, at: now }) : kept;
    return free(withStep(told, attempt, id, { state: 'done', line: result.line, at: now }));
  }
  // Stopped meanwhile, only an `always` step is tried again.
  if (at.try <= (step.retries ?? AFTER_DEFAULT_RETRIES) && runsOn(step, run.closing!)) return free(withStep(run, attempt, id, { state: 'waiting' }));
  const failed = free(withStep(run, attempt, id, { state: 'failed', line: result.reason, at: now }));
  if (step.required && run.closing!.result === 'passed') return failedByStep(failed, at.name, result.reason);
  const goesOn = run.closing!.stop ? '' : ' The run went on.';
  return withTold(failed, { key: `${stage}:${run.visits}:${id}:${now}`, stage, text: `"${at.name}" after "${run.def.stages[stage]!.name}" failed: ${result.reason}${goesOn}`, at: now });
}

/**
 * A required step failed: the stage, which had passed, has failed for good. What it handed over is taken away, its line
 * says it failed, and the run goes by its failure way or stops; the steps for a failure now run. Its work is not run again.
 */
function failedByStep(run: Run, name: string, reason: string): Run {
  const { closing: c, stage } = closingOf(run)! as { closing: Closing; stage: WorkflowStage };
  const id = c.stage;
  const own = withoutFields(run.answers, id, stage.outputs ?? []);
  const session = 'role' in stage.does || 'agent' in stage.does;
  const answers = session && own[id] ? { ...own, [id]: { ...own[id], outcome: 'failed' } } : own;
  const without: Run = { ...run, answers };
  const way = c.stop ? null : failWay(without, id);
  const rec = run.stages[id]!;
  const { as: _as, ...rest } = c;
  const closing: Closing = {
    ...rest, result: 'failed', error: `"${name}" failed: ${reason}`, to: way?.stage ?? null, ...(way?.as ? { as: way.as } : {}),
    ...(!way && !c.stop ? { stop: { reason: `"${name}" failed after "${stage.name}": ${reason} The stage needs it and has no way for a failure, so the run stopped.`, by: 'failure' as const } } : {}),
  };
  const failed: Run = {
    ...without, closing,
    failedVisits: run.failedVisits?.includes(id) ? run.failedVisits : [...(run.failedVisits ?? []), id],
    stages: { ...run.stages, [id]: { ...rec, ...(rec.report ? { report: { ...rec.report, outcome: 'failed', to: way?.stage ?? null } } : {}) } },
  };
  return sorted(withLineAt(failed, closedLineOf(failed, c.attempt), (line) => ({ ...line, outcome: 'failed', to: way?.stage ?? null })));
}

/** A result that came after its step had been given up on: what it did stands, and its line says so. The run is not moved. */
export function settleLate(run: Run, attempt: string, id: string, result: AfterResult, now: number): Run {
  const line = run.history[closedLineOf(run, attempt)]?.after?.find((s) => s.id === id);
  if (result.outcome !== 'done' || !line || (line.state !== 'not run' && line.state !== 'failed')) return run;
  return withStep(run, attempt, id, { state: 'done', line: `${result.line} (after the run had gone on)`, at: now });
}

/** The step under way ran out of time: a try that failed, naming what it waited for. */
export const lateStep = (run: Run): Extract<AfterResult, { outcome: 'failed' }> => ({ outcome: 'failed', reason: `${run.closing?.wait ? `${run.closing.wait} ` : ''}It was not done in ${AFTER_STEP_MINUTES} minutes.` });

// ---- stopping ----------------------------------------------------------------------------------------------------------------

/** A run stopped while it closes: it ends stopped, and only its `always` steps still run. A failure it was already stopping for keeps its words. */
export const stopClosing = (run: Run, stop: ClosingStop): Run => sorted({ ...run, closing: { ...run.closing!, to: null, stop: run.closing!.stop ?? stop, stopping: true } });

/** Stopped again: the steps not done are not run, the one under way included, and the reason says so once. */
export function cutClosing(run: Run, now: number): Run {
  const at = closingOf(run)!;
  const left = closingSteps(run).filter((s) => s.state === 'waiting' || s.state === 'running');
  const names = left.map((s) => `"${stepName(at.stage.after![at.stage.after!.findIndex((step, i) => stepIdOf(step, i) === s.id)]!)}"`);
  const cut = withSteps(run, at.closing.attempt, (s) => (s.state === 'waiting' ? { ...s, state: 'not run', line: 'Not run · stopped again', at: now } : s.state === 'running' ? { ...s, state: 'not run', line: 'Cut short · stopped again. It may still have been done.', at: now } : s));
  const stop = at.closing.stop!;
  const said = names.length ? ` It was stopped again before ${names.join(', ')} ${names.length === 1 ? 'was' : 'were'} done.` : '';
  return { ...cut, deadline: null, closing: { ...bare(at.closing), stop: { ...stop, reason: `${stop.reason}${said}` }, step: null } };
}

/** Why Retry stage and Skip stage wait while a run closes. */
export function closingRefusal(run: Run): string {
  const steps = closingSteps(run).filter((s) => s.state !== 'left out');
  const done = steps.filter((s) => s.state === 'done' || s.state === 'failed').length;
  return `The run is finishing its steps (${Math.min(done + 1, steps.length)} of ${steps.length}). Wait, or stop it ${isStopping(run) ? 'again ' : ''}to leave the rest out.`;
}

/** The steps that failed in a run, oldest first, for its report and its views: only what its history still holds. */
export const failedSteps = (run: Pick<Run, 'history' | 'def'>): { stage: string; attempt: string; id: string; name: string; line: string }[] =>
  run.history.flatMap((h) => (h.after ?? []).filter((s) => s.state === 'failed').map((s) => {
    const found = stepNamed(run.def.stages[h.stage], s.id);
    return { stage: h.stage, attempt: h.attempt ?? '', id: s.id, name: found ? stepName(found.step) : s.id, line: s.line };
  }));

// ---- `this` ------------------------------------------------------------------------------------------------------------------

/** One short id of a visit: the stage, the visit and a digest of the run with both, safe as a store record's id (at most 64 characters). */
export const visitKey = (run: Pick<Run, 'id' | 'stages'>, stage: string): string => {
  const visit = run.stages[stage]?.runs ?? 1;
  return `${stage}-${visit}-${digestOf([run.id, stage, visit]).slice('sha256:'.length, 'sha256:'.length + 16)}`;
};

const seconds = (ms: number): number => Math.max(0, Math.round(ms / 1_000));

/** What a step reads as `this`, by reference: the visit that is closing. Empty for a run that is not closing. */
export function thisAnswers(run: Run): FlatAnswers {
  const at = closingOf(run);
  if (!at) return {};
  const { closing: c, stage } = at;
  const rec = run.stages[c.stage]!;
  const out: Record<string, AnswerValue | undefined> = {};
  // What its steps read is taken away before every try, so what is there is this one's.
  for (const f of [...(ownAnswered(run, c) ? ownFields(stage) : []), ...stage.after!.flatMap((s) => (s.read ?? []).map((id) => ({ id })))]) if (!THIS_NAMES.has(f.id)) out[f.id] = givenFor(givenFor(run.answers, c.stage), f.id);
  for (const s of closingSteps(run)) if (s.state !== 'waiting' && s.state !== 'running') out[s.id] = s.state === 'done' ? 'passed' : s.state === 'failed' ? 'failed' : 'left out';
  Object.assign(out, {
    id: c.stage, name: stage.name, visit: rec.runs, key: visitKey(run, c.stage), startedAt: new Date(rec.enteredAt ?? c.endedAt).toISOString(),
    result: c.result, error: c.error, summary: c.summary, headline: c.headline, to: c.stop ? '' : c.to ?? '', endedAt: new Date(c.endedAt).toISOString(),
    seconds: seconds(c.endedAt - (rec.enteredAt ?? c.endedAt)), workSeconds: seconds((rec.tally?.workMs ?? 0) - (rec.workedBefore ?? 0)), tries: rec.tries, ...(c.exit !== undefined ? { exit: c.exit } : {}),
  });
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined).map(([id, v]) => [`this.${id}`, v]));
}

/** All a step reads by reference: the run's answers, `this`, and nothing of its own stage that is left from an earlier try. */
export function closingAnswers(run: Run): FlatAnswers {
  const at = closingOf(run);
  if (!at) return flatAnswers(run);
  const { closing, stage } = at;
  // Left from an earlier try is everything under the stage but what its steps read now, whether or not `this` names it (a ticket's key).
  const read = new Set(afterFields(stage).map((f) => f.id));
  const own = Object.fromEntries(Object.entries(givenFor(run.answers, closing.stage) ?? {}).filter(([id]) => read.has(id)));
  return { ...flatAnswers(ownAnswered(run, closing) ? run : { ...run, answers: { ...run.answers, [closing.stage]: own } }), ...thisAnswers(run) };
}

// ---- reading one back ---------------------------------------------------------------------------------------------------------

const obj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const str = (v: unknown, max: number): string => (typeof v === 'string' ? clip(v, max) : '');

/** The steps of a stored history line, or nothing: one that cannot be read is dropped. */
export function stepLinesOf(v: unknown): { after?: StepLine[] } {
  if (!Array.isArray(v)) return {};
  const after = v.slice(0, 40).flatMap((raw): StepLine[] => {
    if (!obj(raw) || typeof raw.id !== 'string' || !raw.id || raw.id.length > 60 || !(STEP_STATES as readonly unknown[]).includes(raw.state)) return [];
    return [{ id: raw.id, state: raw.state as StepState, line: str(raw.line, STEP_LINE_MAX), ...(num(raw.at) !== undefined ? { at: num(raw.at)! } : {}), ...(num(raw.tries) !== undefined ? { tries: num(raw.tries)! } : {}) }];
  });
  return after.length ? { after } : {};
}

/** A stored closing read back, or nothing: one about a stage with no steps, or that says neither where to go nor to stop, is not one. */
export function readClosing(v: unknown, stages: Readonly<Record<string, WorkflowStage>>, textMax: number): { closing?: Closing } {
  if (!obj(v) || typeof v.stage !== 'string' || !Object.hasOwn(stages, v.stage) || !stages[v.stage]!.after || typeof v.attempt !== 'string' || !(VISIT_RESULTS as readonly unknown[]).includes(v.result) || num(v.endedAt) === undefined) return {};
  const target = (to: unknown): string | null => (typeof to === 'string' && (to === 'end' || Object.hasOwn(stages, to)) ? to : null);
  const stop = obj(v.stop) && typeof v.stop.reason === 'string' ? { reason: v.stop.reason, by: v.stop.by === 'user' ? ('user' as const) : ('failure' as const) } : undefined;
  const to = target(v.to);
  if (!stop && to === null) return {};
  return { closing: {
    stage: v.stage, attempt: v.attempt.slice(0, 200), result: v.result as VisitResult, error: str(v.error, textMax), summary: str(v.summary, textMax), headline: str(v.headline, 200),
    ...(num(v.exit) !== undefined ? { exit: num(v.exit)! } : {}), endedAt: num(v.endedAt)!, to: stop ? null : to, ...(v.as === 'failed' || v.as === 'done' ? { as: v.as } : {}),
    ...(stop ? { stop } : {}), ...(v.stopping === true ? { stopping: true as const } : {}), step: typeof v.step === 'string' ? v.step : null,
    ...(typeof v.wait === 'string' && v.wait ? { wait: clip(v.wait) } : {}), ...(obj(v.landed) ? { landed: { at: target(v.landed.at) } } : {}),
  } };
}
