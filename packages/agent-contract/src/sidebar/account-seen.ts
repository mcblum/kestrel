// What was seen, for the whole account (docs/designs/account-sessions.md, "What was seen, as built"; Matt,
// 2026-11-26: "the read state should just be the read state for every device"). Pure.
//
// Each computer holds one sealed record in the list `seen`: the marks made on it (in a window, or by a phone of
// the account through it). A mark is a pair, what the session's activity was when it was marked (`at`, as
// shared/unread.ts keeps it; 0 for marked unread by hand) and when the mark was made (`by`, the clock of the
// computer that made it). Every computer merges every record it has, its own included, per session: the later
// mark wins. Workflow marks use the viewed revision as `at`, and the highest revision wins. So two computers
// marking different sessions at the same moment both win, marking unread travels
// as a mark like any other, and no write can lose another's, as nobody writes over a record but its own.
import type { Machine } from '../computers/machines.ts';
import type { Seen } from '../core/unread.ts';

/** `[at, by]`: the session's activity when it was marked (0: marked unread), and when the mark was made. */
export type SeenMark = readonly [at: number, by: number];
/** Session id -> its mark. */
export type SeenMarks = Readonly<Record<string, SeenMark>>;

/** The list every computer's record is in, before tagging. */
export const SEEN_LIST = 'seen';
/** What a computer's whole record (the form before 2026-12-20) is filed under, before tagging. */
export const seenLabel = (machineId: string): string => `seen|${machineId}`;
/**
 * What one session's marks made on a computer are filed under, before tagging (2026-12-20): a write then carries one
 * session's marks, not all of them. The session's workflow and Scope of Work marks go with it (`seenOwner`).
 */
export const seenSessionLabel = (machineId: string, sessionId: string): string => `seen|${machineId}|${sessionId}`;
const WORKFLOW_MARK = 'pr-workflow:';
export const workflowSeenKey = (ref: string): string => WORKFLOW_MARK + ref;
const WORKFLOW_CLOSED_MARK = 'pr-workflow-closed:';
/**
 * A finished pull request workflow's card dismissed (its Dismiss or red ×): `at` is 1 while it is put away and 0 once it
 * is shown again (its Undo), and like a session's mark the later one wins, so the card stays put away on every computer
 * and window of the account (design doc, "One Cancel, in the same place, on every card").
 */
export const workflowClosedKey = (ref: string): string => WORKFLOW_CLOSED_MARK + ref;
const RUN_CLEARED_MARK = 'run-cleared:';
/**
 * A failed run cleared from Factory overview's Failed list (its Clear): `at` is the failure it cleared (the run's
 * `failedAt`), and 0 once it is shown again (its Undo). Like a closed card's, the later mark wins; a later failure of the
 * same run is past what was cleared, so it is listed again. `ref` is the run's, as `runSeenRef` makes it.
 */
export const runClearedKey = (ref: string): string => RUN_CLEARED_MARK + ref;
const SCOPE_MARK = 'scope:';
/**
 * A Scope of Work looked at (its column open): `at` is the plan's `changedAt` then (shared/scope-of-work.ts), so a later
 * change lights the header button's green dot again. Like a workflow's, the highest wins.
 */
export const scopeSeenKey = (sessionId: string): string => SCOPE_MARK + sessionId;
/** Marks whose `at` is a revision, not a session's activity: the highest wins across computers. */
const isRevisionMark = (id: string): boolean => id.startsWith(WORKFLOW_MARK) || id.startsWith(SCOPE_MARK);

/** Workflow marks share the owning session's account visibility. */
export function seenOwner(id: string): string {
  if (id.startsWith(SCOPE_MARK)) return id.slice(SCOPE_MARK.length);
  const prefix = id.startsWith(WORKFLOW_CLOSED_MARK) ? WORKFLOW_CLOSED_MARK : id.startsWith(RUN_CLEARED_MARK) ? RUN_CLEARED_MARK : id.startsWith(WORKFLOW_MARK) ? WORKFLOW_MARK : null;
  if (!prefix) return id;
  try {
    const pair: unknown = JSON.parse(id.slice(prefix.length));
    if (Array.isArray(pair) && pair.length === 2 && typeof pair[0] === 'string') return pair[0];
  } catch { /* An invalid workflow key has no session owner. */ }
  return id;
}

