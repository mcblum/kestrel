// What a session row's Mark as read takes along (Matt, 2026-11-29: "Mark as read as a right-click option for a
// session which marks all of its children as read, too"). Pure, shared with the UI. What "unread" means is
// unread.ts's (`sessionDot`); this only says which sessions go with the row.
//
// A session takes along everything under it by `delegate` (`subtreeIds`; a handoff or a fork is not under it).
// The lead of a workstream is drawn as the workstream's row, with every session of the workstream under it, so it
// takes those along too, and so does the workstream's own menu.
import type { Link, SessionState, Workstream } from '@kestrel/agent-contract/model';
import { isChildLink } from '@kestrel/agent-contract/tree';
import { sessionDot, type Seen } from '@kestrel/agent-contract/shared/unread';
import { leadOf } from '@kestrel/agent-contract/shared/workstreams';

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
  return readAlongMany([sessionId], input);
}

/** Walk every project root together, including nested workstream leads and their descendants. */
export function readAlongMany(roots: readonly string[], input: Pick<ReadAlongInput, 'links' | 'workstreams'>): string[] {
  const children = new Map<string, string[]>();
  function add(parent: string, child: string) {
    const list = children.get(parent);
    if (list) list.push(child);
    else children.set(parent, [child]);
  }
  for (const link of input.links) if (isChildLink(link)) add(link.parentId, link.childId);
  for (const stream of input.workstreams) {
    const lead = leadOf(stream);
    if (lead) for (const member of stream.sessionIds.slice(1)) add(lead, member);
  }
  const stack = [...roots].reverse();
  const visited = new Set<string>();
  while (stack.length) {
    const id = stack.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const next = children.get(id);
    if (next) for (let i = next.length - 1; i >= 0; i--) stack.push(next[i]!);
  }
  return [...visited];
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
