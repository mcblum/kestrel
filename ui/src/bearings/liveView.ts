// What the live Bearings page and Settings → Bearings draw from the view the server pushes (server:
// shared/bearings-status.ts; docs/designs/bearings.md, sections 6, 7 and 9, stage 1). Pure: the store's slice keeps
// identity through `shareBearingsView`, and the page and Settings ask these functions what to say.
import type { BearingsMomentRow, BearingsStatus, BearingsView, BackfillCount } from '@kestrel/server/bearings-status';
import { ASK_KINDS, type AskKind, type SpendPeriod, type SpendSummary, type SpendTotals } from '@kestrel/server/bearings-spend';
import type { ModelPreset } from '@kestrel/server/who-does-what';
import { BEARINGS_LIMIT_KEYS, BEARINGS_LIMIT_TABLE, bearingsLimitProblem, type BearingsLimitKey, type BearingsLimits } from '@kestrel/server/bearings-limits';
import type { Agent } from '@kestrel/server/model';

// ---- the slice ------------------------------------------------------------------------------------

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const kept = <T>(prev: T, next: T): T => (sameJson(prev, next) ? prev : next);

/** A pushed or answered view as the store holds it, or null when it is not one. */
export function asBearingsView(raw: unknown): BearingsView | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const v = raw as Partial<BearingsView>;
  if (typeof v.status !== 'object' || v.status === null || !Array.isArray(v.moments) || typeof v.spend !== 'object' || v.spend === null) return null;
  return v as BearingsView;
}

/**
 * `next`, keeping every part of `prev` that says the same: a moment by its id, the status (and its settings and
 * limits apart), the tally, and the whole view when nothing changed. So a moment row that draws the same is not drawn
 * again when the waiting count moves.
 */
export function shareBearingsView(prev: BearingsView | null, next: BearingsView): BearingsView {
  if (!prev) return next;
  const byId = new Map(prev.moments.map((m) => [m.id, m]));
  const listed = next.moments.map((m) => {
    const old = byId.get(m.id);
    return old && sameJson(old, m) ? old : m;
  });
  const moments = listed.length === prev.moments.length && listed.every((m, i) => m === prev.moments[i]) ? prev.moments : listed;
  const limits = kept(prev.status.settings.limits, next.status.settings.limits);
  const settings = limits === prev.status.settings.limits && sameJson(prev.status.settings, next.status.settings) ? prev.status.settings : { ...next.status.settings, limits };
  const status = settings === prev.status.settings && sameJson(prev.status, next.status) ? prev.status : { ...next.status, settings };
  const spend = kept(prev.spend, next.spend);
  const hiddenBearings = kept(prev.hiddenBearings, next.hiddenBearings);
  return hiddenBearings === prev.hiddenBearings && moments === prev.moments && status === prev.status && spend === prev.spend ? prev : { status, moments, spend, hiddenBearings };
}

/** The view with the switch shown as clicked, before the server answers (optimistic UI). */
export const withOn = (view: BearingsView, on: boolean): BearingsView => (view.status.on === on ? view : { ...view, status: { ...view.status, on } });

/** The view with a model choice shown as picked, before the server answers. */
export function withChoice(view: BearingsView, field: 'reading' | 'placing', preset: string | null): BearingsView {
  if (view.status.settings[field] === preset) return view;
  return { ...view, status: { ...view.status, settings: { ...view.status.settings, [field]: preset } } };
}

// ---- the page -------------------------------------------------------------------------------------

export type BearingsPageState = 'loading' | 'off' | 'no-sessions' | 'nothing-read' | 'moments';

/** Which of the page's states shows (design section 9, "Empty states"). */
export function pageStateOf(view: BearingsView | null, hasSessions: boolean): BearingsPageState {
  if (!view) return 'loading';
  if (!view.status.on) return 'off';
  if (view.moments.length > 0) return 'moments';
  return hasSessions ? 'nothing-read' : 'no-sessions';
}

