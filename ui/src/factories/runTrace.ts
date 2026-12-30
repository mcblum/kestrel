// A run's history as its page draws it (design/run-trace): every visit oldest first with its mark, attempt, recorded
// time, whole report (or that none was recorded) and where it went, then the step the run is on now. Pure.
import { attemptOf, sessionOfStage, stepHeadline, type Run, type RunStep } from '@kestrel/agent-contract/workflows';
import { indentJson } from './indentJson.ts';
import type { StageRan, StageSpend } from '@kestrel/agent-contract/workflows';
import { END, isSessionStage, stageKind } from '@kestrel/agent-contract/workflows';
import { visitStepsWords, type StepRow } from '@kestrel/factories';
import { leadOf } from '../runLinks.ts';
import { isSessionOrigin, needsYou, runStatus } from './floorModel.ts';
import { historyOf, type HistoryLine } from './runHistory.ts';

export type MarkTone = 'done' | 'warned' | 'failed' | 'waiting' | 'live' | 'quiet';

/** What a recorded visit came to, as its mark says it. */
export function stepTone(outcome: RunStep['outcome']): MarkTone {
  if (outcome === 'failed' || outcome === 'exited' || outcome === 'timed out' || outcome === 'no report' || outcome === 'blocked') return 'failed';
  if (outcome === 'asked') return 'waiting';
  if (outcome === 'stopped' || outcome === 'skipped' || outcome === 'left out' || outcome === 'declined') return 'quiet';
  return 'done';
}

/** A visit's outcome in words, for its mark's name and the first words of its report. */
export const STEP_WORDS: Record<RunStep['outcome'], string> = {
  done: 'Done', passed: 'Passed', answered: 'Answered', replied: 'Answered', failed: 'Failed', exited: 'Command failed',
  'timed out': 'Timed out', 'no report': 'No report', blocked: 'Blocked', asked: 'Asked you', skipped: 'Skipped',
  'left out': 'Left out', declined: 'Put away', stopped: 'Stopped',
};

/** Whether a run that stopped was stopped by a visit that failed. */
export function endedInFailure(run: Run): boolean {
  const last = run.history.at(-1);
  return run.state === 'stopped' && !!last && stepTone(last.outcome) === 'failed';
}

export interface TraceEvent {
  /** The visit's identity, the same while it is under way, as the run updates, once it reports and as history is trimmed (`visitKey`). */
  key: string;
  /** The stage's id in the run's definition. */
  stage: string;
  title: string;
  /** The visit's one line, as its card shows it: the headline the stage reported, else a clipped first sentence. */
  headline: string;
  /** The recorded outcome, or null for the step the run is on now. */
  step: RunStep['outcome'] | null;
  /** The line under the title: the first line of what was reported. */
  line: string;
  /** The whole report, or null when the visit recorded none. */
  report: string | null;
  command?: { code: string; output: string };
  outcome: string;
  tone: MarkTone;
  attempt: number;
  at: number;
  session: string | null;
  next: string | null;
  /** The step the run is on now, not a recorded outcome. */
  live: boolean;
  /** The steps after the stage's work, as they stand or came out; empty for a visit without any. */
  steps: StepRow[];
  /** What its card says of them: how many there were, that they are under way, or how many failed. */
  stepsLine: { words: string; failed: boolean } | null;
  /** What the visit's session ran on, as the run recorded it; null for a gate, a command, an action or an older run. */
  ran: StageRan | null;
  /** What it spent, where its agent reported it (a stopped visit's from its stage's record); null otherwise. */
  usage: StageSpend | null;
}

function liveTone(run: Run): MarkTone {
  const status = runStatus(run);
  if (needsYou(status)) return 'waiting';
  return status === 'Running' ? 'live' : 'quiet';
}

/** An answered gate's title and where it sent the run, as its receipt says them (WorkflowAskCard's `receiptOf`). */
export type Receipt = (run: Run, step: RunStep) => { title: string; next?: string | null };

