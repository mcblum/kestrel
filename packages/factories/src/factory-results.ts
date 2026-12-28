// Results (Factories design, section 15, "Results"; drawn in design/factory-results and approved by Matt 2026-12-17):
// scores that cost no model tokens, counted from what runs and the agents' parts already record. One function per table,
// each the one definition of its numbers; the routes call them once per request and the pages only draw what they say.
//
// A workflow's Results count the runs that ended or stopped in a period (by when they ended), across all its versions:
// the period row and the one before, the headline, the Stages table, the Verification line, and with few runs a row
// per run. An agent's count the parts it completed in a period, and set it beside the other agents of its role in the
// same factory. Nothing here calls a model. Pure and browser-safe.
import type { AgentPart } from './agent-parts.ts';
import type { Run, RunEnding, StageTally } from '@kestrel/agent-contract/workflows';
import { FAILED_OUTCOMES } from '@kestrel/agent-contract/workflows';

export const DAY_MS = 86_400_000;
/** The periods the select offers, in days, as drawn: the last 28 days (the default) and the last 7. */
export const RESULT_PERIODS = [28, 7] as const;
export type ResultPeriod = (typeof RESULT_PERIODS)[number];
export const DEFAULT_PERIOD: ResultPeriod = 28;
export const isResultPeriod = (n: unknown): n is ResultPeriod => (RESULT_PERIODS as readonly unknown[]).includes(n);
/**
 * Below this many runs ending in a period the headline gives the plain counts and the page a row per run ("Too few runs
 * ended in this period to compare completion rates."); a period before with fewer gives no change in points either.
 */
export const FEW_RUNS = 10;
/** An agent's share sent back is shown from this many completed parts in the period; below it, "Too few parts". */
export const PEER_SHARE_MIN = 10;
/** The runs counted per period at most, the newest ended first; the page says so when a period has more. */
export const RESULTS_RUNS_MAX = 1_000;
/** The day stage tallies, run endings and part completion times started being recorded (runs and parts from then on). */
export const RECORDED_FROM = '2026-12-17';

/** A period: from `start` (inclusive) to `end` (exclusive), in ms. */
export interface PeriodWindow {
  start: number;
  end: number;
}

/** The period of `days` ending at `until` (the start of the day after the last one counted), and the one before it. */
export function periodWindows(until: number, days: number): { now: PeriodWindow; before: PeriodWindow } {
  const span = days * DAY_MS;
  return { now: { start: until - span, end: until }, before: { start: until - 2 * span, end: until - span } };
}

/** The period in words, in the reader's time zone: "Nov 19 – Dec 16", or "Dec 10 – 16" within one month. */
export function periodLabel(w: PeriodWindow, locale?: string): string {
  const first = new Date(w.start);
  const last = new Date(w.end - 1);
  const month = (d: Date) => d.toLocaleDateString(locale ?? 'en-US', { month: 'short' });
  const sameMonth = first.getMonth() === last.getMonth() && first.getFullYear() === last.getFullYear();
  return `${month(first)} ${first.getDate()} – ${sameMonth ? '' : `${month(last)} `}${last.getDate()}`;
}

// ---- words for numbers, one way everywhere ------------------------------------------------------------------------

/** A time as the tables say it: minutes ("0m", "51m"), and from an hour "1h 02m". */
export function durationText(ms: number | null): string {
  if (ms === null) return '—';
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}

/** A share as drawn: one decimal at most ("12.5%", "20%", "7.1%"). */
export const shareText = (n: number, of: number): string => `${+((100 * n) / of).toFixed(1)}%`;

const median = (values: readonly number[]): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

// ---- how a run ended -------------------------------------------------------------------------------------------------

/** Every stage a visit of the run failed at, by id, in the order they first failed; tried again and passed or not. */
export function failedStages(run: Pick<Run, 'history'> & Partial<Pick<Run, 'failedVisits'>>): string[] {
  // The record outlives the history's trimming; an older run has only what its history still holds.
  return [...new Set((run.failedVisits ?? []).concat(run.history.filter((step) => FAILED_OUTCOMES.has(step.outcome)).map((step) => step.stage)))];
}

/** The stage a failure read from the history (no way said the run failed) is named by: the latest whose last visit failed, or null when none did. */
export function failurePoint(run: Pick<Run, 'history'>): string | null {
  const passed = new Set<string>();
  for (const step of [...run.history].reverse()) {
    if (passed.has(step.stage)) continue;
    if (FAILED_OUTCOMES.has(step.outcome)) return step.stage;
    passed.add(step.stage);
  }
  return null;
}

