// What the user has archived: put out of sight, not deleted. Stored as one small setting. Pure.

export type ArchiveKind = 'session' | 'project' | 'group';

export interface Archived {
  sessions: string[];
  projects: string[];
  groups: string[];
  /**
   * For a session archived with the sessions under it: the ones that archive itself put away, by the top session's id.
   * Restoring the top one restores exactly these, so a session archived by itself earlier stays archived. Absent when none.
   */
  along?: Record<string, string[]>;
}

export const NOTHING_ARCHIVED: Archived = { sessions: [], projects: [], groups: [] };
const KEY: Record<ArchiveKind, 'sessions' | 'projects' | 'groups'> = { session: 'sessions', project: 'projects', group: 'groups' };

export const isArchiveKind = (value: unknown): value is ArchiveKind => value === 'session' || value === 'project' || value === 'group';

const ids = (value: unknown): string[] => (Array.isArray(value) ? [...new Set(value.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length < 200))] : []);

export function sanitizeArchived(value: unknown): Archived {
  const v = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const sessions = ids(v.sessions);
  const raw = typeof v.along === 'object' && v.along !== null && !Array.isArray(v.along) ? (v.along as Record<string, unknown>) : {};
  // Kept only between sessions that are both still archived.
  const along = Object.entries(raw).flatMap(([top, list]): [string, string[]][] => {
    const kept = sessions.includes(top) ? ids(list).filter((id) => id !== top && sessions.includes(id)) : [];
    return kept.length > 0 ? [[top, kept]] : [];
  });
  return withAlong({ sessions, projects: ids(v.projects), groups: ids(v.groups) }, Object.fromEntries(along));
}

/** The record with this `along`, which is left off while it is empty. */
function withAlong(archived: Archived, along: Record<string, string[]>): Archived {
  const { along: _was, ...rest } = archived;
  return Object.keys(along).length > 0 ? { ...rest, along } : rest;
}

/**
 * Archive a session with the sessions under it (`ids`: the top one and those going along). Those already archived
 * stay as they were and are not recorded: only what this archive put away comes back with the top one. Returns the
 * same object when nothing changes.
 */
export function archiveSessions(archived: Archived, topId: string, ids: readonly string[]): Archived {
  const fresh = [...new Set([topId, ...ids])].filter((id) => !archived.sessions.includes(id));
  if (fresh.length === 0) return archived;
  const others = fresh.filter((id) => id !== topId);
  // Added to what an earlier archive of the same session took: archiving it again (one under it restored since) loses none of that.
  const along = { ...archived.along, ...(others.length > 0 ? { [topId]: [...(archived.along?.[topId] ?? []), ...others] } : {}) };
  return withAlong({ ...archived, sessions: [...archived.sessions, ...fresh] }, along);
}

/**
 * Restore a session, with the sessions its archive took along (`archiveSessions`). One restored by itself is no
 * longer anyone's to bring back. Returns the same object when it was not archived.
 */
export function restoreSession(archived: Archived, id: string): Archived {
  if (!archived.sessions.includes(id)) return archived;
  const back = new Set([id, ...(archived.along?.[id] ?? [])]);
  return restoreArchivedIds(archived, back);
}

/** Undo a receipt without following membership or a newer archive's descendants. */
export function restoreArchivedIds(archived: Archived, back: ReadonlySet<string>): Archived {
  if (!archived.sessions.some(id => back.has(id))) return archived;
  const along = Object.entries(archived.along ?? {}).flatMap(([top, list]): [string, string[]][] => {
    const kept = back.has(top) ? [] : list.filter((each) => !back.has(each));
    return kept.length > 0 ? [[top, kept]] : [];
  });
  return withAlong({ ...archived, sessions: archived.sessions.filter((each) => !back.has(each)) }, Object.fromEntries(along));
}

/**
 * A session an archive above took along becomes archived in its own right: no longer anyone's to bring back, so a
 * Restore of the one above leaves it archived. Returns the same object when it is not one taken along.
 */
export function archivedInOwnRight(archived: Archived, id: string): Archived {
  if (!archived.sessions.includes(id) || !Object.values(archived.along ?? {}).some((list) => list.includes(id))) return archived;
  const along = Object.entries(archived.along ?? {}).flatMap(([top, list]): [string, string[]][] => {
    const kept = list.filter((each) => each !== id);
    return kept.length > 0 ? [[top, kept]] : [];
  });
  return withAlong(archived, Object.fromEntries(along));
}

/** Archive or restore one thing. Returns the same object when nothing changes. A session restored takes along what its archive did (`restoreSession`). */
export function setArchived(archived: Archived, kind: ArchiveKind, id: string, on: boolean): Archived {
  if (kind === 'session' && !on) return restoreSession(archived, id);
  const key = KEY[kind];
  const has = archived[key].includes(id);
  if (has === on) return archived;
  return { ...archived, [key]: on ? [...archived[key], id] : archived[key].filter((x) => x !== id) };
}

/** Forget ids that no longer exist, so a deleted thing does not linger in the list. */
export function pruneArchived(archived: Archived, existing: { sessions: ReadonlySet<string>; projects: ReadonlySet<string>; groups: ReadonlySet<string> }): Archived {
  const next = { sessions: archived.sessions.filter((x) => existing.sessions.has(x)), projects: archived.projects.filter((x) => existing.projects.has(x)), groups: archived.groups.filter((x) => existing.groups.has(x)) };
  if (next.sessions.length === archived.sessions.length && next.projects.length === archived.projects.length && next.groups.length === archived.groups.length) return archived;
  // `sanitizeArchived` drops what `along` says of a session that is gone.
  return sanitizeArchived({ ...next, along: archived.along });
}

/**
 * Whether a session is out of sight: archived itself, in an archived group, or belonging to an
 * archived project.
 */
export function sessionHidden(session: { id: string; groupId: string | null; projectId: string | null }, archived: Archived): boolean {
  return archived.sessions.includes(session.id) || (session.groupId !== null && archived.groups.includes(session.groupId)) || (session.projectId !== null && archived.projects.includes(session.projectId));
}
