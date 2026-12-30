// Which way a run takes out of a stage, each rule once (workflow-stage-actions design, sections 6.5 and 8.13): the ways
// open for the run's answers, the way a pass takes, the way a failure takes, and whether Kestrel or the agent picks.
// Pure and browser-safe.
import { holds, passThrough, refsOf, type FlatAnswers } from './workflow-conditions.ts';
import type { Answers, AnswerValue } from './workflow-fields.ts';
import { outputRefs, withoutOutputs } from './workflow-outputs.ts';
import { canOpen } from './workflow-stranded.ts';
import type { Run } from './workflow-run.ts';
import type { StageTo, WorkflowStage } from './workflow.ts';

type Answered = Pick<Run, 'def' | 'options' | 'answers'>;
type Routed = Pick<WorkflowStage, 'does' | 'to' | 'outputs'>;

/** The run's answers as conditions read them: its options by id, and each stage's answers as `stage.field`. */
export function flatAnswers(run: Pick<Run, 'options' | 'answers'>): FlatAnswers {
  const flat: Record<string, AnswerValue> = { ...run.options };
  for (const [stage, answers] of Object.entries(run.answers)) for (const [id, v] of Object.entries(answers)) flat[`${stage}.${id}`] = v;
  return flat;
}

const openFor = (stage: Pick<WorkflowStage, 'to'>, flat: FlatAnswers): StageTo[] => stage.to.filter((t) => !t.if || holds(t.if, flat));

/** A stage's ways that are open for the run's answers (`over`: answers laid over them, a gate's being given now). */
export function openWays(run: Answered, id: string, over?: Answers): StageTo[] {
  const stage = run.def.stages[id];
  return stage ? openFor(stage, over ? flatAnswers({ options: run.options, answers: { ...run.answers, [id]: over } }) : flatAnswers(run)) : [];
}

/** Whether a way's condition names what the stage itself hands over. */
const onOwnOutputs = (id: string, stage: Pick<WorkflowStage, 'outputs'>, way: StageTo): boolean => {
  const own = outputRefs(id, stage);
  return own.length > 0 && way.if !== undefined && refsOf(way.if).some((ref) => own.includes(ref));
};

/** A role or agent stage one of whose pass ways tests its own outputs: Kestrel picks its way when it reports done. */
export const routedByOutputs = (id: string, stage: Routed): boolean => ('role' in stage.does || 'agent' in stage.does) && stage.to.some((t) => t.on !== 'fail' && onOwnOutputs(id, stage, t));

/** The way a pass takes among a stage's open ways: in the order written where its outputs route it, else a way marked pass first. */
export const passAmong = (id: string, stage: Routed, open: readonly StageTo[]): StageTo | null => (routedByOutputs(id, stage) ? open.find((t) => t.on !== 'fail') ?? null : passThrough(open));

/** The way a stage's pass takes for the run's answers (a run following a route is the engine's to say). */
export const passWay = (run: Answered, id: string): StageTo | null => (run.def.stages[id] ? passAmong(id, run.def.stages[id], openWays(run, id)) : null);

/** The way a stage left out passes on by: what it handed over in an earlier visit is not this one's, so it does not count. */
export const leftOutWay = (run: Answered, id: string): StageTo | null => {
  const stage = run.def.stages[id];
  return stage ? passWay({ ...run, answers: withoutOutputs(run.answers, id, stage) }, id) : null;
};

/** The way a failure takes: the first failure way that is open. The one place an agent's, a command's and an action's failure asks. */
export const failWay = (run: Answered, id: string): StageTo | null => openWays(run, id).find((t) => t.on === 'fail') ?? null;

/**
 * The ways a person may name when they skip a stage: those open, and those that some values of its own outputs, which it
 * never handed over, would open. A way another answer closes stays closed.
 */
export function skipWays(run: Answered, id: string): StageTo[] {
  const stage = run.def.stages[id];
  if (!stage) return [];
  const open = openWays(run, id);
  const flat = flatAnswers(run);
  const own = new Map((stage.outputs ?? []).map((f) => [`${id}.${f.id}`, f]));
  return stage.to.filter((t) => open.includes(t) || (t.on !== 'fail' && onOwnOutputs(id, stage, t) && canOpen(t.if!, flat, own)));
}

/**
 * What is wrong with a stage's ways as they stand to each other, or null. `lenient`: a definition read back, which may
 * hold two failure ways without a condition from before a failure could choose (the first is the one taken, as then).
 */
export function waysProblem(id: string, stage: Routed, lenient: boolean): { problem: string; path: string } | null {
  const at = (i: number, part: string) => `stages.${id}.to[${i}]${part}`;
  const fails = stage.to.flatMap((t, i) => (t.on === 'fail' ? [{ t, i }] : []));
  const last = fails.at(-1);
  if (last?.t.if) return { path: at(last.i, '.if'), problem: `${at(last.i, '.if')}: the last failure way takes no condition, so a failure always has somewhere to go.` };
  const bare = fails.findIndex(({ t }) => !t.if);
  if (bare >= 0 && bare < fails.length - 1 && !(lenient && fails.every(({ t }) => !t.if))) {
    const never = fails[bare + 1]!.i;
    return { path: at(never, ''), problem: `${at(never, '')}: it is never taken, since the failure way before it has no condition. Give each failure way but the last an "if".` };
  }
  if (!routedByOutputs(id, stage)) return null;
  const passes = stage.to.flatMap((t, i) => (t.on === 'fail' ? [] : [{ t, i }]));
  const always = passes.findIndex(({ t }) => !t.if);
  if (always < 0 || always === passes.length - 1) return null;
  const never = passes[always + 1]!.i;
  return { path: at(never, ''), problem: `${at(never, '')}: it is never taken, since the way before it has no condition. A way here tests what this stage hands over, so Kestrel picks the first open way in order and the agent chooses none: write the ways with an "if" first and at most one without, last.` };
}

/** The refusal when an agent names a way where its outputs decide. */
export const KESTREL_ROUTES = 'Kestrel picks where the work goes from the values you hand over, so this stage names no "to". Leave it out and report again.';

/** Failure ways in the format's words (`WORKFLOW_FORMAT_WORDS`). */
export const FAIL_WAYS_WORDS = 'A stage may have more than one way with on "fail": each but the last carries an if (over options and earlier stages, never the stage\'s own outputs, which a failure does not hand over), the last carries none, and a failure takes the first that is open.';

