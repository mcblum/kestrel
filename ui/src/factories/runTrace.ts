// A run's history as its page draws it (design/run-trace): every visit oldest first with its mark, attempt, recorded
// time, whole report (or that none was recorded) and where it went, then the step the run is on now. Pure.
import { sessionOfStage, type Run, type RunStep } from '@kestrel/agent-contract/shared/workflow-run';
import { indentJson } from './indentJson.ts';
import { END } from '@kestrel/agent-contract/shared/workflow';
import { leadOf } from '../runLinks.ts';
import { isSessionOrigin, needsYou, runStatus } from './floorModel.ts';
import { historyOf } from './runHistory.ts';

export type MarkTone = 'done' | 'failed' | 'waiting' | 'live' | 'quiet';

/** What a recorded visit came to, as its mark says it. */
export function stepTone(outcome: RunStep['outcome']): MarkTone {
  if (outcome === 'failed' || outcome === 'exited' || outcome === 'timed out' || outcome === 'no report' || outcome === 'blocked') return 'failed';
  if (outcome === 'asked') return 'waiting';
  if (outcome === 'skipped' || outcome === 'left out' || outcome === 'declined') return 'quiet';
  return 'done';
}

/** A visit's outcome in words, for its mark's name and the first words of its report. */
export const STEP_WORDS: Record<RunStep['outcome'], string> = {
  done: 'Done', passed: 'Passed', answered: 'Answered', replied: 'Answered', failed: 'Failed', exited: 'Command failed',
  'timed out': 'Timed out', 'no report': 'No report', blocked: 'Blocked', asked: 'Asked you', skipped: 'Skipped',
  'left out': 'Left out', declined: 'Put away',
};

/** Whether a run that stopped was stopped by a visit that failed. */
export function endedInFailure(run: Run): boolean {
  const last = run.history.at(-1);
  return run.state === 'stopped' && !!last && stepTone(last.outcome) === 'failed';
}

export interface TraceEvent {
  key: string;
  title: string;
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
  if (command) return command.code === '0' ? 'Command passed (exit 0).' : `Command failed (exit ${command.code}).`;
  return step.summary.trim();
}

/** The events of a run's history, oldest first. */
export function traceOf(run: Run, receipt?: Receipt): TraceEvent[] {
  const name = (stage: string) => run.def.stages[stage]?.name ?? stage;
  return historyOf(run).map((h, i): TraceEvent => {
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
    return {
      key: `${i}:${h.stage}:${h.at}`,
      title: answered?.title ?? name(h.stage),
      command,
      line,
      report: step ? step.summary.trim() || null : text || null,
      outcome: step ? STEP_WORDS[step.outcome] : text || 'Now',
      tone: step ? stepTone(step.outcome) : liveTone(run),
      attempt: h.tries,
      at: h.at,
      session: h.session,
      next: answered?.next ?? (step?.to ? (step.to === END ? 'Finish' : name(step.to)) : null),
      live,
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
