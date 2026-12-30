// The Scope of Work (Matt, 2026-12-17; design/scope-of-work/, approved "Looks right"): the current and queued work
// under one orchestrator session's supervision. The parts it delegated, in order, each handed back, working, waiting
// on the user, or queued; and what was decided to be out of scope. Pure and browser-safe.
//
// A queued part is not a session yet: a `delegate` task with a role for the caller's own project that could not start
// now (another part holds the writing turn in the shared worktree, or the design gate holds Build back) is kept here,
// and Kestrel starts it itself, in order, when that clears (scope-of-work/queue.ts). Started and finished parts are
// never copied: they are the orchestrator's delegate links and its children's own rows. The one thing a child's row
// does not carry, the role it was started for, is kept here per child.
//
// The scope is the account's ("There is always one set of things"): one book of stamped fields (shared/arrangement.ts),
// merged per field, kept by scope-of-work/book.ts and carried by connect/link/scopes-sync.ts:
//
//   sq|<session>|<part>     a queued part ({ title, role, brief, project, folder?, worktree?, completion?, at, design?,
//                           removed? }); null once it started (its child is a session now)
//   so|<session>            the order of the queued parts: their ids; a part it does not name goes last, by `at`
//   sp|<session>|<part>     why the part cannot start ({ reason, at }), null while it can
//   sr|<session>|<child>    the role a started part was started for
//   sx|<session>           the out-of-scope lines
//   sc|<session>           when the plan last changed (ms): what a Scope of Work card in the orchestrator's conversation
//                          announced (`scopeChanges`), read against the account's seen mark (`scopeSeenKey`) for the
//                          header button's green dot
//
// A removed part keeps its value with `removed` set, so Undo takes it back; a day later it is let go of.
import type { Link, SessionView } from '../core/model.ts';
import { stampSet, type FieldValue, type Fields } from '../sidebar/arrangement.ts';
import { holdsKey } from '../projects/project-material-record.ts';
import { agoText } from '../core/when.ts';

// ---- bounds ----------------------------------------------------------------------------------------------------------

/** As many parts as one scope holds queued. */
export const SCOPE_QUEUE_MAX = 20;
/** The longest brief a queued part keeps. */
export const SCOPE_BRIEF_MAX = 6000;
/** As many out-of-scope lines as a scope holds, and the longest. */
export const OUT_OF_SCOPE_MAX = 20;
export const OUT_OF_SCOPE_LINE_MAX = 200;
/** What a phone is sent of a queued part's brief: its first part only. */
export const PHONE_BRIEF_CHARS = 280;
/** As many scopes as a phone is sent, the most recent first. */
export const PHONE_SCOPES_MAX = 20;
/** How long a removed part is kept for Undo. */
export const REMOVED_KEPT_MS = 24 * 60 * 60 * 1000;
/** As many parts as one call of the orchestrator's tool or one route removes. */
export const SCOPE_REMOVE_MAX = SCOPE_QUEUE_MAX;

// ---- the record ------------------------------------------------------------------------------------------------------

/** What a queued part is waiting for when it was last looked at. */
export interface QueuedPart {
  id: string;
  title: string;
  /** The role it was asked for, as the agent named it. */
  role: string;
  brief: string;
  /** The project as the agent named it (the caller's own). */
  project: string;
  folder?: string;
  /** `own`: a worktree of its own (shared/own-worktree.ts); absent: a guest in the shared worktree. */
  worktree?: 'own';
  completion?: 'wake' | 'record';
  at: number;
  /** The title of the design whose "Looks right" it waits for, when the design gate held it. */
  design?: string;
  /** When it was removed: kept for Undo, never started. */
  removed?: number;
  /**
   * The model preset the user chose for it on the delegation card (a role set to Ask me first), by id: it starts on that
   * preset or not at all (`queuedRouteGone`). Absent: the configured routing, as approved.
   */
  presetId?: string;
  /** The model and the effort named for it because the user asked for them, by id: it starts on those or not at all. Never with `presetId`. */
  model?: string;
  effort?: string;
}

export interface ScopeProblem {
  reason: string;
  at: number;
}

/** One orchestrator's scope as the book holds it. */
export interface ScopeData {
  sessionId: string;
  /** Queued parts in order, removed ones left out. */
  queued: QueuedPart[];
  /** Why a queued part cannot start, by part id. */
  problems: Record<string, ScopeProblem>;
  /** The role each started part was started for, by its session id. */
  roles: Record<string, string>;
  outOfScope: string[];
  /** When the plan last changed (`sc|`), absent before any change was announced. */
  changedAt?: number;
}

/** Every scope the book holds, as the window is sent it (GET /api/scopes, the `scopes` push). */
export interface ScopesView {
  scopes: ScopeData[];
}

export const NO_SCOPES: ScopesView = { scopes: [] };

const QUEUED = 'sq|';
const ORDER = 'so|';
const PROBLEM = 'sp|';
const ROLE = 'sr|';
const OUT = 'sx|';
const CHANGED = 'sc|';
export const queuedField = (session: string, part: string): string => `${QUEUED}${session}|${part}`;
export const orderField = (session: string): string => `${ORDER}${session}`;
export const problemField = (session: string, part: string): string => `${PROBLEM}${session}|${part}`;
export const roleField = (session: string, child: string): string => `${ROLE}${session}|${child}`;
export const outField = (session: string): string => `${OUT}${session}`;
export const changedField = (session: string): string => `${CHANGED}${session}`;

/** The orchestrator session a field belongs to, or null for a field of no scope. */
export function scopeOfField(key: string): string | null {
  for (const prefix of [QUEUED, PROBLEM, ROLE]) if (key.startsWith(prefix)) { const rest = key.slice(prefix.length); const bar = rest.indexOf('|'); return bar > 0 ? rest.slice(0, bar) : null; }
  for (const prefix of [ORDER, OUT, CHANGED]) if (key.startsWith(prefix)) return key.slice(prefix.length) || null;
  return null;
}

/** The part a field is about (`sq|`, `sp|`), or null. */
function partOfField(key: string): string | null {
  if (!key.startsWith(QUEUED) && !key.startsWith(PROBLEM)) return null;
  const rest = key.slice(QUEUED.length);
  const bar = rest.indexOf('|');
  return bar > 0 ? rest.slice(bar + 1) : null;
}

const object = (value: unknown): Record<string, unknown> | null => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);

