// The rules behind a run page's stage split (design/stage-split): its height between the flow and the page's foot, which
// visit is the one the run is at now (the only one with Retry and Skip), and how long a visit took when that is known. Pure.
import { failedEndStage, type Run } from '@kestrel/agent-contract/workflows';
import { stageKind } from '@kestrel/agent-contract/workflows';
import type { TraceEvent } from './runTrace.ts';

/** The split's element, which an open card names in `aria-controls`. */
export const STAGE_SPLIT_ID = 'stage-split';

/** The split's least height, the room the flow above always keeps, its share of the page at first, and an arrow key's step. */
export const SPLIT_MIN = 180;
export const UPPER_MIN = 160;
const SPLIT_SHARE = 0.45;
export const SPLIT_STEP = 24;

/** The split's height on a page this tall: the remembered one (or its first share), kept between its limits. */
export function splitHeight(stored: string, page: number): number {
  const most = Math.max(SPLIT_MIN, page - UPPER_MIN);
  const wanted = Number(stored) > 0 ? Number(stored) : Math.round(page * SPLIT_SHARE);
  return Math.round(Math.max(SPLIT_MIN, Math.min(wanted, most)));
}

export const splitMax = (page: number): number => Math.max(SPLIT_MIN, page - UPPER_MIN);

/** The facts column beside a stage's report: its default width, and how narrow and how wide it may be dragged. */
export const FACTS_DEFAULT = 300;
export const FACTS_MIN = 200;
export const FACTS_MAX = 520;

/** What the report beside the facts always keeps, however wide those were dragged on a wider pane. */
export const REPORT_MIN = 240;

/** The facts column's width: the person's, kept within its bounds, or the default until they drag it. */
export function factsWidth(stored: string): number {
  const wanted = Number(stored);
  if (!stored || !Number.isFinite(wanted)) return FACTS_DEFAULT;
  return Math.round(Math.max(FACTS_MIN, Math.min(wanted, FACTS_MAX)));
}

/**
 * Whether a visit is the one the run is at now: the latest visit, of the stage the run stands at, on a run that has not
 * ended. A stopped run is still at its stage (Retry starts it again); an earlier visit of the same stage never is.
 */
export function isCurrentVisit(run: Run, events: readonly TraceEvent[], i: number): boolean {
  const e = events[i];
  return !!e && i === events.length - 1 && run.at !== null && e.stage === run.at && run.state !== 'ended';
}

/** Whether visit `i` is the one whose failure way ended the run as failed: Retry stage reopens the run there. */
export function isFailedEndVisit(run: Run, events: readonly TraceEvent[], i: number): boolean {
  const e = events[i];
  return !!e && i === events.length - 1 && e.stage === failedEndStage(run);
}

const isGate = (run: Run, stage: string): boolean => {
  const s = run.def.stages[stage];
  return !!s && stageKind(s.does) === 'gate';
};

/** Whether the run waits (or is paused waiting) at a workflow gate: its answers are in that stage's split. */
export const atGate = (run: Run): boolean => !!run.at && isGate(run, run.at) && !run.startWait && (run.state === 'waiting' || run.state === 'paused');

/**
 * What the visit the run is at now offers: Retry, Skip; none while paused (Resume first) or held elsewhere. A waiting gate
 * is answered, not retried; a gate the run was stopped at offers Retry, which raises it (and its card) again.
 */
export function visitActions(run: Run, current: boolean, controllable: boolean): { retry: boolean; skip: boolean; primaryRetry: boolean } {
  const none = { retry: false, skip: false, primaryRetry: false };
  // Ended as failed by its stage's failure way: that visit offers Retry, which reopens the run there (`failedEndStage`).
  if (failedEndStage(run)) return current && controllable ? { retry: true, skip: false, primaryRetry: true } : none;
  // Its work is over and its steps are under way: neither tries it again nor goes past it (the engine refuses both).
  if (!current || !controllable || run.closing || run.state === 'paused' || run.state === 'ended' || run.startWait || !run.at) return none;
  const gate = isGate(run, run.at);
  // A card gate is decided on its card, whose own way out never approves; the engine refuses a bare Skip there.
  const cardGate = gate && !!run.def.stages[run.at]?.card;
  const stopped = run.state === 'stopped';
  return { retry: !gate || stopped, skip: !cardGate, primaryRetry: stopped };
}

/**
 * How long a visit took (or, the one under way, has taken so far), from when the run left the visit before it; null when a
 * wait of the user's (a gate, a question asked and answered) is inside it, so the time would not be the stage's own.
 */
export function visitDuration(run: Run, events: readonly TraceEvent[], i: number, now: number): number | null {
  const e = events[i];
  if (!e || isGate(run, e.stage)) return null;
  const from = i === 0 ? run.startedAt : events[i - 1]!.at;
  const to = e.live ? now : e.at;
  const asked = run.history.some((h) => h.stage === e.stage && h.at > from && h.at <= to && (h.outcome === 'asked' || h.outcome === 'replied'));
  if (asked || (e.live && (run.ask || run.state === 'paused')) || to < from) return null;
  return to - from;
}

/** "Under a minute", "4 min", "2 h 5 min". */
export function durationWords(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return 'Under a minute';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}
