// Bearings' numbers as settings (docs/designs/bearings.md, section 6, "How it is bounded"; Matt, 2026-11-30: the
// numbers are the user's to set). Each has a default and a range, in one table, as the delegation limits do
// (shared/delegation-limits.ts). The ranges are proposed and may change: change them here only. Pure: the server
// checks what it stores with these, and the page checks what is typed with the same functions.

export const DAILY_STORY_TITLE_LIMIT = 24;

export interface BearingsLimits {
  /** Asks Bearings may make in one day; reached, it waits for the next day. */
  asksADay: number;
  /** Holds back while the agent's current plan window is used past this share, in percent. */
  holdBackPercent: number;
  /** How long a session must be quiet before it is read, in minutes. */
  quietMinutes: number;
  /** The most characters of conversation one ask is given. */
  charsAnAsk: number;
  /** The most moments one reading ask may keep. */
  momentsAnAsk: number;
  /** The most moments a session keeps (the newest win). */
  momentsASession: number;
  /** The most threads that are not done (stage 2). */
  openThreads: number;
  /** Threads on one page of the list (stage 2). */
  threadsAPage: number;
}

export type BearingsLimitKey = keyof BearingsLimits;

interface LimitRow {
  default: number;
  min: number;
  max: number;
  label: string;
  /** Shown plainly in Settings; the rest are under "More limits". */
  plain: boolean;
}

/** The one table: every limit's default, range and words. */
export const BEARINGS_LIMIT_TABLE: Readonly<Record<BearingsLimitKey, LimitRow>> = {
  asksADay: { default: 200, min: 10, max: 2_000, label: 'Asks a day', plain: true },
  holdBackPercent: { default: 80, min: 50, max: 95, label: 'Hold back at this share of the plan', plain: true },
  quietMinutes: { default: 5, min: 1, max: 120, label: 'Quiet minutes before a session is read', plain: true },
  charsAnAsk: { default: 60_000, min: 10_000, max: 120_000, label: 'Characters an ask', plain: false },
  momentsAnAsk: { default: 12, min: 1, max: 20, label: 'Moments an ask', plain: false },
  momentsASession: { default: 300, min: 50, max: 1_000, label: 'Moments a session', plain: false },
  openThreads: { default: 500, min: 50, max: 2_000, label: 'Open threads', plain: false },
  threadsAPage: { default: 10, min: 5, max: 50, label: 'Threads a page', plain: false },
};

export const BEARINGS_LIMIT_KEYS = Object.keys(BEARINGS_LIMIT_TABLE) as readonly BearingsLimitKey[];

export const DEFAULT_BEARINGS_LIMITS: BearingsLimits = Object.fromEntries(BEARINGS_LIMIT_KEYS.map((k) => [k, BEARINGS_LIMIT_TABLE[k].default])) as unknown as BearingsLimits;

/** Asks one session may take in one pass (design section 6: "at most 4 asks a session a pass"). Not a setting. */
export const ASKS_A_SESSION_A_PASS = 4;

/** Why `value` cannot be the limit `key`, or null when it can. */
export function bearingsLimitProblem(key: BearingsLimitKey, value: unknown): string | null {
  const { min, max, label } = BEARINGS_LIMIT_TABLE[key];
  if (typeof value !== 'number' || !Number.isInteger(value)) return `${label} must be a whole number from ${min} to ${max}.`;
  if (value < min || value > max) return `${label} must be from ${min} to ${max}; ${value} is outside that.`;
  return null;
}

/** A change sent by the page, checked strictly: only known limits, each in range; or the first problem. */
export function checkBearingsLimits(raw: unknown, before: BearingsLimits): { ok: true; limits: BearingsLimits } | { ok: false; reason: string } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, reason: 'limits must be an object of numbers.' };
  const values = raw as Record<string, unknown>;
  for (const key of Object.keys(values)) if (!(BEARINGS_LIMIT_KEYS as readonly string[]).includes(key)) return { ok: false, reason: `Bearings has no limit named "${key.slice(0, 40)}".` };
  for (const key of BEARINGS_LIMIT_KEYS) {
    if (values[key] === undefined) continue;
    const problem = bearingsLimitProblem(key, values[key]);
    if (problem) return { ok: false, reason: problem };
  }
  return { ok: true, limits: { ...before, ...(values as Partial<BearingsLimits>) } };
}

/** A stored value made safe: absent, unreadable or out of range, each limit is its default. */
export function sanitizeBearingsLimits(raw: unknown): BearingsLimits {
  const values = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  return Object.fromEntries(BEARINGS_LIMIT_KEYS.map((k) => [k, bearingsLimitProblem(k, values[k]) === null ? values[k] : DEFAULT_BEARINGS_LIMITS[k]])) as unknown as BearingsLimits;
}
