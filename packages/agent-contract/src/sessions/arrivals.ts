// Arrivals (Factories design, section 16; as built in section 15, "Inputs at the factory, named addresses and
// arrivals"): everything that arrives at a factory is one record. A hook's frame, a ticket, a review request, a
// schedule's tick, something the user typed to the factory: what arrived (the bounded text and small structured part the
// input already made, never more of a hook's body than a run keeps), where from, when, its unique key, what was decided
// and by whom, where it went and the runs it started.
//
// Written only by the computer that took it (under the expectation claim, workflows/inputs/intake.ts), through the
// Persistence facade, and read everywhere by the per-item sync the runs use: each computer sends its own as fields
// `xa|<id>` of its record `arrivals|<its id>` in the `arrivals` list. Never one of a project kept off Kestrel Connect,
// never one with a key shape in it. Bounded per factory, the oldest finished ones dropped. Pure and browser-safe.
import { looseAnswers, type Answers } from '../workflows/workflow-fields.ts';
import { keepFields, type Fields, type FieldValue } from '../sidebar/arrangement.ts';
import { holdsKey } from '../projects/project-material-record.ts';
import { REQUEST_ARRIVAL_KEPT_MS } from './request-receipts.ts';
import { cleanRequestTitle, shortLineOf } from './request-title.ts';
import { ARRIVAL_DATA_MAX, ARRIVAL_DATA_KEY_MAX, ARRIVAL_DATA_VALUE_MAX, ARRIVAL_FROM_MAX, ARRIVAL_KEY_MAX, ARRIVAL_TEXT_MAX, arrivalHoldsKey, type ArrivalValue, type SwitchedInputKind } from '../workflows/workflow-input.ts';

export const ARRIVALS_LIST = 'arrivals';
export const arrivalsLabel = (machine: string): string => `arrivals|${machine}`;
/** Who took an arrival before this computer had an account. */
export const LOCAL_ARRIVAL_MACHINE = 'local';

// ---- bounds (changed only with the doc) -------------------------------------------------------------------------------

/** Arrivals kept per factory on a computer; past it the oldest finished ones go. */
export const ARRIVALS_KEPT = 500;
/** Arrivals per factory in the pushed slice, the newest. */
export const ARRIVALS_PUSHED = 30;
/** Arrivals on one page of the route. */
export const ARRIVALS_PAGE = 50;
/** Arrivals a computer sends, per factory, the newest. */
export const ARRIVALS_SENT = 200;
/** How much of what arrived its first line carries. */
export const FIRST_LINE_MAX = 160;
export const REASON_MAX = 1_000;
/** Routes of one arrival (one per project when a request spans several). */
export const ROUTES_MAX = 8;

/** Where an arrival came from: an input of the factory by kind and name, or the user typing to the factory. */
export type ArrivalSourceKind = SwitchedInputKind | 'you' | 'session' | 'workflow' | 'factory';
export interface ArrivalSource {
  kind: ArrivalSourceKind;
  /** The input's name ("GlitchTip", "Support form"), "you", the session's title, the starting run's workflow, or the factory a request came from. */
  name: string;
  /** The input's id, when it came through one. */
  input: string | null;
  /** "Jira ABC-12", "the address GlitchTip": as the stage reads it. */
  label: string;
}

/**
 * What became of it: `pending` waits for the foreman; `pinned` went where its input always sends; `routed` the foreman (or
 * the user answering for it) chose; `asked` waits on the user's answer; `declined` was turned down with a reason;
 * `failed` could not be started, with the reason.
 */
export const ARRIVAL_DECISIONS = ['pending', 'pinned', 'routed', 'asked', 'declined', 'failed'] as const;
export type ArrivalDecision = (typeof ARRIVAL_DECISIONS)[number];
/** Who decided: its input's pin, the foreman, the user, a session that started a workflow (`workflow_start`), or a workflow stage of another run. */
export type ArrivalBy = 'input' | 'foreman' | 'you' | 'session' | 'workflow';

export interface ArrivalRoute {
  workflow: string;
  workflowName: string;
  /** The project, by repository key. */
  project: string;
  /** Its answers to the workflow's options, as the foreman or the user gave them (checked when the run starts). */
  options?: Answers;
}

export interface ArrivalRecord {
  /** Made from the factory and the key (`arrivalId`), so two computers taking one arrival make one record. */
  id: string;
  factory: string;
  key: string;
  source: ArrivalSource;
  /**
   * A request's one-line title (shared/request-title.ts), given by the agent that asked or made by the request stage;
   * absent on older records and on every other source. Agent-supplied: cleaned and capped wherever it is read.
   */
  title?: string;
  text: string;
  data: Record<string, ArrivalValue>;
  /** The repository it says it is about, when it says (a review request). */
  repository: string | null;
  at: number;
  updatedAt: number;
  /** The computer that took it, the only one that writes it. */
  machine: string;
  decision: ArrivalDecision;
  by: ArrivalBy | null;
  /** A decline's or failure's reason, or what was asked; the user reads it. */
  reason: string | null;
  routes: ArrivalRoute[];
  runs: string[];
}