const sessionsWait = (n: number): string => (n === 0 ? '' : ` ${n} ${n === 1 ? 'session waits' : 'sessions wait'}.`);

/**
 * The page's one grey status line, or null: no agent can read, else paused (the day's limit, or held back by the
 * plan), else reading earlier sessions or a pass under way, with how many wait. The lead's lines are stage 5.
 */
export function statusLineOf(status: BearingsStatus): string | null {
  if (!status.on) return null;
  // Another computer reads for the account: this one's reader does not matter here.
  if (status.leadNote) return status.leadNote;
  if (status.reader.agent === null) return status.reader.reason;
  if (status.paused) return status.paused.text;
  if (status.regenerating) return 'Regenerating bearings…';
  if (status.backfilling) return `Reading earlier sessions.${sessionsWait(status.waiting)}`;
  if (status.reading) return `Reading.${sessionsWait(status.waiting)}`;
  return null;
}

export type MomentStatus = 'all' | 'open' | 'completed' | 'hidden';

export type WorkPeriod = 'any' | 'yesterday' | 'last-week';

/** Local calendar boundaries; last week runs Monday through Sunday. */
export function workPeriodBounds(period: WorkPeriod, now = new Date()): [number, number] {
  if (period === 'any') return [-Infinity, Infinity];
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (period === 'last-week') end.setDate(end.getDate() - (end.getDay() + 6) % 7);
  const start = new Date(end);
  start.setDate(start.getDate() - (period === 'yesterday' ? 1 : 7));
  return [start.getTime(), end.getTime()];
}

export function matchingMoments(view: BearingsView, status: MomentStatus, kind: string, period: WorkPeriod = 'any'): BearingsMomentRow[] {
  const [from, until] = workPeriodBounds(period);
  const hidden = new Set(view.hiddenBearings);
  return view.moments.filter((moment) => {
    const isHidden = moment.bearingId !== undefined && hidden.has(moment.bearingId);
    const completed = moment.completed ?? moment.kind === 'change';
    return moment.at >= from && moment.at < until && (!kind || kind === moment.kind) &&
      (status === 'hidden' ? isHidden : !isHidden && (status === 'all' || completed === (status === 'completed')));
  });
}

export function momentsByBearing(moments: readonly BearingsMomentRow[]): [string, BearingsMomentRow[]][] {
  const groups = new Map<string, BearingsMomentRow[]>();
  for (const moment of moments) {
    const id = moment.bearingId ?? moment.id;
    const group = groups.get(id);
    if (group) group.push(moment);
    else groups.set(id, [moment]);
  }
  return [...groups];
}

/** The moments on the pages shown so far, `size` a page, and whether there are more. */
export function momentsShown<T>(moments: readonly T[], pages: number, size: number): { shown: readonly T[]; more: boolean } {
  const count = Math.max(1, pages) * Math.max(1, size);
  return count >= moments.length ? { shown: moments, more: false } : { shown: moments.slice(0, count), more: true };
}

/** What the page says while Bearings is off: what stage 1 really does, and whose plan it spends. */
export const OFF_STATE_TEXT =
  'A few minutes after a turn ends, Bearings saves what was decided, changed or put off. Open any moment to revisit the exchange. Each read uses tokens from your own plan.';

/** The off state's offer: "Also read the last 7 days (23 sessions, about 40 asks)", without numbers until they are known. */
export function backfillOfferText(count: BackfillCount | null): string {
  if (!count || count.sessions === 0) return 'Also read the last 7 days';
  return `Also read the last 7 days (${plural(count.sessions, 'session')}, about ${plural(count.asks, 'ask')})`;
}

export const NO_SESSIONS_IN_7_DAYS = 'No sessions in the last 7 days to read.';

/**
 * The 7-day offer as switching on shows it: always shown, ticked unless the user unticked it; when it is known there
 * are no sessions in the last 7 days it is shown unticked and disabled, with that reason in grey. Not known yet: offered.
 */
