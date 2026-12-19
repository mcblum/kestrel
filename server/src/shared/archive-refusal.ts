// An archive the account asked for and the computer the session runs on could not carry out (issue 123). Pure and
// browser-safe.
//
// The owner sets the session's archive field back to `{ refused, by }` (arrangement-setback.ts); every device has it
// through the account's arrangement, so every device can say why, then or later. This module reads the set-backs out of
// the fields onto the sessions' views (`withArchiveRefusals`), says which are new to a window since its last push
// (`archiveRefusalsSince`), lists them for a phone (`refusalsOf`), and holds every word said about them, each a named
// function, so their wording is changed in one place. What is news is `notificationsOf`'s (notifications.ts), which reads
// `archiveRefused` off the sessions it is handed.
import type { ArchiveRefused, SessionView, WorkspaceState } from '@kestrel/agent-contract/model';
import { archivedField } from './account-archive.ts';
import { asSetBack } from './arrangement-setback.ts';
import type { Fields } from '@kestrel/agent-contract/shared/arrangement';

const ARCHIVED_SUFFIX = '|archived';

/** The set-back of a session's archive field, as its view carries it; null when the field is not a set-back. */
export function archiveRefusedOf(fields: Fields | null, sessionId: string): ArchiveRefused | null {
  const entry = fields?.[archivedField(sessionId)];
  const back = entry ? asSetBack(entry[1]) : null;
  return entry && back ? { reason: back.refused, by: back.by, at: entry[0] } : null;
}

/** Every set-back in the fields, by session id. */
function setBacks(fields: Fields | null): Map<string, ArchiveRefused> {
  const out = new Map<string, ArchiveRefused>();
  if (!fields) return out;
  for (const key of Object.keys(fields)) {
    if (!key.startsWith('s|') || !key.endsWith(ARCHIVED_SUFFIX)) continue;
    const id = key.slice(2, -ARCHIVED_SUFFIX.length);
    const refused = archiveRefusedOf(fields, id);
    if (refused) out.set(id, refused);
  }
  return out;
}

const withRefused = (sessions: SessionView[], backs: ReadonlyMap<string, ArchiveRefused>): SessionView[] => {
  if (!sessions.some((s) => backs.has(s.id))) return sessions;
  return sessions.map((s) => {
    const refused = backs.get(s.id);
    return refused ? { ...s, archiveRefused: refused } : s;
  });
};

/**
 * `state` with each session whose archive field is a set-back carrying it (`archiveRefused`), in sight and archived,
 * this computer's and other computers' alike. `state` itself when there is none, and every list nothing changed keeps
 * its identity.
 */
export function withArchiveRefusals(state: WorkspaceState, fields: Fields | null): WorkspaceState {
  const backs = setBacks(fields);
  if (backs.size === 0) return state;
  const sessions = withRefused(state.sessions, backs);
  const archived = withRefused(state.archived.sessions, backs);
  if (sessions === state.sessions && archived === state.archived.sessions) return state;
  return { ...state, sessions, ...(archived !== state.archived.sessions ? { archived: { ...state.archived, sessions: archived } } : {}) };
}

/** One set-back as a window, a phone or a notification names it. */
export interface ArchiveRefusalNotice extends ArchiveRefused {
  sessionId: string;
  title: string;
}

/** One set-back's key: the same set-back is the same key on every device, a later one (a later stamp) another. */
export const refusalKey = (sessionId: string, at: number): string => `${sessionId}\n${at}`;

type Refusable = Pick<SessionView, 'id' | 'title' | 'archiveRefused'>;

/** The set-backs the sessions carry, in sight first, then archived. */
export function refusalsOf(state: { sessions: readonly Refusable[]; archived: { sessions: readonly Refusable[] } }): ArchiveRefusalNotice[] {
  const out: ArchiveRefusalNotice[] = [];
  for (const s of [...state.sessions, ...state.archived.sessions]) if (s.archiveRefused) out.push({ sessionId: s.id, title: s.title, ...s.archiveRefused });
  return out;
}

/**
 * The set-backs new to a window since its last push, for its toast stack: each one the previous push did not carry (by
 * session and stamp). Nothing on the first push (`prev` null), as what was there when the window opened is not news;
 * one overridden since (archived again, restored) is no longer carried, so never shown.
 */
export function archiveRefusalsSince(prev: Pick<WorkspaceState, 'sessions' | 'archived'> | null, next: Pick<WorkspaceState, 'sessions' | 'archived'>): ArchiveRefusalNotice[] {
  if (!prev) return [];
  const had = new Set(refusalsOf(prev).map((r) => refusalKey(r.sessionId, r.at)));
  return refusalsOf(next).filter((r) => !had.has(refusalKey(r.sessionId, r.at)));
}

// ---- the words ----------------------------------

/** A notification's first line: the session's title, as every session notification has. */
export const archiveRefusedTitle = (title: string): string => title;
/** A notification's second line. */
export const archiveRefusedBody = (reason: string, by: string): string => `${by} could not archive this session. ${reason}`;
/** The window's toast, which stays until dismissed. */
export const archiveRefusedToast = (title: string, reason: string, by: string): string => `${archiveRefusedTitle(title)}\n${archiveRefusedBody(reason, by)}`;

/** What `archive_session` tells the agent when the archive is the account's (a session on another computer). */
export const archivedOnAccountTold = (title: string, id: string, machine: string): string =>
  `Archived “${title}” (${id}), which runs on ${machine}: it is out of sight on every device of the account now, and ${machine} carries the archive out when it next reads the account. If it cannot (a session under it still working, a failing archive script), it sets it back with the reason, the session shows again, and the user is told why. The user can undo it from the line in this conversation. Nothing was stopped or deleted.`;
/** What `restore_session` tells the agent when the restore is the account's. */
export const restoredOnAccountTold = (title: string, id: string, machine: string): string =>
  `Restored “${title}” (${id}), which runs on ${machine}: it is back in the sidebar on every device of the account now, with the sessions its archive took along, and ${machine} carries the restore out when it next reads the account. Nothing was started.`;
/** Why `archive_session` cannot archive a session on another computer whose archive is not the account's (no head: its project is kept off Kestrel Connect there). */
export const notOnAccount = (title: string, machine: string): string =>
  `“${title}” runs on ${machine}, and its project is kept off Kestrel Connect there, so its archive is not the account's and cannot be set from here. Tell the user; they can archive it on ${machine}.`;

// ---- a phone ------------------------------------------------------------------------------------------

/** The most ids, and set-backs, each list of `AccountArchiveView` carries. */
export const ACCOUNT_ARCHIVE_LISTED_MAX = 500;

/**
 * What a phone draws the account's archives by (`state.read` and the `state` push, as `accountArchive`). A phone takes
 * each desk's own sessions from that desk's state, so an archive set on the account while a session's computer sleeps
 * would not reach it: this says, of the sessions other computers run, which the account draws archived although their
 * computer still lists them (`archived`) and which it draws not archived although their computer lists them archived
 * (`restored`), by the one rule (`accountArchive`); and every set-back this desk holds, its own sessions' and others'
 * (`refused`). Each list is bounded by `ACCOUNT_ARCHIVE_LISTED_MAX`.
 */
export interface AccountArchiveView {
  archived: string[];
  restored: string[];
  refused: ArchiveRefusalNotice[];
}