// The engine records the exit code and captured output together. A clipped tail may no longer be valid JSON.
export function commandReport(run: Run, step = run.history.at(-1)) {
  const stage = step && run.def.stages[step.stage];
  if (!stage || !('command' in stage.does) || !step) return undefined;
  const summary = step.summary;
  // The engine puts one space between the exit code and the output; the output's own leading whitespace is kept.
  const exit = /^Exit (-?\d+)\. ?/.exec(summary);
  if (!exit) return undefined;
  const output = summary.slice(exit[0].length);
  const code = exit[1]!;
  if (/^\s*[{[]/.test(output)) {
    try { JSON.parse(output); return { code, output: indentJson(output) }; } catch { /* Keep the original text. */ }
  }
  return { code, output };
}

/**
 * What a visit reported, as a run's report shows it: a command's own report (its report file); else, for a command,
 * whether it passed and its exit code, its output being shown with the visit and never as a headline; else its words.
 */
export function stepReportText(run: Run, step: RunStep): string {
  if (step.report?.trim()) return step.report.trim();
  const command = commandReport(run, step);
  if (command) return `Command ${step.outcome === 'passed' ? 'passed' : 'failed'} (exit ${command.code}).`;
  return step.summary.trim();
}

/** What a visit ran on and spent: its line's, or for the step the run is on now, its stage's record of the try under way. */
function ranOfVisit(run: Run, stage: string, step: RunStep | null | undefined): { ran: StageRan | null; usage: StageSpend | null } {
  if (step) return { ran: step.ran ?? null, usage: step.usage ?? null };
  const s = run.def.stages[stage];
  const rec = s && isSessionStage(s) ? run.stages[stage]?.ran : undefined;
  return rec ? { ran: { agent: rec.agent, model: rec.model, ...(rec.effort ? { effort: rec.effort } : {}) }, usage: rec.spent ?? null } : { ran: null, usage: null };
}

/**
 * A history line's stable identity (`TraceEvent.key`), made only of what the line stores, never of its place in the
 * history, so appending a line or trimming the oldest never moves a key to another line. A stamped line is named by the
 * try it was written in (`attemptOf`), which the try under way already has, so a visit keeps its key from start to
 * report. A line inside a try (an ask, its answer, putting it away) or a stage left out adds its outcome and time. A line
 * of an older run, without a stamp, is named by its stage, outcome and time.
 */
const INSIDE_TRY: ReadonlySet<RunStep['outcome']> = new Set(['asked', 'replied', 'declined', 'left out']);
const UNSTAMPED = 'line:';
export function visitKey(run: Run, h: Pick<HistoryLine, 'stage' | 'step'>): string {
  const step = h.step;
  if (!step) return attemptOf(run, h.stage);
  if (!step.attempt) return `${UNSTAMPED}${step.stage}:${step.outcome}@${step.at}`;
  return INSIDE_TRY.has(step.outcome) ? `${step.attempt}:${step.outcome}@${step.at}` : step.attempt;
}

/**
 * Keys made unique, should two lines store the same: a repeat gets its count. Unstamped lines are only ever trimmed from
 * the front, never added, so they are counted from the newest; stamped lines are added at the end, so from the oldest.
 * Either way the count of a line that stays never changes.
 */
function uniqueKeys(keys: readonly string[]): string[] {
  const out = [...keys];
  const count = (indexes: number[]) => {
    const seen = new Map<string, number>();
    for (const i of indexes) {
      const n = (seen.get(keys[i]!) ?? 0) + 1;
      seen.set(keys[i]!, n);
      if (n > 1) out[i] = `${keys[i]}#${n}`;
    }
  };
  const all = keys.map((_, i) => i);
  count(all.filter((i) => !keys[i]!.startsWith(UNSTAMPED)));
  count(all.filter((i) => keys[i]!.startsWith(UNSTAMPED)).reverse());
  return out;
}

/** The events of a run's history, oldest first. */
export function traceOf(run: Run, receipt?: Receipt): TraceEvent[] {
  const name = (stage: string) => run.def.stages[stage]?.name ?? stage;
  const lines = historyOf(run);
  const keys = uniqueKeys(lines.map((h) => visitKey(run, h)));
  return lines.map((h, i): TraceEvent => {
    const step = h.step;
    const answered = step?.outcome === 'answered' && receipt ? receipt(run, step) : null;
    // A visit's own words, even where the history ends the run's last line with its status instead.
    const asks = step && (step.outcome === 'asked' || step.outcome === 'replied' || step.outcome === 'declined');
    const text = (step && !asks && step.summary.trim() ? step.summary : h.text).trim();
    const live = !step;
    const command = step && commandReport(run, step);
    const last = step && step === run.history.at(-1);
    let line = text.split('\n')[0] ?? '';
    if (command && step.report?.trim()) {
      line = step.report.trim().split('\n')[0]!;
    } else if (command) {
      line = last && endedInFailure(run) && run.reason?.includes(`(exit ${command.code})`)
        ? 'Command output' : `Command output · Exit code ${command.code}`;
    } else if (run.state === 'ended' && last && step.summary.trim()) {
      // The finished run already displays this report above the history.
      line = STEP_WORDS[step.outcome];
    }
    const gatePrompt = !step && run.def.stages[h.stage] && stageKind(run.def.stages[h.stage]!.does) === 'gate' ? run.def.stages[h.stage]!.prompt?.split('\n')[0]?.trim() : undefined;
    const headline = !step ? (run.ask?.line ?? run.wait?.line ?? gatePrompt ?? '')
      : command && !step.report?.trim() && !step.headline ? (step.outcome === 'passed' ? 'Command passed' : `Command failed (exit ${command.code})`)
      : stepHeadline(step) || (answered?.title ?? STEP_WORDS[step.outcome]);
    return {
      key: keys[i]!,
      stage: h.stage,
      headline,
      step: step?.outcome ?? null,
      title: answered?.title ?? name(h.stage),
      command,
      line,
      // A command's own words (its report file); its exit code and output are `command`.
      report: command ? step.report?.trim() || null : step ? step.summary.trim() || null : text || null,
      outcome: step ? STEP_WORDS[step.outcome] : text || 'Now',
      tone: step ? stepTone(step.outcome) : liveTone(run),
      attempt: h.tries,
      at: h.at,
      session: h.session,
      next: answered?.next ?? (step?.to ? (step.to === END ? 'Finish' : name(step.to)) : null),
      live,
      steps: h.steps ?? [],
      stepsLine: step ? visitStepsWords(run, step) : null,
      ...ranOfVisit(run, h.stage, step),
    };
  });
}

/** A question can point to a different session without changing who leads the run. */
export function stageSessions(run: Run) {
  const lead = leadOf(run);
  const origin = run.input.kind === 'you' ? run.input.data?.fromRun : null;
  const requester = typeof origin === 'string' && isSessionOrigin(origin) ? origin.slice('session:'.length) : null;
  const stage = run.ask?.session ?? (run.at ? sessionOfStage(run, run.at) : null);
  return { lead, requester, stage };
}