export function backfillOffer(count: BackfillCount | null): { text: string; enabled: boolean; reason: string | null } {
  if (count !== null && count.sessions === 0) return { text: backfillOfferText(count), enabled: false, reason: NO_SESSIONS_IN_7_DAYS };
  return { text: backfillOfferText(count), enabled: true, reason: null };
}

export const plural = (n: number, word: string): string => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

/** A moment's time, as the designer's compact item says it. */
export const momentTime = (at: number): string => new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

// ---- Settings → Bearings ----------------------------------------------------------------------------

/** The presets a Bearings choice may be: never Codex (shared/bearings-settings.ts `CODEX_LEFT_OUT`). */
export const bearingsPresets = (presets: readonly ModelPreset[]): readonly ModelPreset[] => presets.filter((p) => p.agent !== 'codex');

/** Design section 6: what Placing and summarising's row says when OpenCode does them. */
export const SMALL_MODEL_LINE = 'A small model tends to group by session. Choose a capable one for placing and summarising.';

/** The agent placing and summarising runs on: the chosen preset's, else Automatic's, which is the reader's agent. */
export function placingAgent(placing: string | null, presets: readonly ModelPreset[], readerAgent: Agent | null): Agent | null {
  const preset = placing === null ? undefined : presets.find((p) => p.id === placing && p.agent !== 'codex');
  return preset ? preset.agent : readerAgent;
}

// What stage 1 has. Threads, placing and summaries come with later stages: Settings leaves out what is about them,
// while the server's settings, limits and tally keep their whole shape, so a later stage needs no migration.

/** The kinds of ask Bearings makes so far, in the tally's order: a later stage adds its word here. */
export const ASK_KINDS_BUILT: readonly AskKind[] = ['read'];

/** Whether Settings shows the Placing and summarising choice: only once something places or summarises. */
export const PLACING_SHOWN = ASK_KINDS_BUILT.includes('place') || ASK_KINDS_BUILT.includes('summary');

/** Limits about what stage 1 does not have yet, not shown in Settings. */
const LIMITS_NOT_BUILT: readonly BearingsLimitKey[] = ['openThreads'];

/** A limit's label where what it bounds today differs from the table's word: the moment list is paged by `threadsAPage`. */
const LIMIT_LABELS_NOW: Partial<Record<BearingsLimitKey, string>> = { threadsAPage: 'Moments a page' };

/** The limits Settings shows, in the table's order, each with the label it shows. */
export const SHOWN_LIMITS: readonly { key: BearingsLimitKey; label: string; plain: boolean }[] = BEARINGS_LIMIT_KEYS.filter((key) => !LIMITS_NOT_BUILT.includes(key)).map((key) => ({
  key,
  label: LIMIT_LABELS_NOW[key] ?? BEARINGS_LIMIT_TABLE[key].label,
  plain: BEARINGS_LIMIT_TABLE[key].plain,
}));

/** Why `value` cannot be the limit `key`, in the words Settings shows for it; null when it can. */
export function shownLimitProblem(key: BearingsLimitKey, value: unknown): string | null {
  const problem = bearingsLimitProblem(key, value);
  const label = LIMIT_LABELS_NOW[key];
  return problem !== null && label !== undefined ? label + problem.slice(BEARINGS_LIMIT_TABLE[key].label.length) : problem;
}

/** What Save sends: every limit, the typed ones as typed and the rest (shown or not) as they are now. */
export const limitsToSave = (limits: BearingsLimits, typed: Partial<BearingsLimits>): BearingsLimits => ({ ...limits, ...typed });

/** What "Read earlier sessions" confirms: how many sessions and about how many asks. */
export const backfillConfirmText = (count: BackfillCount): string => `${plural(count.sessions, 'session')}, about ${plural(count.asks, 'ask')}.`;

