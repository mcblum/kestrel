// What Bearings spent, kept as one tally a day (docs/designs/bearings.md, section 6, "What it spent is kept and
// shown"; Matt: "so they can judge if it's worth it"; tokens, not money). Every ask is counted by its kind, agent
// and model, with its tokens as the agent reported them in four numbers kept apart (input, read from the cache,
// written to the cache, output): they are never added into one, because each agent counts them differently. An ask
// that reported no tokens is counted, and said "not reported". Pure.
import type { Agent } from '@kestrel/agent-contract/model';

export const ASK_KINDS = ['read', 'place', 'summary'] as const;
export type AskKind = (typeof ASK_KINDS)[number];

/** Days of tally kept; older days are deleted. */
export const SPEND_DAYS_KEPT = 90;

/** An ask's tokens as the agent reported them; a number it did not report is absent. Null: it reported none. */
export interface AskTokens {
  input?: number;
  cacheRead?: number;
  cacheWrite?: number;
  output?: number;
}

const TOKEN_FIELDS = ['input', 'cacheRead', 'cacheWrite', 'output'] as const;

/** Whether the tokens say anything at all. */
export const reported = (tokens: AskTokens | null): tokens is AskTokens => tokens !== null && TOKEN_FIELDS.some((f) => typeof tokens[f] === 'number');

/** What was spent and bought by one kind of ask, on one agent and model. */
export interface SpendTotals {
  asks: number;
  /** Asks that gave no answer (the agent's error, a time limit). */
  failed: number;
  /** Asks that reported no token count. */
  unreported: number;
  /** Stretches of conversation passed over because no answer about them could be read twice (design section 6). */
  passedOver: number;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  /** What the asks bought: moments kept (reading). */
  moments: number;
}

/** One stored row: a day, a kind of ask, an agent and model. */
export interface SpendRow extends SpendTotals {
  /** The local day, `YYYY-MM-DD`. */
  day: string;
  kind: AskKind;
  agent: Agent;
  /** The model as the ask named it; '' for the agent's default. */
  model: string;
}

export const ZERO_TOTALS: SpendTotals = { asks: 0, failed: 0, unreported: 0, passedOver: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, moments: 0 };

/** The local day of a time, `YYYY-MM-DD`. */
export function localDay(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** One ask, as it is added to the tally. */
export interface AskSpent {
  kind: AskKind;
  agent: Agent;
  model: string;
  tokens: AskTokens | null;
  failed: boolean;
  moments: number;
  /** This answer could not be read, for the second time about its stretch: the stretch is passed over. */
  passedOver?: boolean;
}

const SPEND_NUMBERS = ['asks', 'failed', 'unreported', 'passedOver', 'input', 'cacheRead', 'cacheWrite', 'output', 'moments'] as const satisfies readonly (keyof SpendTotals)[];

/** A stored row read back: a number it lacks (a row kept before that number was) is zero. */
export function spendRowOf(row: SpendRow): SpendRow {
  if (SPEND_NUMBERS.every((k) => typeof row[k] === 'number')) return row;
  return { ...row, ...Object.fromEntries(SPEND_NUMBERS.map((k) => [k, typeof row[k] === 'number' ? row[k] : 0])) };
}

/** The row with one more ask added (a new row when there was none). */
export function addAsk(row: SpendRow | null, day: string, ask: AskSpent): SpendRow {
  const base: SpendRow = row ?? { day, kind: ask.kind, agent: ask.agent, model: ask.model, ...ZERO_TOTALS };
  const t = ask.tokens;
  const has = reported(t);
  return {
    ...base,
    asks: base.asks + 1,
    failed: base.failed + (ask.failed ? 1 : 0),
    unreported: base.unreported + (has ? 0 : 1),
    passedOver: base.passedOver + (ask.passedOver ? 1 : 0),
    input: base.input + (has ? (t.input ?? 0) : 0),
    cacheRead: base.cacheRead + (has ? (t.cacheRead ?? 0) : 0),
    cacheWrite: base.cacheWrite + (has ? (t.cacheWrite ?? 0) : 0),
    output: base.output + (has ? (t.output ?? 0) : 0),
    moments: base.moments + ask.moments,
  };
}

export const sumTotals = (a: SpendTotals, b: SpendTotals): SpendTotals => ({
  asks: a.asks + b.asks,
  failed: a.failed + b.failed,
  unreported: a.unreported + b.unreported,
  passedOver: a.passedOver + b.passedOver,
  input: a.input + b.input,
  cacheRead: a.cacheRead + b.cacheRead,
  cacheWrite: a.cacheWrite + b.cacheWrite,
  output: a.output + b.output,
  moments: a.moments + b.moments,
});

/** One period: by kind of ask, and by agent and model. */
export interface SpendPeriod {
  byKind: Record<AskKind, SpendTotals>;
  byModel: { agent: Agent; model: string; totals: SpendTotals }[];
}

/** What Settings shows: today, the last 7 days and the last 30 (each counting today). */
export interface SpendSummary {
  today: SpendPeriod;
  last7: SpendPeriod;
  last30: SpendPeriod;
}

/** The days, newest first, that the last `n` days are (today first), by `dayOf`. */
export function lastDays(now: number, n: number, dayOf: (ms: number) => string = localDay): string[] {
  const days: string[] = [];
  for (let back = 0; days.length < n && back < n + 3; back += 1) {
    const day = dayOf(now - back * 86_400_000);
    if (!days.includes(day)) days.push(day);
  }
  return days;
}

function periodOf(rows: readonly SpendRow[], days: ReadonlySet<string>): SpendPeriod {
  const byKind = Object.fromEntries(ASK_KINDS.map((k) => [k, ZERO_TOTALS])) as Record<AskKind, SpendTotals>;
  const byModel = new Map<string, { agent: Agent; model: string; totals: SpendTotals }>();
  for (const r of rows) {
    if (!days.has(r.day)) continue;
    byKind[r.kind] = sumTotals(byKind[r.kind], r);
    const key = `${r.agent}|${r.model}`;
    const was = byModel.get(key) ?? { agent: r.agent, model: r.model, totals: ZERO_TOTALS };
    byModel.set(key, { ...was, totals: sumTotals(was.totals, r) });
  }
  return { byKind, byModel: [...byModel.values()].sort((a, b) => b.totals.asks - a.totals.asks || (a.agent + a.model < b.agent + b.model ? -1 : 1)) };
}

/** Today, 7 and 30 days, from the stored rows. */
export function spendSummary(rows: readonly SpendRow[], now: number, dayOf: (ms: number) => string = localDay): SpendSummary {
  return {
    today: periodOf(rows, new Set(lastDays(now, 1, dayOf))),
    last7: periodOf(rows, new Set(lastDays(now, 7, dayOf))),
    last30: periodOf(rows, new Set(lastDays(now, 30, dayOf))),
  };
}

/** Asks made on `day`, of every kind: what the day's limit counts. */
export const asksOn = (rows: readonly SpendRow[], day: string): number => rows.reduce((n, r) => (r.day === day ? n + r.asks : n), 0);
