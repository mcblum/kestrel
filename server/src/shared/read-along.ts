// What a session row's Mark as read takes along (Matt, 2026-11-29: "Mark as read as a right-click option for a
// session which marks all of its children as read, too"). Pure, shared with the UI. What "unread" means is
// unread.ts's (`sessionDot`); this only says which sessions go with the row.
//
// A session takes along everything under it by `delegate` (`subtreeIds`; a handoff or a fork is not under it).
// The lead of a workstream is drawn as the workstream's row, with every session of the workstream under it, so it
// takes those along too, and so does the workstream's own menu.
import type { Link, SessionState, Workstream } from '../model.ts';
import { subtreeIds } from '../tree.ts';
import { sessionDot, type Seen } from './unread.ts';
import { leadOf } from './workstreams.ts';

/** What this needs of a session. */
type Readable = { id: string; state: SessionState; updatedAt: number; lastActivityAt?: number };

export interface ReadAlongInput {
  /** The sessions in sight (archived ones are not). */
  sessions: readonly Readable[];
  links: readonly Link[];
  workstreams: readonly Pick<Workstream, 'sessionIds'>[];
}

/** The session and every session drawn under its row: its `delegate` subtree, and a workstream's sessions when it leads one. */
export function readAlong(sessionId: string, input: Pick<ReadAlongInput, 'links' | 'workstreams'>): string[] {
  const ids = subtreeIds(sessionId, input.links);
  for (const w of input.workstreams) if (leadOf(w) === sessionId) for (const id of w.sessionIds) for (const under of subtreeIds(id, input.links)) if (!ids.includes(under)) ids.push(under);
  return ids;
}

/** Of `ids`, the sessions in sight that are unread now, in that order. None before the first run (`seen` null). */
export function unreadOf(ids: readonly string[], sessions: readonly Readable[], seen: Seen | null): string[] {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  return ids.filter((id) => {
    const s = byId.get(id);
    return s !== undefined && sessionDot(s, seen) === 'unread';
  });
}

/** What the row's Mark as read marks: the unread ones of the session and everything drawn under it. */
export const unreadAlong = (sessionId: string, input: ReadAlongInput, seen: Seen | null): string[] => unreadOf(readAlong(sessionId, input), input.sessions, seen);