function asPart(id: string, value: FieldValue | undefined): QueuedPart | null {
  const o = object(value);
  if (!o || typeof o.title !== 'string' || typeof o.role !== 'string' || typeof o.brief !== 'string' || typeof o.project !== 'string' || typeof o.at !== 'number') return null;
  const folder = str(o.folder);
  const design = str(o.design);
  return {
    id, title: o.title, role: o.role, brief: o.brief, project: o.project, at: o.at,
    ...(folder ? { folder } : {}),
    ...(o.worktree === 'own' ? { worktree: 'own' as const } : {}),
    ...(o.completion === 'wake' || o.completion === 'record' ? { completion: o.completion } : {}),
    ...(design ? { design } : {}),
    ...(typeof o.removed === 'number' ? { removed: o.removed } : {}),
    ...(typeof o.presetId === 'string' && o.presetId ? { presetId: o.presetId } : {}),
    ...(typeof o.model === 'string' && o.model ? { model: o.model } : {}),
    ...(typeof o.effort === 'string' && o.effort ? { effort: o.effort } : {}),
  };
}

/** A queued part as a field holds it. */
export function partValue(part: QueuedPart): FieldValue {
  const { id: _id, ...rest } = part;
  return JSON.parse(JSON.stringify(rest)) as FieldValue;
}

/** Every part the book holds for a scope, removed ones included, unordered. */
function partsIn(book: Fields, session: string): QueuedPart[] {
  const prefix = `${QUEUED}${session}|`;
  return Object.keys(book).filter((k) => k.startsWith(prefix)).flatMap((k) => asPart(k.slice(prefix.length), book[k]![1]) ?? []);
}

/** The order the book says, with every part it does not name after, by when it was queued. */
export function ordered<T extends { id: string; at: number }>(parts: readonly T[], order: readonly string[]): T[] {
  const rank = new Map(order.map((id, i) => [id, i]));
  return [...parts].sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) || a.at - b.at || a.id.localeCompare(b.id));
}

const orderOf = (book: Fields, session: string): string[] => {
  const v = book[orderField(session)]?.[1];
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
};

/** The sessions that have a scope in the book. */
export function scopeSessions(book: Fields): string[] {
  const out = new Set<string>();
  for (const [key, stamped] of Object.entries(book)) {
    if (stamped[1] === null) continue;
    const s = scopeOfField(key);
    if (s) out.add(s);
  }
  return [...out];
}

/** One orchestrator's scope as the book says it. */
export function scopeOf(book: Fields, session: string): ScopeData {
  const all = partsIn(book, session);
  const queued = ordered(all.filter((p) => p.removed === undefined), orderOf(book, session));
  const problems: Record<string, ScopeProblem> = {};
  const roles: Record<string, string> = {};
  for (const [key, [, value]] of Object.entries(book)) {
    if (key.startsWith(`${PROBLEM}${session}|`)) {
      const o = object(value);
      if (o && typeof o.reason === 'string' && typeof o.at === 'number') problems[key.slice(PROBLEM.length + session.length + 1)] = { reason: o.reason, at: o.at };
    } else if (key.startsWith(`${ROLE}${session}|`) && typeof value === 'string') roles[key.slice(ROLE.length + session.length + 1)] = value;
  }
  const out = book[outField(session)]?.[1];
  const changedAt = book[changedField(session)]?.[1];
  return { sessionId: session, queued, problems, roles, outOfScope: Array.isArray(out) ? out.filter((x): x is string => typeof x === 'string') : [], ...(typeof changedAt === 'number' ? { changedAt } : {}) };
}

/** Every scope of the book. Its fields are parted by scope once, so many scopes in a large book cost one look at it. */
export function scopesOf(book: Fields): ScopesView {
  const own = new Map<string, Record<string, Fields[string]>>();
  for (const [key, stamped] of Object.entries(book)) {
    const s = scopeOfField(key);
    if (!s) continue;
    if (!own.has(s)) own.set(s, {});
    own.get(s)![key] = stamped;
  }
  return { scopes: scopeSessions(book).map((s) => scopeOf(own.get(s)!, s)) };
}

/** A part the book holds as removed, for Undo. */
export const removedPart = (book: Fields, session: string, id: string): QueuedPart | null => {
  const p = asPart(id, book[queuedField(session, id)]?.[1]);
  return p && p.removed !== undefined ? p : null;
};

// ---- changes ---------------------------------------------------------------------------------------------------------

/** Why this text cannot be the out-of-scope lines, or null with the lines cleaned. */
export function checkOutOfScope(lines: unknown): { lines: string[] } | { refusal: string } {
  if (!Array.isArray(lines) || lines.some((l) => typeof l !== 'string')) return { refusal: 'lines must be a list of short lines of text.' };
  const clean = (lines as string[]).map((l) => l.trim()).filter(Boolean);
  if (clean.length > OUT_OF_SCOPE_MAX) return { refusal: `A scope holds at most ${OUT_OF_SCOPE_MAX} out-of-scope lines.` };
  if (clean.some((l) => l.length > OUT_OF_SCOPE_LINE_MAX)) return { refusal: `An out-of-scope line is at most ${OUT_OF_SCOPE_LINE_MAX} characters.` };
  return { lines: clean };
}

/** The book with a part queued last. Refused past the bounds. */
export function withQueued(book: Fields, session: string, part: QueuedPart, now: number): Fields {
  const live = scopeOf(book, session).queued;
  if (live.length >= SCOPE_QUEUE_MAX) throw new ScopeRefusal(`At most ${SCOPE_QUEUE_MAX} parts wait in one Scope of Work. Remove one, or wait for one to start.`);
  if (part.brief.length > SCOPE_BRIEF_MAX) throw new ScopeRefusal(`A queued part's brief is at most ${SCOPE_BRIEF_MAX} characters; this one has ${part.brief.length}.`);
  return stampSet(book, { [queuedField(session, part.id)]: partValue(part), [orderField(session)]: [...live.map((p) => p.id), part.id] }, now);
}

/** The book once a queued part started as `childId`: the part gone, the child's role kept, its problem cleared. */
export function withStarted(book: Fields, session: string, part: Pick<QueuedPart, 'id' | 'role'>, childId: string, now: number): Fields {
  const values: Record<string, FieldValue> = { [queuedField(session, part.id)]: null, [roleField(session, childId)]: part.role };
  if (book[problemField(session, part.id)]?.[1]) values[problemField(session, part.id)] = null;
  return stampSet(book, values, now);
}

/**
 * Whether `by` is a move a person may ask for: a whole number of places, not zero, within the queue's bound (a drop in
 * the pane moves a part as far as it was dragged; the keyboard and the agent's tool move it by one).
 */