/**
 * Whether a stage's last visit failed: the run went on past a failure (by the stage's failure way) instead of trying it
 * again until it passed. A stage tried again and passed is not one.
 */
export function leftAFailure(run: Pick<Run, 'history'>): boolean {
  return failurePoint(run) !== null;
}

/**
 * How a run that ended or stopped came out, or null while it is under way. A run that reached the end by a way marked
 * `as: "failed"` failed, and so did one that reached it past a stage whose last visit failed (a check that failed and
 * was investigated did not pass), unless its way to the end was marked `as: "done"` (`endedWell`). Recorded on a run from 2026-12-17 on; an
 * older stopped run is a failure when its last line is a failure at the stage it stopped at, else stopped by a person.
 */
export function endingOf(run: Pick<Run, 'state' | 'at' | 'history'> & Partial<Pick<Run, 'endedAs' | 'endedWell'>>): RunEnding | null {
  if (run.state === 'ended') return run.endedAs === 'failed' || (!run.endedWell && leftAFailure(run)) ? 'failed' : 'done';
  if (run.state !== 'stopped') return null;
  if (run.endedAs === 'failed' || run.endedAs === 'stopped') return run.endedAs;
  const last = run.history.at(-1);
  return last && last.stage === run.at && FAILED_OUTCOMES.has(last.outcome) ? 'failed' : 'stopped';
}

/** When a run that ended or stopped did: recorded from 2026-12-17, else its last change. */
export const endedAtOf = (run: Pick<Run, 'updatedAt'> & Partial<Pick<Run, 'endedAt'>>): number => run.endedAt ?? run.updatedAt;

/** The run's time: from start to end, working (time running, as the workflow's minutes count it), and the rest waiting. */
function runTimes(run: Run): { total: number; working: number; waiting: number } {
  const total = Math.max(0, endedAtOf(run) - run.startedAt);
  const working = Math.min(total, Math.max(0, run.activeMs));
  return { total, working, waiting: total - working };
}

/** The runs of a workflow that ended or stopped in the period, newest ended first, at most RESULTS_RUNS_MAX. */
export function runsEndedIn(runs: readonly Run[], workflowId: string, w: PeriodWindow): { runs: Run[]; capped: boolean } {
  const ended = runs
    .filter((r) => r.workflow.id === workflowId && endingOf(r) !== null && endedAtOf(r) >= w.start && endedAtOf(r) < w.end)
    .sort((a, b) => endedAtOf(b) - endedAtOf(a) || a.id.localeCompare(b.id));
  return { runs: ended.slice(0, RESULTS_RUNS_MAX), capped: ended.length > RESULTS_RUNS_MAX };
}

// ---- the period table ------------------------------------------------------------------------------------------------

export interface PeriodRow extends PeriodWindow {
  runs: number;
  done: number;
  failed: number;
  stopped: number;
  /** Medians per run, null with no run. */
  totalMs: number | null;
  workingMs: number | null;
  waitingMs: number | null;
  /** More runs ended than were counted. */
  capped: boolean;
}

/** One row of the period table: runs ended, done, failed, stopped and the median times per run. */
export function periodRow(runs: readonly Run[], w: PeriodWindow, capped = false): PeriodRow {
  const endings = runs.map((r) => endingOf(r));
  const times = runs.map(runTimes);
  return {
    ...w,
    runs: runs.length,
    done: endings.filter((e) => e === 'done').length,
    failed: endings.filter((e) => e === 'failed').length,
    stopped: endings.filter((e) => e === 'stopped').length,
    totalMs: median(times.map((t) => t.total)),
    workingMs: median(times.map((t) => t.working)),
    waitingMs: median(times.map((t) => t.waiting)),
    capped,
  };
}

/** "180 (90%)": done with its share of the runs, rounded. */
export const doneText = (row: Pick<PeriodRow, 'done' | 'runs'>): string => (row.runs ? `${row.done} (${Math.round((100 * row.done) / row.runs)}%)` : '0');

// ---- the headline ----------------------------------------------------------------------------------------------------

export type WorkflowHeadline =
  | { kind: 'none' }
  /** Too few runs ended to compare: the plain counts. */
  | { kind: 'counts'; done: number; failed: number; stopped: number }
  /** The completion rate in whole percent, and its change in percentage points from the period before (null when that had too few). */
  | { kind: 'rate'; percent: number; change: number | null };