/** The decisions that are over: such an arrival may be dropped when the factory's bound is reached. */
export const arrivalFinished = (a: Pick<ArrivalRecord, 'decision'>): boolean => a.decision !== 'pending' && a.decision !== 'asked';

/** The id of a factory's arrival by its key: the same on every computer. A plain fold, not a secret. */
export function arrivalId(factory: string, key: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (const ch of `${factory}|${key}`) {
    const c = ch.codePointAt(0)!;
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 + c, 0x5bd1e995) >>> 0;
  }
  return `a-${h1.toString(36)}${h2.toString(36)}`;
}

const clip = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/**
 * What an arrival is called in a list a page filters and searches: its title, else the short line of what arrived (its
 * first line, a leading preamble dropped, clipped at a word), else where it came from.
 */
export const firstLineOf = (a: Pick<ArrivalRecord, 'text' | 'source'> & { title?: string | undefined }): string =>
  clip(cleanRequestTitle(a.title) ?? (shortLineOf(a.text) || a.source.label.trim()), FIRST_LINE_MAX);

// ---- reading back -------------------------------------------------------------------------------------------------------

const o = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const SOURCE_KINDS: readonly ArrivalSourceKind[] = ['schedule', 'ticket', 'pull-request', 'hook', 'you', 'session', 'workflow', 'factory'];

/** A stored or arriving record read back and bounded; null when it cannot be read. */
export function asArrival(raw: unknown): ArrivalRecord | null {
  const r = o(raw);
  const s = o(r?.source);
  if (!r || !s || typeof r.id !== 'string' || typeof r.factory !== 'string' || typeof r.key !== 'string' || typeof r.machine !== 'string') return null;
  if (!SOURCE_KINDS.includes(s.kind as ArrivalSourceKind) || !(ARRIVAL_DECISIONS as readonly unknown[]).includes(r.decision)) return null;
  const data: Record<string, ArrivalValue> = {};
  for (const [k, v] of Object.entries(o(r.data) ?? {}).slice(0, ARRIVAL_DATA_MAX)) {
    if (typeof v === 'string') data[k.slice(0, ARRIVAL_DATA_KEY_MAX)] = clip(v, ARRIVAL_DATA_VALUE_MAX);
    else if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) data[k.slice(0, ARRIVAL_DATA_KEY_MAX)] = v;
  }
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const title = cleanRequestTitle(r.title);
  return {
    id: r.id.slice(0, 80),
    factory: r.factory.slice(0, 80),
    key: r.key.slice(0, ARRIVAL_KEY_MAX),
    source: { kind: s.kind as ArrivalSourceKind, name: str(s.name, 80), input: typeof s.input === 'string' ? s.input.slice(0, 40) : null, label: str(s.label, ARRIVAL_FROM_MAX) },
    ...(title ? { title } : {}),
    text: str(r.text, ARRIVAL_TEXT_MAX),
    data,
    repository: typeof r.repository === 'string' ? r.repository.slice(0, 300) : null,
    at: num(r.at),
    updatedAt: num(r.updatedAt),
    machine: r.machine.slice(0, 200),
    decision: r.decision as ArrivalDecision,
    by: r.by === 'input' || r.by === 'foreman' || r.by === 'you' || r.by === 'session' || r.by === 'workflow' ? r.by : null,
    reason: typeof r.reason === 'string' ? r.reason.slice(0, REASON_MAX) : null,
    routes: (Array.isArray(r.routes) ? r.routes : []).flatMap((x) => {
      const v = o(x);
      const options = looseAnswers(v?.options);
      return v && typeof v.workflow === 'string' && typeof v.project === 'string' ? [{ workflow: v.workflow.slice(0, 80), workflowName: str(v.workflowName, 80), project: v.project.slice(0, 300), ...(Object.keys(options).length ? { options } : {}) }] : [];
    }).slice(0, ROUTES_MAX),
    runs: (Array.isArray(r.runs) ? r.runs : []).filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, 80)).slice(0, ROUTES_MAX * 2),
  };
}

// ---- the bound per factory ------------------------------------------------------------------------------------------------

/** The arrivals past the factory's bound: the oldest finished ones, by id. Those waiting are never dropped. */
export { REQUEST_ARRIVAL_KEPT_MS };
const isRequestArrival = (a: Pick<ArrivalRecord, 'key' | 'source'>): boolean => a.source.kind === 'factory' && a.key.startsWith('request:');

/**
 * The arrivals past each factory's bound, oldest finished first. A request's arrival still within its keep is outside the
 * bound altogether: neither counted nor dropped, so receipts never crowd out the factory's own history. `written`, the
 * arrival this write made, is never dropped by its own write.
 */
export function arrivalsOverBound(list: readonly ArrivalRecord[], kept = ARRIVALS_KEPT, now = Date.now(), written?: string): string[] {
  const byFactory = new Map<string, ArrivalRecord[]>();
  for (const a of list) byFactory.set(a.factory, [...(byFactory.get(a.factory) ?? []), a]);
  const out: string[] = [];
  for (const all of byFactory.values()) {
    const bounded = all.filter((a) => !(isRequestArrival(a) && now - a.at < REQUEST_ARRIVAL_KEPT_MS));
    if (bounded.length <= kept) continue;
    const finished = bounded.filter((a) => arrivalFinished(a) && a.id !== written).sort((a, b) => a.at - b.at);
    out.push(...finished.slice(0, bounded.length - kept).map((a) => a.id));
  }
  return out;
}