/** As many sessions as a record carries; past it, the oldest marks go. About 70 bytes each. */
export const MAX_MARKS = 5000;
const MAX_ID = 200;

/** The later of two marks; on the same moment, the one that says more was read, so a tie never lights a dot. */
export function laterMark(a: SeenMark | undefined, b: SeenMark | undefined): SeenMark | undefined {
  if (!a) return b;
  if (!b) return a;
  if (a[1] !== b[1]) return a[1] > b[1] ? a : b;
  return a[0] >= b[0] ? a : b;
}

/** Every record as one: per session, the later mark. */
export function mergeMarks(records: readonly SeenMarks[]): SeenMarks {
  const out: Record<string, SeenMark> = {};
  for (const record of records) for (const [id, mark] of Object.entries(record)) {
    const prior = Object.hasOwn(out, id) ? out[id] : undefined;
    // A stale window can acknowledge an older revision after another device has seen the newer one.
    out[id] = prior && isRevisionMark(id) && prior[0] !== mark[0]
      ? prior[0] > mark[0] ? prior : mark
      : laterMark(prior, mark)!;
  }
  return out;
}

/** What the window reads (shared/unread.ts): each session's activity when it was last marked. */
export function seenOfMarks(marks: SeenMarks): Seen {
  return Object.fromEntries(Object.entries(marks).map(([id, [at]]) => [id, at]));
}

// Scheduled runs can outlive their temporary lead. Keep their acknowledgements and clears locally under
// the same size bound. SeenSync checks the run itself before sharing its mark.
export function isRunMark(id: string): boolean {
  const prefix = id.startsWith(WORKFLOW_MARK) ? WORKFLOW_MARK : id.startsWith(RUN_CLEARED_MARK) ? RUN_CLEARED_MARK : null;
  if (!prefix) return false;
  try {
    const pair: unknown = JSON.parse(id.slice(prefix.length));
    return Array.isArray(pair) && pair.length === 2 && typeof pair[1] === 'string' && pair[1].startsWith('run:');
  } catch { return false; }
}