export function workflowHeadline(now: PeriodRow, before: PeriodRow): WorkflowHeadline {
  if (now.runs === 0) return { kind: 'none' };
  if (now.runs < FEW_RUNS) return { kind: 'counts', done: now.done, failed: now.failed, stopped: now.stopped };
  const percent = Math.round((100 * now.done) / now.runs);
  const change = before.runs >= FEW_RUNS ? percent - Math.round((100 * before.done) / before.runs) : null;
  return { kind: 'rate', percent, change };
}

/** The headline in words: "90% done · up 10 percentage points", "1 done · 1 failed", "No runs". */
export function headlineText(h: WorkflowHeadline): string {
  if (h.kind === 'none') return 'No runs';
  if (h.kind === 'counts') return [`${h.done} done`, `${h.failed} failed`, ...(h.stopped ? [`${h.stopped} stopped`] : [])].join(' · ');
  if (h.change === null) return `${h.percent}% done`;
  if (h.change === 0) return `${h.percent}% done · same as the period before`;
  const points = Math.abs(h.change);
  return `${h.percent}% done · ${h.change > 0 ? 'up' : 'down'} ${points} percentage ${points === 1 ? 'point' : 'points'}`;
}

// ---- the Stages table ------------------------------------------------------------------------------------------------

export const STAGE_COLUMNS = ['retries', 'failures', 'workingMs', 'waitingMs', 'asked', 'sentBack'] as const;
export type StageColumn = (typeof STAGE_COLUMNS)[number];

export interface StageRow {
  id: string;
  name: string;
  /** Runs that reached it (each once, however often it was entered). */
  runs: number;
  /** Runs that stopped failing at it. */
  failures: number;
  /** Counted over the runs that reached it and recorded their tallies; null when none did (only runs from before RECORDED_FROM). */
  retries: number | null;
  workingMs: number | null;
  waitingMs: number | null;
  asked: number | null;
  sentBack: number | null;
  /** The columns where this row holds the highest value (ties all marked, zero never); none with few runs. */
  top: StageColumn[];
}

/** The stages in the workflow's order now, then any only older versions had, with their names. */
function stageOrder(order: readonly { id: string; name: string }[], runs: readonly Run[]): { id: string; name: string }[] {
  const seen = new Map(order.map((s) => [s.id, s.name] as const));
  for (const r of runs) for (const id of Object.keys(r.stages)) if (!seen.has(id) && (r.stages[id]?.runs ?? 0) > 0) seen.set(id, r.def.stages[id]?.name ?? id);
  return [...seen].map(([id, name]) => ({ id, name }));
}

/** What the comparison for the bold mark reads: times by the minute as drawn, counts as they are. */
const compared = (column: StageColumn, v: number | null): number => (v === null ? 0 : column === 'workingMs' || column === 'waitingMs' ? Math.round(v / 60_000) : v);

/**
 * The Stages table over the runs of a period: per stage, the runs that reached it, its retries, the runs that failed at it,
 * the median working and waiting time per run (all its visits and retries together), how often it asked the user and how
 * often it was sent back; with `marked`, which value is highest in each column after Runs.
 */
export function stagesTable(order: readonly { id: string; name: string }[], runs: readonly Run[], marked: boolean): StageRow[] {
  const rows = stageOrder(order, runs).flatMap((stage): Omit<StageRow, 'top'>[] => {
    const reached = runs.filter((r) => (r.stages[stage.id]?.runs ?? 0) > 0);
    if (reached.length === 0 && !order.some((s) => s.id === stage.id)) return [];
    const tallies = reached.filter((r) => r.tallied).map((r) => r.stages[stage.id]?.tally ?? null).filter((t): t is StageTally => t !== null);
    const sum = (k: keyof StageTally) => (tallies.length ? tallies.reduce((n, t) => n + t[k], 0) : null);
    return [{
      id: stage.id,
      name: stage.name,
      runs: reached.length,
      failures: reached.filter((r) => r.at === stage.id && endingOf(r) === 'failed').length,
      retries: sum('retries'),
      workingMs: median(tallies.map((t) => t.workMs)),
      waitingMs: median(tallies.map((t) => t.waitMs)),
      asked: sum('asked'),
      sentBack: sum('sentBack'),
    }];
  });
  const highest = Object.fromEntries(STAGE_COLUMNS.map((c) => [c, Math.max(0, ...rows.map((r) => compared(c, r[c])))])) as Record<StageColumn, number>;
  return rows.map((r) => ({ ...r, top: marked ? STAGE_COLUMNS.filter((c) => highest[c] > 0 && compared(c, r[c]) === highest[c]) : [] }));
}