// ---- what a window holds, and a page ----------------------------------------------------------------------------------------

/** An arrival as the pushed slice and a page list it: enough to filter by source and decision and to search. */
export interface ArrivalSummary {
  id: string;
  factory: string;
  source: Pick<ArrivalSource, 'kind' | 'name' | 'label'>;
  firstLine: string;
  at: number;
  updatedAt: number;
  decision: ArrivalDecision;
  by: ArrivalBy | null;
  reason: string | null;
  routes: ArrivalRoute[];
  runs: string[];
  machine: string;
}

export const arrivalSummaryOf = (a: ArrivalRecord): ArrivalSummary => ({
  id: a.id, factory: a.factory, source: { kind: a.source.kind, name: a.source.name, label: a.source.label }, firstLine: firstLineOf(a),
  at: a.at, updatedAt: a.updatedAt, decision: a.decision, by: a.by, reason: a.reason, routes: a.routes, runs: a.runs, machine: a.machine,
});

/** The newest of each factory, at most `per` each, newest first: the pushed slice's. */
export function newestPerFactory(list: readonly ArrivalRecord[], per = ARRIVALS_PUSHED): ArrivalSummary[] {
  const count = new Map<string, number>();
  return [...list].sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1)).filter((a) => {
    const n = count.get(a.factory) ?? 0;
    count.set(a.factory, n + 1);
    return n < per;
  }).map(arrivalSummaryOf);
}

/** One page of a factory's arrivals, newest first, those before `before` (an `at`), with whether there are more. */
export function arrivalsPage(list: readonly ArrivalRecord[], factory: string, before: number | null, size = ARRIVALS_PAGE): { arrivals: ArrivalSummary[]; more: boolean } {
  const mine = list.filter((a) => a.factory === factory && (before === null || a.at < before)).sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1));
  return { arrivals: mine.slice(0, size).map(arrivalSummaryOf), more: mine.length > size };
}

// ---- across the account's computers ------------------------------------------------------------------------------------------

const KEY = 'xa|';
export const arrivalKey = (id: string): string => `${KEY}${id}`;

/** An arrival travels as its JSON text: its data nests deeper than a field value may stay readable. */
export const arrivalsAsFields = (list: readonly ArrivalRecord[]): Fields => Object.fromEntries(list.map((a) => [arrivalKey(a.id), [a.updatedAt, JSON.stringify(a) as FieldValue] as const]));

export function arrivalOfField(key: string, value: unknown): ArrivalRecord | null {
  if (!key.startsWith(KEY) || typeof value !== 'string') return null;
  try {
    const a = asArrival(JSON.parse(value));
    return a && arrivalKey(a.id) === key ? a : null;
  } catch {
    return null;
  }
}

export const arrivalsOfFields = (fields: Fields): ArrivalRecord[] => Object.entries(fields).flatMap(([key, [, value]]) => arrivalOfField(key, value) ?? []);

export const arrivalIsMine = (a: Pick<ArrivalRecord, 'machine'>, me: string): boolean => a.machine === me || a.machine === LOCAL_ARRIVAL_MACHINE;

export interface ArrivalPrivacy {
  me: string;
  /** Project ids and repository keys kept off Kestrel Connect. */
  keptOff: readonly string[];
}

/** Whether an arrival stays on this computer: about or routed to a kept-off project, or with a key shape in it. */
export function arrivalStays(a: ArrivalRecord, keptOff: readonly string[]): boolean {
  if (a.repository && keptOff.includes(a.repository)) return true;
  if (a.routes.some((r) => keptOff.includes(r.project))) return true;
  return arrivalHoldsKey(a) || holdsKey(a.source.label) || holdsKey(a.reason ?? '') || holdsKey(a.title ?? '');
}

/** What leaves this computer: its own arrivals, named by its id, less those that stay; the newest ARRIVALS_SENT per factory. */
export function travellingArrivals(fields: Fields, privacy: ArrivalPrivacy): Fields {
  const mine = arrivalsOfFields(fields).filter((a) => arrivalIsMine(a, privacy.me) && !arrivalStays(a, privacy.keptOff));
  const count = new Map<string, number>();
  const sent = mine.sort((a, b) => b.at - a.at).filter((a) => {
    const n = count.get(a.factory) ?? 0;
    count.set(a.factory, n + 1);
    return n < ARRIVALS_SENT;
  });
  return arrivalsAsFields(sent.map((a) => ({ ...a, machine: privacy.me })));
}

export const arrivingArrivals = (fields: Fields): Fields => arrivalsAsFields(arrivalsOfFields(fields));

export function keptArrivals(fields: Fields): Fields {
  const keys = new Set(arrivalsOfFields(fields).map((a) => arrivalKey(a.id)));
  return keepFields(fields, (key) => keys.has(key));
}