/** Keep the newest MAX_MARKS for known sessions and failed runs. */
export function pruneMarks(marks: SeenMarks, ids: ReadonlySet<string>): SeenMarks {
  const kept = Object.entries(marks).filter(([id]) => ids.has(seenOwner(id)) || isRunMark(id));
  if (kept.length === Object.keys(marks).length && kept.length <= MAX_MARKS) return marks;
  return Object.fromEntries(kept.sort((a, b) => b[1][1] - a[1][1]).slice(0, MAX_MARKS));
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** Stored or sent marks, kept only where they are an id with two numbers; at most `MAX_MARKS`. */
export function asMarks(value: unknown): SeenMarks {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const kept = Object.entries(value).filter((e): e is [string, [number, number]] => {
    const [id, mark] = e;
    return id.length > 0 && id.length < MAX_ID && Array.isArray(mark) && mark.length === 2 && finite(mark[0]) && finite(mark[1]);
  });
  return Object.fromEntries(kept.sort((a, b) => b[1][1] - a[1][1]).slice(0, MAX_MARKS).map(([id, [at, by]]) => [id, [at, by] as const]));
}

/**
 * A computer's whole record as it is sealed: its marks and the computer. `split`: written by a computer that also
 * writes a record per session, which a reader that knows them takes instead; one from before ignores the flag.
 */
export interface SeenRecord {
  v: 1;
  kind: 'seen';
  machine: Machine;
  marks: SeenMarks;
  split?: true;
}

export const seenRecordOf = (machine: Machine, marks: SeenMarks, split = false): SeenRecord => ({ v: 1, kind: 'seen', machine: { id: machine.id, name: machine.name }, marks, ...(split ? { split: true as const } : {}) });

/** One session's marks made on a computer, as sealed: only marks that session owns (`seenOwner`). */
export interface SeenSessionRecord {
  v: 2;
  kind: 'seen-session';
  machine: Machine;
  session: string;
  marks: SeenMarks;
}

export const seenSessionRecordOf = (machine: Machine, session: string, marks: SeenMarks): SeenSessionRecord => ({ v: 2, kind: 'seen-session', machine: { id: machine.id, name: machine.name }, session, marks });

/** A computer's marks grouped by the session that owns each (`seenOwner`). */
export function marksBySession(marks: SeenMarks): Map<string, SeenMarks> {
  const out = new Map<string, Record<string, SeenMark>>();
  for (const [id, mark] of Object.entries(marks)) {
    const owner = seenOwner(id);
    const group = out.get(owner) ?? {};
    group[id] = mark;
    out.set(owner, group);
  }
  return out;
}

const machineIdOf = (r: Record<string, unknown>): string | null => {
  const machine = typeof r.machine === 'object' && r.machine !== null ? (r.machine as Record<string, unknown>) : null;
  return machine && typeof machine.id === 'string' && machine.id.length > 0 && machine.id.length < MAX_ID ? machine.id : null;
};

/** A session record as opened, or null; marks the session does not own are dropped. Writer and id are the caller's to check. */
export function asSeenSessionRecord(raw: unknown): { machineId: string; session: string; marks: SeenMarks } | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const machineId = machineIdOf(r);
  const session = typeof r.session === 'string' && r.session.length > 0 && r.session.length < MAX_ID ? r.session : null;
  if (r.kind !== 'seen-session' || !machineId || !session) return null;
  const marks = Object.fromEntries(Object.entries(asMarks(r.marks)).filter(([id]) => seenOwner(id) === session));
  return { machineId, session, marks };
}

/** A record as opened, or null when it is not one. Which machine may write it, and under which id, are the caller's to check. */
export function asSeenRecord(raw: unknown): { machineId: string; marks: SeenMarks; split: boolean } | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const machine = typeof r.machine === 'object' && r.machine !== null ? (r.machine as Record<string, unknown>) : null;
  const machineId = machine && typeof machine.id === 'string' && machine.id.length > 0 && machine.id.length < MAX_ID ? machine.id : null;
  if (r.kind !== 'seen' || !machineId) return null;
  return { machineId, marks: asMarks(r.marks), split: r.split === true };
}

const bytesOf = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;

/**
 * A record of what was seen, noted (`at`) with the account's number of the write that said it, before it is sealed again
 * under a new account key: the re-seal gives it a new number, and the order a computer's records were written in is what
 * says which of them counts. One noted before keeps its first number.
 *
 * Never longer than it was, so an account that is full can still change its key: the computer's name goes, and `v` when
 * that is not enough, neither of which any reader takes. Null when it is no such record, is noted already, or would
 * still be longer.
 */
export function withSaidAt(raw: unknown, seq: number): Record<string, unknown> | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const machine = machineIdOf(r);
  if ((r.kind !== 'seen' && r.kind !== 'seen-session') || !machine || r.at !== undefined) return null;
  const noted: Record<string, unknown> = { ...r, machine: { id: machine }, at: seq };
  const { v: _v, ...shorter } = noted;
  const room = bytesOf(raw);
  return [noted, shorter].find((record) => bytesOf(record) <= room) ?? null;
}

/** The number noted by `withSaidAt`; null when the record is as its computer wrote it. */
export function saidAtOf(raw: unknown): number | null {
  const at = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>).at : null;
  return typeof at === 'number' && Number.isSafeInteger(at) && at > 0 ? at : null;
}