export const BACKFILL_LABELS = { '7': '7 days', '30': '30 days', '90': '90 days', all: 'Everything' } as const;

// ---- what it spent --------------------------------------------------------------------------------

export const ASK_KIND_LABEL: Record<AskKind, string> = { read: 'Reading', place: 'Placing', summary: 'Summarising' };

export const SPEND_PERIODS = [
  { key: 'today', label: 'Today' },
  { key: 'last7', label: 'Last 7 days' },
  { key: 'last30', label: 'Last 30 days' },
] as const satisfies readonly { key: keyof SpendSummary; label: string }[];

/** One row of the tally as Settings draws it: every cell already in words. */
export interface SpendRowText {
  kind: AskKind;
  label: string;
  asks: string;
  /** The four token numbers, kept apart and never added into one. */
  input: string;
  cacheRead: string;
  cacheWrite: string;
  output: string;
  /** What it bought: moments kept (reading); '' where the tally has nothing for it. */
  bought: string;
}

export const NOT_REPORTED = 'not reported';

/** A token count in words: "not reported" when no ask of the row reported any. */
function tokenText(n: number, t: SpendTotals): string {
  return t.asks > 0 && t.unreported === t.asks ? NOT_REPORTED : n.toLocaleString();
}

function asksText(t: SpendTotals): string {
  const notes = [t.failed > 0 ? `${t.failed.toLocaleString()} failed` : '', t.unreported > 0 && t.unreported < t.asks ? `${t.unreported.toLocaleString()} ${NOT_REPORTED}` : ''].filter(Boolean);
  return [t.asks.toLocaleString(), ...notes].join(' · ');
}

/** A period's rows, one per kind of ask built so far (`ASK_KINDS_BUILT`), in reading, placing, summarising order. */
export function spendRows(period: SpendPeriod): SpendRowText[] {
  return ASK_KINDS.filter((kind) => ASK_KINDS_BUILT.includes(kind)).map((kind) => {
    const t = period.byKind[kind];
    return {
      kind,
      label: ASK_KIND_LABEL[kind],
      asks: asksText(t),
      input: tokenText(t.input, t),
      cacheRead: tokenText(t.cacheRead, t),
      cacheWrite: tokenText(t.cacheWrite, t),
      output: tokenText(t.output, t),
      bought: kind === 'read' ? plural(t.moments, 'moment') + ' kept' : '',
    };
  });
}

/**
 * "Last read Nov 30, 1:33 PM: 1 session, 3 moments, 1 ask", then, when a pass looked since and found nothing,
 * "Checked Nov 30, 1:40 PM, nothing to read": each time with its own words, so a pass that did nothing never hides
 * the one that read.
 */
export function lastReadText(status: Pick<BearingsStatus, 'lastRead' | 'lastChecked'>): string {
  const run = status.lastRead;
  const read = run ? `Last read ${momentTime(run.at)}: ${plural(run.sessions, 'session')}, ${plural(run.moments, 'moment')}, ${plural(run.asks, 'ask')}` : 'Nothing read yet';
  return status.lastChecked === null ? read : `${read} · Checked ${momentTime(status.lastChecked)}, nothing to read`;
}

/** The waiting and last-read line under the tally. */
export const waitingText = (status: BearingsStatus): string => `${status.waiting === 1 ? '1 session waiting' : `${status.waiting.toLocaleString()} sessions waiting`} · ${lastReadText(status)}`;

/**
 * "2 stretches could not be read" (in the last 30 days, the tally's longest period), or null when none: conversation
 * Bearings holds no moments for, because no answer about it could be read twice (design section 6).
 */
export function passedOverText(spend: SpendSummary): string | null {
  const n = ASK_KINDS.reduce((sum, kind) => sum + (spend.last30.byKind[kind].passedOver ?? 0), 0);
  if (n === 0) return null;
  return `${n === 1 ? '1 stretch' : `${n.toLocaleString()} stretches`} could not be read in the last 30 days.`;
}
