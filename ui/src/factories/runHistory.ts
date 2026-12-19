// A run's history as its page lists it (design/factory-flow, "workflow"): each stage it went through, what that
// stage reported, which time the run was at it, and its session; then where it is now. Pure.
import { isSessionStage } from '@kestrel/agent-contract/shared/workflow';
import { FLOW_STATUS_WORDS, flowStatus } from '@kestrel/server/run-live';
import { firstLine, sessionOfStage, type Run, type RunStep } from '@kestrel/agent-contract/shared/workflow-run';

const OUTCOME_WORDS: Record<RunStep['outcome'], string> = { done: 'Done.', failed: 'Failed.', blocked: 'Blocked.', answered: 'Answered.', skipped: 'Skipped.', 'timed out': 'Passed its time limit.', 'no report': 'Ended its turn without a report.', passed: 'Passed.', exited: 'The command failed.', asked: 'Asked you.', replied: 'You answered.', declined: 'Put away unanswered.', 'left out': 'Left out for this run.' };

/** How long a stage waited on the user, as its history says it ("after 3 min"). */
export function waitedText(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return 'within a minute';
  if (minutes < 60) return `after ${minutes} min`;
  const hours = Math.round(minutes / 6) / 10;
  return hours < 48 ? `after ${hours} h` : `after ${Math.round(hours / 24)} days`;
}

/** A history line's words: an ask is part of its stage (asked, then answered and after how long, or put away). */
function lineText(h: RunStep): string {
  if (h.outcome === 'asked') return `Asked you: ${firstLine(h.summary) || 'a question'}`;
  if (h.outcome === 'replied') return `You answered ${waitedText(h.waitedMs ?? 0)}.`;
  if (h.outcome === 'declined') return h.summary ? `Paused: ${h.summary}` : OUTCOME_WORDS.declined;
  return h.summary || OUTCOME_WORDS[h.outcome];
}

const ASK_OUTCOMES: ReadonlySet<RunStep['outcome']> = new Set(['asked', 'replied', 'declined']);

/** A line of the history: the stage, what it reported, which time the run was at it, and its session. */
export interface HistoryLine {
  stage: string;
  text: string;
  tries: number;
  session: string | null;
  /** When it happened: the step's time, or for where the run is now, its last change. */
  at: number;
  /** The step it was drawn from; none for where the run is now. */
  step?: RunStep;
}

/**
 * The history as drawn: each line's try counted as the times the run was at that stage, then where it is now. A
 * run stopped by its stage's last line shows that try once, as Stopped (its reason is the page's notice).
 */
export function historyOf(w: Run): HistoryLine[] {
  const seen = new Map<string, number>();
  const visitOf = (stage: string, at: number): HistoryLine => {
    const s = w.def.stages[stage];
    return { stage, text: '', tries: Math.max(1, (seen.get(stage) ?? 0) + 1), session: s && isSessionStage(s) ? sessionOfStage(w, stage) : null, at };
  };
  const line = (stage: string, text: string, at: number): HistoryLine => {
    const tries = (seen.get(stage) ?? 0) + 1;
    seen.set(stage, tries);
    const s = w.def.stages[stage];
    return { stage, text, tries, session: s && isSessionStage(s) ? sessionOfStage(w, stage) : null, at };
  };
  // An ask and its answer are part of the stage's visit: they say so on their lines and do not count as tries.
  const lines = w.history.map((h) => (ASK_OUTCOMES.has(h.outcome) ? { ...visitOf(h.stage, h.at), text: lineText(h), step: h } : { ...line(h.stage, lineText(h), h.at), step: h }));
  if (!w.at || w.state === 'ended') return lines;
  const status = FLOW_STATUS_WORDS[flowStatus(w)];
  const last = lines.at(-1);
  // Stopped by that last line (it was written in the same step), not by the user or a limit later.
  if (w.state === 'stopped' && last?.stage === w.at && w.history.at(-1)?.at === w.updatedAt) return [...lines.slice(0, -1), { ...last, text: status }];
  return [...lines, line(w.at, status, w.updatedAt)];
}