export const isMoveBy = (by: unknown): by is number => typeof by === 'number' && Number.isInteger(by) && by !== 0 && Math.abs(by) < SCOPE_QUEUE_MAX;
/** Why a move was refused for its distance. */
export const MOVE_BY_REFUSAL = `Choose a queued part and move it by a whole number of places: negative is earlier, positive later (at most ${SCOPE_QUEUE_MAX - 1}).`;

/** The book with a part's order moved by `by` places (negative earlier, positive later), held at the ends. The same object when it does not move. */
export function withMoved(book: Fields, session: string, id: string, by: number, now: number): Fields {
  const ids = scopeOf(book, session).queued.map((p) => p.id);
  const at = ids.indexOf(id);
  if (at < 0) throw new ScopeRefusal('That part is not queued any more.');
  const to = Math.max(0, Math.min(ids.length - 1, at + by));
  if (to === at) return book;
  const next = [...ids];
  next.splice(at, 1);
  next.splice(to, 0, id);
  return stampSet(book, { [orderField(session)]: next }, now);
}

/** The book with these parts removed (kept for Undo). Refused when none of them is queued. */
export function withRemoved(book: Fields, session: string, ids: readonly string[], now: number): { book: Fields; removed: string[] } {
  if (ids.length > SCOPE_REMOVE_MAX) throw new ScopeRefusal(`Remove at most ${SCOPE_REMOVE_MAX} parts at once.`);
  const live = new Map(scopeOf(book, session).queued.map((p) => [p.id, p]));
  const removed = [...new Set(ids)].filter((id) => live.has(id));
  if (removed.length === 0) throw new ScopeRefusal('None of those parts is queued any more.');
  const values: Record<string, FieldValue> = {};
  for (const id of removed) values[queuedField(session, id)] = partValue({ ...live.get(id)!, removed: now });
  return { book: stampSet(book, values, now), removed };
}

/** The book with removed parts back where they were in the order (Undo of a removal). Those no longer held are left. */
export function withRestored(book: Fields, session: string, ids: readonly string[], now: number): { book: Fields; restored: string[] } {
  const values: Record<string, FieldValue> = {};
  const restored: string[] = [];
  const live = scopeOf(book, session).queued.length;
  for (const id of ids) {
    const p = removedPart(book, session, id);
    if (!p || live + restored.length >= SCOPE_QUEUE_MAX) continue;
    const { removed: _r, ...back } = p;
    values[queuedField(session, id)] = partValue(back);
    restored.push(id);
  }
  return { book: restored.length ? stampSet(book, values, now) : book, restored };
}

/** The book with a part marked as one that cannot start (or no longer marked, with null). */
export const withProblem = (book: Fields, session: string, id: string, problem: ScopeProblem | null, now: number): Fields => stampSet(book, { [problemField(session, id)]: problem ? { reason: problem.reason, at: problem.at } : null }, now);

/** The book with what a part waits for written down: the design's title, or none. The same object when unchanged. */
export function withDesignWait(book: Fields, session: string, id: string, design: string | null, now: number): Fields {
  const p = asPart(id, book[queuedField(session, id)]?.[1]);
  if (!p || (p.design ?? null) === design) return book;
  const { design: _d, ...rest } = p;
  return stampSet(book, { [queuedField(session, id)]: partValue(design ? { ...rest, design } : rest) }, now);
}

/** The book with the plan marked as changed at `at` (a Scope of Work card was shown for it). Never earlier than it was. */
export function withChanged(book: Fields, session: string, at: number, now: number): Fields {
  const was = book[changedField(session)]?.[1];
  return typeof was === 'number' && was >= at ? book : stampSet(book, { [changedField(session)]: at }, now);
}

/** A refusal with words a person or an agent can act on (thrown as `Refused` by the server). */
export class ScopeRefusal extends Error {}

// ---- what travels, and what is kept --------------------------------------------------------------------------------

/** How a computer's scopes are named on the account: only whether a session stays here. */
export interface ScopeNames {
  sessionStays(id: string): boolean;
}

/** Whether a field carries text with a key shape: such a field stays on this computer. */
function fieldHoldsKey(key: string, value: FieldValue): boolean {
  if (key.startsWith(QUEUED)) {
    const p = asPart('x', value);
    return !!p && (holdsKey(p.title) || holdsKey(p.brief));
  }
  if (key.startsWith(OUT) && Array.isArray(value)) return value.some((l) => typeof l === 'string' && holdsKey(l));
  if (key.startsWith(PROBLEM)) { const o = object(value); return !!o && typeof o.reason === 'string' && holdsKey(o.reason); }
  return false;
}

/** What of the book travels: nothing of a session that stays here (kept off, a sidebar), no text with a key shape. */
export function scopesTravelling(book: Fields, names: ScopeNames): Fields {
  const out: Record<string, Fields[string]> = {};
  for (const [key, stamped] of Object.entries(book)) {
    const session = scopeOfField(key);
    if (session === null || names.sessionStays(session)) continue;
    if (stamped[1] !== null && fieldHoldsKey(key, stamped[1])) continue;
    out[key] = stamped;
  }
  return out;
}

/**
 * The book as this computer keeps it after a merge: the scopes of sessions that are nowhere go (`known` null before
 * the account's are read, when nothing goes), and removed parts past `REMOVED_KEPT_MS` are let go of with their
 * problems. The same object when nothing changes.
 */
export function scopesKept(book: Fields, known: ReadonlySet<string> | null, now: number): Fields {
  const goneParts = new Set<string>();
  for (const [key, [, value]] of Object.entries(book)) {
    if (!key.startsWith(QUEUED)) continue;
    const p = asPart('x', value);
    if (p?.removed !== undefined && now - p.removed > REMOVED_KEPT_MS) goneParts.add(`${scopeOfField(key)}|${partOfField(key)}`);
  }
  let changed = false;
  const out: Record<string, Fields[string]> = {};
  for (const [key, stamped] of Object.entries(book)) {
    const session = scopeOfField(key);
    const part = partOfField(key);
    if ((known && session !== null && !known.has(session)) || (part !== null && goneParts.has(`${session}|${part}`))) { changed = true; continue; }
    out[key] = stamped;
  }
  return changed ? out : book;
}

// ---- the rows ---------------------------------------------------------------------------------------------------------

/** What of a session the rows read. */
export type ScopeSession = Pick<SessionView, 'id' | 'title' | 'state' | 'branch' | 'createdAt'> & Partial<Pick<SessionView, 'hostId' | 'ownWorktree' | 'part' | 'openCards' | 'aside' | 'startedIn' | 'landedIn' | 'lastActivityAt' | 'updatedAt'>>;