/** How many of the period's runs started before tallies were recorded (their stage columns are left out, and the page says so). */
export const untalliedCount = (runs: readonly Run[]): number => runs.filter((r) => !r.tallied).length;

// ---- the Verification line -------------------------------------------------------------------------------------------

export interface Verification {
  tried: number;
  failed: number;
  worked: number;
}

/** Verify claims over the period's runs: tried (works and fails; "could not try" is never counted), and of them failed. Null with none tried. */
export function verificationOf(runs: readonly Run[]): Verification | null {
  let tried = 0;
  let failed = 0;
  for (const r of runs) {
    if (!r.tallied) continue;
    for (const s of Object.values(r.stages)) {
      tried += s.tally?.claimsTried ?? 0;
      failed += s.tally?.claimsFailed ?? 0;
    }
  }
  return tried ? { tried, failed, worked: tried - failed } : null;
}

// ---- few runs: one row each ------------------------------------------------------------------------------------------

export interface RunRow {
  id: string;
  endedAt: number;
  outcome: RunEnding;
  totalMs: number;
  workingMs: number;
  waitingMs: number;
  /** Over its stages; null for a run from before tallies were recorded. */
  retries: number | null;
  asked: number | null;
}

/** A row per run, newest ended first: when it ended, how, its times, retries and how often it asked the user. */
export function runRows(runs: readonly Run[]): RunRow[] {
  return runs.map((r) => {
    const t = runTimes(r);
    const total = (k: 'retries' | 'asked') => (r.tallied ? Object.values(r.stages).reduce((n, s) => n + (s.tally?.[k] ?? 0), 0) : null);
    return { id: r.id, endedAt: endedAtOf(r), outcome: endingOf(r)!, totalMs: t.total, workingMs: t.working, waitingMs: t.waiting, retries: total('retries'), asked: total('asked') };
  });
}

/** An outcome as the row says it. */
export const OUTCOME_WORDS: Record<RunEnding, string> = { done: 'Done', failed: 'Failed', stopped: 'Stopped' };

// ---- a workflow's Results whole --------------------------------------------------------------------------------------

export interface WorkflowResults {
  days: number;
  now: PeriodRow;
  before: PeriodRow;
  headline: WorkflowHeadline;
  /** Few runs: a row per run in place of the period table's comparison, and no bold marks. */
  few: boolean;
  runs: RunRow[];
  stages: StageRow[];
  verification: Verification | null;
  /** Runs of the period from before tallies were recorded, left out of the stage columns other than Runs and Failures. */
  untallied: number;
}

export function workflowResults(input: { workflowId: string; stages: readonly { id: string; name: string }[]; runs: readonly Run[]; days: number; until: number }): WorkflowResults {
  const w = periodWindows(input.until, input.days);
  const nowRuns = runsEndedIn(input.runs, input.workflowId, w.now);
  const beforeRuns = runsEndedIn(input.runs, input.workflowId, w.before);
  const now = periodRow(nowRuns.runs, w.now, nowRuns.capped);
  const before = periodRow(beforeRuns.runs, w.before, beforeRuns.capped);
  const few = now.runs < FEW_RUNS;
  return {
    days: input.days,
    now,
    before,
    headline: workflowHeadline(now, before),
    few,
    runs: few ? runRows(nowRuns.runs) : [],
    stages: now.runs ? stagesTable(input.stages, nowRuns.runs, !few) : [],
    verification: few ? null : verificationOf(nowRuns.runs),
    untallied: untalliedCount(nowRuns.runs),
  };
}

// ---- an agent's Results ----------------------------------------------------------------------------------------------

/** A part counts as sent back once, however often: its design was sent back, or review findings were handed to it. */
export const partSentBack = (p: Pick<AgentPart, 'sentBack' | 'findings'>): boolean => p.sentBack > 0 || p.findings > 0;
/** When a completed part counts: when it was first done (recorded from 2026-12-17), else its last change. */
export const partDoneAt = (p: Pick<AgentPart, 'at'> & Partial<Pick<AgentPart, 'doneAt'>>): number => p.doneAt ?? p.at;

export interface AgentPeriodRow extends PeriodWindow {
  completed: number;
  sentBack: number;
  claimsTried: number;
  claimsFailed: number;
}

