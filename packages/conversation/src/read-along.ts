// What a session row's Mark as read takes along (Matt, 2026-11-29: "Mark as read as a right-click option for a
// session which marks all of its children as read, too"). Pure, shared with the UI. What "unread" means is
// unread.ts's (`sessionDot`); this only says which sessions go with the row.
//
// A session takes along everything under it by `delegate` (`subtreeIds`; a handoff or a fork is not under it).
// The lead of a workstream is drawn as the workstream's row, with every session of the workstream under it, so it
// takes those along too, and so does the workstream's own menu.
import type { Link, SessionState, Workstream } from '@kestrel/agent-contract/core';
import { isChildLink } from '@kestrel/agent-contract/core';
import { markSeen, sessionDot, type Seen } from '@kestrel/agent-contract/core';
import { leadOf } from '@kestrel/agent-contract/delegation';
import { activityAt } from '@kestrel/agent-contract/sidebar';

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

const NOT_HELD: ReadonlySet<string> = new Set();

/** How many session ids one request to mark sessions takes (POST /api/seen). */
export const SEEN_BATCH = 500;

/** `ids` in the batches one request each takes, in order. */
export const seenBatches = (ids: readonly string[]): string[][] => Array.from({ length: Math.ceil(ids.length / SEEN_BATCH) }, (_, n) => ids.slice(n * SEEN_BATCH, (n + 1) * SEEN_BATCH));

/**
 * What opening a session reads (Matt, 2026-12-23: "the lead is supposed to report"): the session itself while it has
 * activity not yet looked at, and the unread ones of everything drawn under it, folded or not, so a lead that was read
 * never keeps a green dot for a session under it. `held`: the sessions marked unread on purpose while this one is open,
 * which stay unread. Each is held on its own: with the open session held, what is under it is still read.
 */
export function readOnOpen(sessionId: string, input: ReadAlongInput, seen: Seen, held: ReadonlySet<string> = NOT_HELD): string[] {
  const open = input.sessions.find((s) => s.id === sessionId);
  if (!open) return [];
  const under = unreadAlong(sessionId, input, seen).filter((id) => id !== sessionId && !held.has(id));
  return held.has(sessionId) || markSeen(seen, open) === seen ? under : [sessionId, ...under];
}

/** One look at a session as it stood: asked for once, however often the window is told of a change meanwhile. */
export const seenKey = (session: Readable): string => `${session.id}:${activityAt(session)}`;

/**
 * Of the sessions opening one reads (`readOnOpen`), the next request's worth not asked for yet, with the key each is
 * remembered by. A session already asked for as it stands now is left out whether its request was answered or not, so
 * a change to another session, or another tab coming in front, never sends it twice; new activity makes it a new look.
 */
export function nextToAsk(ids: readonly string[], sessions: readonly Readable[], asked: ReadonlySet<string>): { ids: string[]; keys: string[] } {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const fresh = ids.flatMap((id) => {
    const session = byId.get(id);
    const key = session && seenKey(session);
    return key && !asked.has(key) ? [{ id, key }] : [];
  }).slice(0, SEEN_BATCH);
  return { ids: fresh.map((each) => each.id), keys: fresh.map((each) => each.key) };
}

/**
 * Of the looks asked for, those the seen record has taken (the session reads as looked at as it stands) or that no
 * longer stand (the session did something more, or is gone). They are forgotten, so a session marked unread again
 * from another device is read when it is next opened here, with no new activity needed.
 */
export function settledLooks(asked: ReadonlySet<string>, sessions: readonly Readable[], seen: Seen): string[] {
  if (asked.size === 0) return [];
  const byId = new Map(sessions.map((s) => [s.id, s]));
  return [...asked].filter((key) => {
    const session = byId.get(key.slice(0, key.lastIndexOf(':')));
    return !session || seenKey(session) !== key || markSeen(seen, session) === seen;
  });
}