/** Where a row stands. `waiting`: on the user. */
export type ScopeRowState = 'working' | 'waiting' | 'handed-back' | 'awaiting-merge' | 'conflict' | 'merged' | 'queued' | 'cannot-start';
/** The mark at a row's end: amber when it waits on the user. Awaiting merge has no dot (Matt, 2026-12-17): its words and a grey icon say it. */
export type ScopeDot = 'amber' | null;

/** A started part: one row of the one list (design/scope-of-work/pane.md). */
export interface ScopeRow {
  /** The child session's id. */
  id: string;
  title: string;
  /** "Design", "Build", …; null when the part was started with no role. */
  role: string | null;
  state: ScopeRowState;
  /** Where it stands, in words: "Working", "Waiting on you", "Handed back", "Awaiting merge", "Merged", "Merge conflict". */
  status: string;
  /** The line under the title: its status, then its role, then its own branch and computer when it has them. */
  line: string;
  /** `own`: a worktree of its own (or another project's); `shared`: a guest in the orchestrator's worktree. */
  worktree: 'shared' | 'own';
  /** Its own worktree's branch; null for a guest in the shared worktree. */
  branch: string | null;
  /** A part on another computer: that computer's name. Absent for one here. */
  on?: string;
  dot: ScopeDot;
  /** When the part was started, and when it last did something (ms since 1970): what the opened row says (`rowDetail`). */
  startedAt: number;
  at: number;
}

/** A queued part: a row after the divider, in run order. */
export interface QueuedRow {
  /** The part's id. */
  id: string;
  title: string;
  role: string;
  state: 'queued' | 'cannot-start';
  /** The line under the title: "Queued · Build", "Cannot start · Design". */
  line: string;
  /** Why it waits, as the opened row says it: "After …", "Needs your approval of …", "Cannot start: …". */
  status: string;
  brief: string;
  worktree: 'shared' | 'own';
  /** Its place among the queued parts, from 0, and how many there are. */
  index: number;
  of: number;
}

/**
 * A scope as one list (design/scope-of-work/pane.md, approved 2026-12-17): the title and the orchestrator's branch, the
 * started parts with the finished ones first, then the queue in run order, then the out-of-scope lines.
 */
export interface ScopeView {
  sessionId: string;
  title: string;
  /** The orchestrator's branch: the shared worktree's. */
  branch: string | null;
  /** The started parts: finished (handed back, merged) first, then the rest, each in the order it was started. */
  rows: ScopeRow[];
  queued: QueuedRow[];
  outOfScope: string[];
}

/** Whether a part of the scope waits on the user: a row of `scopeView` with the amber dot (the window chrome's button says so). */
export const scopeWaitsOnYou = (view: ScopeView | null): boolean =>
  !!view && view.rows.some((row) => row.dot === 'amber');

/** The first part that waits on the user, as the header button's tooltip names it, or null. */
export function scopeWaitingLine(view: ScopeView | null): string | null {
  const row = view?.rows.find((r) => r.dot === 'amber');
  if (!row) return null;
  return isDesign(row.role) ? `${row.title} needs your approval` : `${row.title} needs you`;
}

/**
 * The header button's tooltip and accessible name: Show or Hide, then amber's part (which wins) or green's "New changes"
 * (design/scope-of-work/updates.md).
 */
export function scopeButtonLabel(view: ScopeView | null, open: boolean, unseen: boolean): string {
  const waiting = scopeWaitingLine(view);
  return `${open ? 'Hide' : 'Show'} Scope of Work${waiting ? ` · ${waiting}` : unseen ? ' · New changes' : ''}`;
}

/** A role's name as a row says it. */
export const roleWord = (role: string): string => (role ? role[0]!.toUpperCase() + role.slice(1) : role);

const isDesign = (role: string | null) => role?.toLowerCase() === 'design';

const timesOf = (s: ScopeSession): Pick<ScopeRow, 'startedAt' | 'at'> => ({ startedAt: s.createdAt, at: s.lastActivityAt ?? s.updatedAt ?? s.createdAt });

/**
 * What an opened started row says under its title: when, which the closed row's line does not, never its status again
 * ("Handed back 20 minutes ago", "Started 5 minutes ago", "Last update 2 hours ago").
 */
export function rowDetail(row: Pick<ScopeRow, 'state' | 'startedAt' | 'at'>, now: number): string {
  if (row.state === 'working') return `Started ${agoText(row.startedAt, now)}`;
  if (row.state === 'handed-back') return `Handed back ${agoText(row.at, now)}`;
  return `Last update ${agoText(row.at, now)}`;
}

/** Whether a session waits on the user: asking itself, or a card about it open in another conversation (a design sign-off). */
export function waitsOnUser(s: ScopeSession, sessions: readonly ScopeSession[]): boolean {
  if (s.state === 'attention') return true;
  if ((s.openCards?.suggestions?.length ?? 0) > 0) return true;
  return sessions.some((o) => o.openCards?.suggestions?.some((r) => r.about === s.id));
}

const STATUS: Record<Exclude<ScopeRowState, 'queued' | 'cannot-start'>, string> = {
  working: 'Working', waiting: 'Waiting on you', 'handed-back': 'Handed back', 'awaiting-merge': 'Awaiting merge', merged: 'Merged', conflict: 'Merge conflict',
};

/** Whether a started row is finished: it goes at the top of the list, quietly. */
export const rowFinished = (row: Pick<ScopeRow, 'state'>): boolean => row.state === 'handed-back' || row.state === 'merged';

function startedRow(s: ScopeSession, role: string | null, guest: boolean, sessions: readonly ScopeSession[]): ScopeRow {
  const waiting = waitsOnUser(s, sessions);
  const own = !guest && s.part;
  const state: ScopeRowState = waiting ? 'waiting'
    : own ? (s.part!.state === 'working' ? 'working' : s.part!.state)
    : s.state === 'running' ? 'working' : 'handed-back';
  const status = state === 'waiting' && isDesign(role) ? 'Waiting on you to approve' : STATUS[state as keyof typeof STATUS];
  const branch = guest ? null : (s.part?.branch ?? s.branch ?? null);
  const on = !guest ? s.part?.on : undefined;
  return {
    id: s.id, title: s.title, role, state, status,
    line: [status, role, branch, on].filter(Boolean).join(' · '),
    worktree: guest ? 'shared' : 'own', branch, dot: waiting ? 'amber' : null, ...timesOf(s), ...(on ? { on } : {}),
  };
}

/** What the scope's rows read besides the book: the sessions and links the window holds. */
export interface ScopeFacts {
  sessions: readonly ScopeSession[];
  links: readonly Pick<Link, 'parentId' | 'childId' | 'kind'>[];
}