/** One agent's completed parts in a period (all versions), those sent back, and the verify claims tried on them and failed. */
export function agentPeriodRow(parts: readonly AgentPart[], agentId: string, w: PeriodWindow): AgentPeriodRow {
  const done = parts.filter((p) => p.agent === agentId && p.done && partDoneAt(p) >= w.start && partDoneAt(p) < w.end);
  return {
    ...w,
    completed: done.length,
    sentBack: done.filter(partSentBack).length,
    claimsTried: done.reduce((n, p) => n + p.claimsTried, 0),
    claimsFailed: done.reduce((n, p) => n + p.claimsFailed, 0),
  };
}

/** The share sent back as the period table says it: '—' with nothing completed. */
export const periodShareText = (row: Pick<AgentPeriodRow, 'completed' | 'sentBack'>): string => (row.completed ? shareText(row.sentBack, row.completed) : '—');

export interface PeerRow {
  id: string;
  name: string;
  completed: number;
  sentBack: number;
  /** The share sent back, from PEER_SHARE_MIN completed parts; null below. */
  share: number | null;
}

/** The share as the peers table says it: "12.5%", or "Too few parts". */
export const peerShareText = (row: PeerRow): string => (row.share === null ? 'Too few parts' : shareText(row.sentBack, row.completed));

/** The factory an agent fills its role in: its own, else the factory whose projects hold its project's repository. */
export function agentFactory(agent: { def: { factory: string | null; scope: string } }, factories: readonly { id: string; projects: readonly string[] }[]): string | null {
  return agent.def.factory ?? factories.find((f) => f.projects.includes(agent.def.scope))?.id ?? null;
}

/**
 * The agents filling the same role in the same factory, this one included, by share of completed parts sent back in the
 * period (highest first), those with too few parts after them by parts completed.
 */
export function peersTable(agent: { id: string; def: { role: string; factory: string | null; scope: string } }, agents: readonly { id: string; def: { name: string; role: string; factory: string | null; scope: string } }[], factories: readonly { id: string; projects: readonly string[] }[], parts: readonly AgentPart[], w: PeriodWindow): PeerRow[] {
  const home = agentFactory(agent, factories);
  const peers = agents.filter((a) => a.id === agent.id || (a.def.role === agent.def.role && home !== null && agentFactory(a, factories) === home));
  const rows = peers.map((a): PeerRow => {
    const row = agentPeriodRow(parts, a.id, w);
    return { id: a.id, name: a.def.name, completed: row.completed, sentBack: row.sentBack, share: row.completed >= PEER_SHARE_MIN ? row.sentBack / row.completed : null };
  });
  return rows.sort((a, b) => (a.share === null) !== (b.share === null) ? (a.share === null ? 1 : -1) : (b.share ?? 0) - (a.share ?? 0) || b.completed - a.completed || a.name.localeCompare(b.name));
}

export interface AgentResults {
  days: number;
  now: AgentPeriodRow;
  before: AgentPeriodRow;
  /** The role's name, for "Design agents in this factory". */
  roleName: string;
  peers: PeerRow[];
}

/** The agent's headline: "8 of 64 parts sent back", or "No parts completed". */
export const agentHeadlineText = (row: AgentPeriodRow): string => (row.completed ? `${row.sentBack} of ${row.completed} ${row.completed === 1 ? 'part' : 'parts'} sent back` : 'No parts completed');

export function agentResults(input: { agent: { id: string; def: { role: string; factory: string | null; scope: string } }; agents: Parameters<typeof peersTable>[1]; factories: Parameters<typeof peersTable>[2]; parts: readonly AgentPart[]; roleName: string; days: number; until: number }): AgentResults {
  const w = periodWindows(input.until, input.days);
  return {
    days: input.days,
    now: agentPeriodRow(input.parts, input.agent.id, w.now),
    before: agentPeriodRow(input.parts, input.agent.id, w.before),
    roleName: input.roleName,
    peers: peersTable(input.agent, input.agents, input.factories, input.parts, w.now),
  };
}

/** Where a period ends, as a request may name it: within two days of now, else now's (a clock far off is not trusted). */
export function untilOf(raw: unknown, now: number): number {
  const n = typeof raw === 'string' ? Number(raw) : typeof raw === 'number' ? raw : NaN;
  return Number.isFinite(n) && Math.abs(n - now) <= 2 * DAY_MS ? n : now;
}