/** Whether a session has a scope to show: a delegated part, a queued part or an out-of-scope line. */
export function hasScope(sessionId: string, data: ScopeData | undefined, facts: ScopeFacts): boolean {
  if (data && (data.queued.length > 0 || data.outOfScope.length > 0)) return true;
  return facts.links.some((l) => l.parentId === sessionId && l.kind === 'delegate' && facts.sessions.some((s) => s.id === l.childId && !s.aside));
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The orchestrator's tool's count line, from the rows (the pane has none since 2026-12-17). */
export function countLine(rows: readonly { state: ScopeRowState }[]): string {
  const n = (state: ScopeRowState) => rows.filter((r) => r.state === state).length;
  const parts = [
    n('working') && `${n('working')} working`,
    n('waiting') && `${n('waiting')} waiting on you`,
    n('queued') && `${n('queued')} queued`,
    n('cannot-start') && `${n('cannot-start')} cannot start`,
  ].filter(Boolean) as string[];
  if (parts.length) return parts.join(' · ');
  if (rows.length === 0) return 'Nothing delegated yet';
  const done = rows.filter((r) => r.state === 'handed-back' || r.state === 'merged').length;
  if (done === rows.length) return rows.length === 1 ? '1 part handed back' : `All ${rows.length} parts handed back`;
  return [n('awaiting-merge') && `${n('awaiting-merge')} awaiting merge`, n('conflict') && plural(n('conflict'), 'merge conflict')].filter(Boolean).join(' · ');
}

/**
 * THE ONE RULE for a scope's rows, for the window, the workstream page and a phone alike: one list
 * (design/scope-of-work/pane.md). The parts the orchestrator delegated (its delegate links), finished ones first, then
 * those still going, each group in the order they were started, whichever worktree they work in (a row says its own
 * branch); then the queued parts in run order, each with why it waits.
 */
export function scopeView(sessionId: string, data: ScopeData | undefined, facts: ScopeFacts): ScopeView {
  const self = facts.sessions.find((s) => s.id === sessionId);
  const byId = new Map(facts.sessions.map((s) => [s.id, s]));
  const children = facts.links
    .filter((l) => l.parentId === sessionId && l.kind === 'delegate')
    .flatMap((l) => { const s = byId.get(l.childId); return s && !s.aside ? [s] : []; })
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  const roleOf = (id: string) => { const r = data?.roles[id]; return r ? roleWord(r) : null; };
  const all = children.map((s) => startedRow(s, roleOf(s.id), s.hostId === sessionId, facts.sessions));
  const rows = [...all.filter(rowFinished), ...all.filter((r) => !rowFinished(r))];
  const holder = all.find((r) => r.worktree === 'shared' && (r.state === 'working' || r.state === 'waiting')) ?? null;
  const queuedParts = data?.queued ?? [];
  let lastShared: string | null = null;
  const queued: QueuedRow[] = queuedParts.map((p, index) => {
    const problem = data?.problems[p.id];
    const own = p.worktree === 'own';
    let status: string;
    if (problem) status = `Cannot start: ${problem.reason}`;
    else if (own) status = p.design ? `Own worktree · needs your approval of ${p.design}` : 'Own worktree · starting soon';
    else if (lastShared) status = `After ${lastShared}`;
    else if (holder) status = `After ${holder.title}`;
    else if (p.design) status = `Needs your approval of ${p.design}`;
    else status = 'Starting soon';
    if (!own) lastShared = p.title;
    const role = roleWord(p.role);
    return { id: p.id, title: p.title, role, state: problem ? 'cannot-start' : 'queued', line: `${problem ? 'Cannot start' : 'Queued'} · ${role}`, status, brief: p.brief, worktree: own ? 'own' : 'shared', index, of: queuedParts.length };
  });
  return { sessionId, title: self?.title ?? 'Scope of Work', branch: self?.branch ?? null, rows, queued, outOfScope: data?.outOfScope ?? [] };
}

// ---- what changed --------------------------------------------------------------------------------------------------

/**
 * What a change of the plan is measured on (design/scope-of-work/updates.md): the parts started, the parts queued in
 * order, and the out-of-scope lines. Where a started part stands (working, handed back, waiting on the user) is not in
 * it, so routine progress is never a change.
 */
export interface ScopeShape {
  started: readonly ShapePart[];
  queued: readonly ShapePart[];
  outOfScope: readonly string[];
}

/** A part as a change is measured on it: its title, and whether a phone is shown it (`partWithheld`, the whole row's decision). */
export interface ShapePart {
  id: string;
  title: string;
  withheld?: boolean;
}

export const scopeShape = (v: Pick<ScopeView, 'rows' | 'queued' | 'outOfScope'>): ScopeShape => ({
  started: v.rows.map(({ id, title }) => ({ id, title, ...(holdsKey(title) ? { withheld: true } : {}) })),
  queued: v.queued.map((q) => ({ id: q.id, title: q.title, ...(partWithheld(q) ? { withheld: true } : {}) })),
  outOfScope: [...v.outOfScope],
});

const NO_FACTS: ScopeFacts = { sessions: [], links: [] };

/**
 * What one write of the book changed of a scope's plan: the queue and the out-of-scope lines, measured on the book as it
 * was and as the write left it, inside the book's own serialized change (scope-of-work/book.ts), so another write can
 * never land between the two. Started parts are not the book's: a part started directly is named by its start.
 */
export function bookScopeChanges(sessionId: string, before: Fields, after: Fields, hints: ScopeHints = {}): ScopeChange[] {
  const shape = (book: Fields) => ({ ...scopeShape(scopeView(sessionId, scopeOf(book, sessionId), NO_FACTS)), started: [] });
  return scopeChanges(shape(before), shape(after), hints);
}

/**
 * One operation's rows, as its card lists them: by kind in the order of `SCOPE_CHANGE_WORDS` (as `scopeChanges` gives one
 * write's), each kind in the order its writes were made.
 */
export function orderedScopeChanges(changes: readonly ScopeChange[]): ScopeChange[] {
  const rank = Object.keys(SCOPE_CHANGE_WORDS);
  return changes.map((c, i) => ({ c, i })).sort((a, b) => rank.indexOf(a.c.action) - rank.indexOf(b.c.action) || a.i - b.i).map(({ c }) => c);
}

/**
 * A part started directly, as its card's row: its title and its session, so off this computer it is named only where that
 * session is shared (`scopeReceiptTravelling`), and withheld everywhere off it when the title holds a key shape.
 */
export const addedChange = (title: string, sessionId: string): ScopeChange => ({ action: 'added', subject: title, session: sessionId, ...(holdsKey(title) ? { withheld: true as const } : {}) });

/** One row of a Scope of Work card: what was done, to what. */
export type ScopeChangeAction = 'added' | 'queued' | 'restored' | 'removed' | 'moved-earlier' | 'moved-later' | 'out-of-scope' | 'back-in-scope';
export interface ScopeChange {
  action: ScopeChangeAction;
  /** The part's title, or the out-of-scope line. */
  subject: string;
  /** Not shown off this computer: the part's row is withheld from a phone (`partWithheld`), or the line holds a key shape. */
  withheld?: true;
  /** A part started directly: its session, whose sharing decides whether its title leaves this computer. */
  session?: string;
}

/** The word a card's row starts with. */
export const SCOPE_CHANGE_WORDS: Record<ScopeChangeAction, string> = {
  added: 'Added', queued: 'Queued', restored: 'Restored', removed: 'Removed', 'moved-earlier': 'Moved earlier', 'moved-later': 'Moved later', 'out-of-scope': 'Out of scope', 'back-in-scope': 'Back in scope',
};

/** The ids of a sequence that keep their order: the longest run in the same relative order, the earliest such kept. */
function keptInOrder(before: readonly string[], after: readonly string[]): Set<string> {
  const rank = new Map(before.map((id, i) => [id, i]));
  const seq = after.filter((id) => rank.has(id)).map((id) => rank.get(id)!);
  // Longest increasing subsequence, O(n²): a queue holds at most SCOPE_QUEUE_MAX parts.
  const len = seq.map(() => 1);
  const prev = seq.map(() => -1);
  for (let i = 0; i < seq.length; i++) for (let j = 0; j < i; j++) if (seq[j]! < seq[i]! && len[j]! + 1 > len[i]!) { len[i] = len[j]! + 1; prev[i] = j; }
  let at = len.reduce((best, l, i) => (l > len[best]! ? i : best), 0);
  const kept = new Set<string>();
  while (at >= 0 && seq.length) { kept.add(before[seq[at]!]!); at = prev[at]!; }
  return kept;
}

/**
 * THE ONE RULE for what a Scope of Work card says, for the window and a phone alike: the changes to the plan between two
 * shapes of one scope. Additions (a part started), queue edits (queued, restored, moved), removals, and out-of-scope lines
 * added or taken back. A queued part that started is no change (its start was planned when it was queued), and neither
 * is any part's progress. The operation's hints name what a diff cannot tell: the parts brought back by Undo (they would
 * otherwise read as queued again), and the part a move moved (a move by one place swaps two). Empty when the plan did not
 * change, which shows no card.
 */
export function scopeChanges(before: ScopeShape, after: ScopeShape, hints: ScopeHints = {}): ScopeChange[] {
  const restored = new Set(hints.restored ?? []);
  const out: ScopeChange[] = [];
  const row = (action: ScopeChangeAction, p: ShapePart): ScopeChange => ({ action, subject: p.title, ...(p.withheld ? { withheld: true as const } : {}) });
  const line = (action: ScopeChangeAction, text: string): ScopeChange => ({ action, subject: text, ...(holdsKey(text) ? { withheld: true as const } : {}) });
  const startedBefore = new Set(before.started.map((p) => p.id));
  const queuedBefore = new Set(before.queued.map((p) => p.id));
  const queuedAfter = new Set(after.queued.map((p) => p.id));
  const newlyStarted = after.started.filter((p) => !startedBefore.has(p.id));
  // A queued part that left the queue as a part of its title started meanwhile: it started, which is no change.
  const leftQueue = before.queued.filter((p) => !queuedAfter.has(p.id));
  const fromQueue = new Set<string>();
  const startedOf = new Set<string>();
  for (const q of leftQueue) {
    const child = newlyStarted.find((s) => s.title === q.title && !startedOf.has(s.id));
    if (child) { fromQueue.add(q.id); startedOf.add(child.id); }
  }
  for (const p of newlyStarted) if (!startedOf.has(p.id)) out.push(row('added', p));
  for (const p of after.queued) if (!queuedBefore.has(p.id)) out.push(row(restored.has(p.id) ? 'restored' : 'queued', p));
  for (const p of leftQueue) if (!fromQueue.has(p.id)) out.push(row('removed', p));
  const common = (list: readonly { id: string }[], other: ReadonlySet<string>) => list.map((p) => p.id).filter((id) => other.has(id));
  const was = common(before.queued, queuedAfter);
  const now = common(after.queued, queuedBefore);
  if (was.join('|') !== now.join('|')) {
    const without = (ids: readonly string[]) => ids.filter((id) => id !== hints.moved).join('|');
    const kept = hints.moved && was.includes(hints.moved) && without(was) === without(now) ? new Set(was.filter((id) => id !== hints.moved)) : keptInOrder(was, now);
    for (const id of now) {
      if (kept.has(id)) continue;
      out.push(row(now.indexOf(id) < was.indexOf(id) ? 'moved-earlier' : 'moved-later', after.queued.find((p) => p.id === id)!));
    }
  }
  const linesBefore = new Set(before.outOfScope);
  const linesAfter = new Set(after.outOfScope);
  for (const text of after.outOfScope) if (!linesBefore.has(text)) out.push(line('out-of-scope', text));
  for (const text of before.outOfScope) if (!linesAfter.has(text)) out.push(line('back-in-scope', text));
  return out;
}

/** What the operation knows that a diff of the plan cannot tell (`scopeChanges`). */
export interface ScopeHints {
  restored?: readonly string[];
  moved?: string;
}

/** A Scope of Work card in the orchestrator's conversation (`ChatMessage.scope`): when, and what changed. */
export interface ScopeReceipt {
  sessionId: string;
  at: number;
  /** Every change, each a row of the card. */
  changes: ScopeChange[];
}

/** The words a card's row stands in with, off this computer, when its part's title or line holds text with a key shape. */
export const WITHHELD_CHANGE_PART = 'A part';
export const WITHHELD_CHANGE_LINE = 'A line';

/**
 * A card as it leaves this computer (to a phone, another desktop, or held on Kestrel Connect): a row withheld when it was
 * made (its part's whole row withheld from a phone, by title, brief or status), a part started directly whose session is
 * not shared off this computer (`shared`: kept off Kestrel Connect, private, or not known here), or whose title or line
 * holds text with a key shape keeps its action and its place and says only `WITHHELD_CHANGE_PART` or
 * `WITHHELD_CHANGE_LINE`, as nothing with one travels in a scope (`phoneScopesOf`). Unchanged, the same object.
 */
export function scopeReceiptTravelling(receipt: ScopeReceipt, shared: (sessionId: string) => boolean): ScopeReceipt {
  const hidden = (c: ScopeChange) => c.withheld || holdsKey(c.subject) || (c.session !== undefined && !shared(c.session));
  if (!receipt.changes.some(hidden)) return receipt;
  const line = (a: ScopeChangeAction) => a === 'out-of-scope' || a === 'back-in-scope';
  return { ...receipt, changes: receipt.changes.map((c) => (hidden(c) ? { action: c.action, subject: line(c.action) ? WITHHELD_CHANGE_LINE : WITHHELD_CHANGE_PART } : c)) };
}

/** The conversation's Scope of Work cards as they leave this computer (`scopeReceiptTravelling`); every other message as it is. */
export function scopeReceiptsTravelling<M extends { scope?: ScopeReceipt }>(messages: readonly M[], shared: (sessionId: string) => boolean): M[] {
  return messages.map((m) => {
    if (!m.scope) return m;
    const scope = scopeReceiptTravelling(m.scope, shared);
    return scope === m.scope ? m : { ...m, scope };
  });
}

/** The card's count: "1 change", "4 changes". */
export const scopeChangeCount = (n: number): string => plural(n, 'change');

/** Whether the scope changed since it was last looked at: the header button's green dot. */
export const scopeChangedUnseen = (data: Pick<ScopeData, 'changedAt'> | undefined, seenAt: number | undefined): boolean =>
  !!data?.changedAt && data.changedAt > (seenAt ?? 0);

// ---- a phone ---------------------------------------------------------------------------------------------------------

/** What a phone is sent of one scope: the rows as the window draws them, a brief's first part only. */
export type PhoneScope = ScopeView & {
  /**
   * Which out-of-scope lines this phone was shown (`outOfScopeRev`): it sends it back with an edit, and an edit made
   * from lines that have changed since is refused (`OUT_OF_SCOPE_STALE`), never saved over them.
   */
  outOfScopeRev: string;
};

/**
 * Whether the out-of-scope lines are still exactly those an editor began from, line for line: the window's edit sends
 * them back (`ScopeBook.outOfScope`'s `from`), so one made from lines that changed since is refused, never saved over them.
 */
export const sameLines = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((line, i) => line === b[i]);

/** Why the window's out-of-scope edit made from lines that changed since Edit was clicked is refused; its text is kept. */
export const OUT_OF_SCOPE_CHANGED = 'The out-of-scope lines changed somewhere else since you began editing. Your text is kept and the lines as they are now are shown under it: change it if you need to, then save again.';

/** Why a phone's out-of-scope edit made from lines that changed since it read them is refused. */
export const OUT_OF_SCOPE_STALE = 'The out-of-scope lines changed on another device since you opened them. They are shown as they are now: make your change again.';

/** Why a queued part whose chosen model preset can no longer run does not start; its row says so until it is removed. */
export const queuedRouteGone = (title: string): string =>
  `The model preset chosen for "${title}" is no longer available. Remove it from the Scope of Work and delegate it again to choose another.`;

/** Why a queued part that is starting this moment is not removed or moved. */
export const partStarting = (title: string): string => `"${title}" is starting now. Stop its session instead.`;

/**
 * The scopes a phone is sent with the state (`StateAnswer.scopes`): those of sessions it is shown, the most recently
 * active first, at most `PHONE_SCOPES_MAX`, each queued brief cut to `PHONE_BRIEF_CHARS`, and no text with a key shape
 * (a queued row's title, brief or status, an out-of-scope line), as nothing with one travels (`scopesTravelling`).
 */
export function phoneScopesOf(view: ScopesView, facts: ScopeFacts, shown: (sessionId: string) => boolean, rev: (lines: readonly string[]) => string): PhoneScope[] {
  const at = new Map(facts.sessions.map((s) => [s.id, s.lastActivityAt ?? s.updatedAt ?? s.createdAt]));
  const data = new Map(view.scopes.map((d) => [d.sessionId, d]));
  const ids = new Set([...view.scopes.map((d) => d.sessionId), ...facts.links.filter((l) => l.kind === 'delegate').map((l) => l.parentId)]);
  return [...ids]
    .filter((id) => at.has(id) && shown(id) && hasScope(id, data.get(id), facts))
    .sort((a, b) => (at.get(b) ?? 0) - (at.get(a) ?? 0) || a.localeCompare(b))
    .slice(0, PHONE_SCOPES_MAX)
    .map((id) => {
      const v = scopeView(id, data.get(id), facts);
      return { ...v, queued: phoneQueuedRows(v.queued), outOfScope: v.outOfScope.filter(phoneShowsLine), outOfScopeRev: rev(v.outOfScope) };
    });
}

/** The words a queued row stands in with on a phone when any of its own hold text with a key shape. */
export const WITHHELD_PART = 'A queued part';

/**
 * Whether a queued part is withheld from a phone: one decision per row, made when any of its title, brief or status
 * (which carries a cannot-start reason) holds text with a key shape. A withheld row keeps its id, place and state only.
 */
export const partWithheld = (row: { title: string; brief: string; status: string }): boolean => holdsKey(row.title) || holdsKey(row.brief) || holdsKey(row.status);

/** One queued row as a phone gets it: the brief cut to `PHONE_BRIEF_CHARS`, or the whole row withheld (`partWithheld`). */
function phoneQueuedRow(q: QueuedRow): QueuedRow {
  if (partWithheld(q)) return { ...q, title: WITHHELD_PART, brief: '', status: q.state === 'cannot-start' ? 'Cannot start' : 'Queued' };
  return { ...q, brief: q.brief.length > PHONE_BRIEF_CHARS ? `${q.brief.slice(0, PHONE_BRIEF_CHARS - 1)}…` : q.brief };
}

/**
 * The queued rows as a phone gets them (`phoneQueuedRow`), and a shown row that waits "After" a withheld one names it
 * only as `WITHHELD_PART`, so a withheld title never reaches the phone through another row's status.
 */
function phoneQueuedRows(rows: readonly QueuedRow[]): QueuedRow[] {
  const withheld = new Set(rows.filter(partWithheld).map((q) => `After ${q.title}`));
  return rows.map((q) => {
    const row = phoneQueuedRow(q);
    return row.title !== WITHHELD_PART && withheld.has(row.status) ? { ...row, status: `After ${WITHHELD_PART}` } : row;
  });
}

/** Whether a phone is shown an out-of-scope line (`phoneScopesOf` leaves out one with a key shape). */
export const phoneShowsLine = (line: string): boolean => !holdsKey(line);

/**
 * A phone's edit of the out-of-scope lines, which changes only the lines it was shown. `current` is the book's list,
 * `edited` what the phone sent in place of the lines it was shown. Every line it was not shown is kept, anchored to the
 * shown line just before it in `current` (or to the start): it follows that line wherever the phone moved it. When the
 * phone removed that line, its withheld lines go to the nearest earlier shown line the phone kept, else the start. An
 * edited line is matched to the first unused shown line of the same text; a line the phone added anchors nothing. Pure;
 * used by the phone's `scope.outOfScope` only (the window sees every line and replaces the list).
 */
export function phoneOutOfScopeEdit(current: readonly string[], edited: readonly string[]): string[] {
  const withheld = new Map<number, string[]>();
  const shown: number[] = [];
  let anchor = -1;
  current.forEach((line, i) => {
    if (phoneShowsLine(line)) {
      anchor = i;
      shown.push(i);
    } else withheld.set(anchor, [...(withheld.get(anchor) ?? []), line]);
  });
  const used = new Set<number>();
  const matches = edited.map((line) => {
    const at = shown.find((i) => !used.has(i) && current[i] === line.trim());
    if (at !== undefined) used.add(at);
    return at;
  });
  const carried = new Map<number, string[]>([[-1, withheld.get(-1) ?? []]]);
  let keep = -1;
  for (const i of shown) {
    if (used.has(i)) keep = i;
    carried.set(keep, [...(carried.get(keep) ?? []), ...(withheld.get(i) ?? [])]);
  }
  return [...(carried.get(-1) ?? []), ...edited.flatMap((line, n) => [line, ...(matches[n] !== undefined ? carried.get(matches[n]!) ?? [] : [])])];
}

// ---- news ------------------------------------------------------------------------------------------------------------

/** A queued part that cannot start, as the news rule needs it. */
export interface ScopeProblemNotice {
  key: string;
  sessionId: string;
  /** The part that cannot start. */
  partId: string;
  title: string;
  body: string;
}

/**
 * Every part that cannot start, once each by its key (scope, part and when it was found), for the window and a phone
 * alike (`notificationsOf`). Its words follow the phone's row decision (`partWithheld`): a withheld part reads
 * `WITHHELD_CANNOT_START`, with neither its title nor its reason. `titleOf` answers null for an orchestrator that is
 * not told (the push sender's: one of a project kept off Kestrel Connect), which leaves its parts out.
 */
export function scopeProblemNotices(view: ScopesView, titleOf: (sessionId: string) => string | null): ScopeProblemNotice[] {
  return view.scopes.flatMap((d) => d.queued.flatMap((p) => {
    const problem = d.problems[p.id];
    const title = titleOf(d.sessionId);
    if (!problem || title === null) return [];
    const withheld = partWithheld({ title: p.title, brief: p.brief, status: problem.reason });
    return [{ key: `${d.sessionId}|${p.id}|${problem.at}`, sessionId: d.sessionId, partId: p.id, title, body: withheld ? WITHHELD_CANNOT_START : cannotStartText(p.title, problem.reason) }];
  }));
}

/** A withheld part's news: no title, no reason. */
export const WITHHELD_CANNOT_START = `${WITHHELD_PART} cannot start.`;

// ---- words -----------------------------------------------------------------------------------------------------------

export const cannotStartText = (title: string, reason: string): string => `The queued part "${title}" cannot start: ${reason}`;

/** What the orchestrator is told once when a queued part can no longer start. */
export const cannotStartTold = (title: string, id: string, reason: string): string =>
  `[Kestrel] The queued part "${title}" (${id}) in your Scope of Work cannot start: ${reason} It stays queued and says why on its row. Call scope_of_work with action "remove" to drop it, or change what stops it and it is tried again.`;

/** The line in the orchestrator's conversation when Kestrel starts a queued part. */
export const startedLine = (title: string): string => `Started the queued part "${title}" from the Scope of Work.`;

/** What the orchestrator is told with a design's "Looks right" when parts were queued behind it. */
export const queuedStartLine = (titles: readonly string[]): string =>
  `Kestrel now starts the ${titles.length === 1 ? 'part' : 'parts'} queued behind it in your Scope of Work, in order (${titles.map((t) => `"${t}"`).join(', ')}): do not delegate ${titles.length === 1 ? 'it' : 'them'} again.`;

/** Added to a writing part's hand-back when parts wait behind it in the shared worktree. */
export const queuedNextLine = (titles: readonly string[]): string =>
  `Your Scope of Work still has ${titles.length === 1 ? 'a part' : `${titles.length} parts`} queued for this worktree (${titles.map((t) => `"${t}"`).join(', ')}): Kestrel starts the next one itself now, so do not do ${titles.length === 1 ? 'it' : 'them'} yourself or delegate ${titles.length === 1 ? 'it' : 'them'} again; change no file here until the last one hands back.`;

/** What a queued part waits behind, as the tool's answer says it. */
export const behindText = (p: { design?: string; after?: string | null }): string =>
  p.after ? `after "${p.after}"` : p.design ? `until the user approves the design "${p.design}" ("Looks right")` : 'until it can start';

/** The tool's answer for the parts it queued. */
export function queuedAnswer(parts: readonly { title: string; id: string; behind: string }[]): string {
  if (parts.length === 0) return '';
  const lines = parts.map((p) => `"${p.title}" (${p.id}) waits ${p.behind}`).join('; ');
  return `Queued ${plural(parts.length, 'part')} in your Scope of Work: ${lines}. Kestrel starts each itself, in order, when what it waits for clears, with every check run again then; you are told in your conversation when one starts, and its report reaches you as any part's. A part that can no longer start says why and you are told once. Read or change the queue with scope_of_work.`;
}

/** The scope as the orchestrator's tool reads it: plain text, bounded. */
export function scopeText(v: ScopeView): string {
  const line = (r: ScopeRow) => `• ${r.title} (${r.id})${r.role ? ` · ${r.role}` : ''} · ${r.status}${r.worktree === 'shared' ? ' · shared worktree' : r.branch ? ` · own worktree ${r.branch}` : ' · own worktree'}${r.on ? ` · on ${r.on}` : ''}`;
  const out = [`Scope of Work · ${countLine([...v.rows, ...v.queued])}${v.branch ? ` · shared worktree ${v.branch}` : ''}`, 'Parts:', ...(v.rows.length ? v.rows.map(line) : ['  none'])];
  out.push('Queued, in run order:', ...(v.queued.length ? v.queued.map((q) => `${q.index + 1}. ${q.title} (${q.id}) · ${q.role} · ${q.status}`) : ['  none']));
  out.push('Out of scope:', ...(v.outOfScope.length ? v.outOfScope.map((l) => `• ${l}`) : ['  none']));
  return out.join('\n');
}
