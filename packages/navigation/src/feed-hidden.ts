// Posts the user hid from Kestrel Feed. Hiding answers, reads and ends nothing: the post is out of the feed and its count
// while the same occurrence of it lasts, on every computer of the account, and is back when something new waits.
//
// A mark is `<session>|<slot>` with the occurrence it was made for, so a renewed card, a new failure or a new result is
// another occurrence and shows. The occurrence is a digest: a rev may hold a note's own words, which are not a mark's to
// carry. The session comes first in the id so a mark follows its session (kept off Kestrel Connect, deleted).
//
// The same record keeps a next step in the feed once its session was read or opened there (`keepMark`): the slot `kept`,
// which no post has. It hides nothing, ends with the step, and a version that does not know it holds, passes on and
// ends it as any other mark.
import { sessionDot, sha256Hex, statusOf, type Seen } from '@kestrel/agent-contract/core';
import { activityAt } from '@kestrel/agent-contract/sidebar';
import type { FeedPost, FeedSession } from './feed.ts';

/** The marks: the occurrence hidden, or the next step kept, by `<session>|<slot>`. */
export type HiddenPosts = Readonly<Record<string, string>>;
export interface HideMark { id: string; rev: string }

/** The most marks of each kind held. Past it one more is refused: dropping an old one would undo what the user did. */
export const HIDDEN_MAX = 1000;
/** The most marks one request takes: within a request's size at the longest ids. */
export const HIDE_BATCH = 150;
const ID_MAX = 300;
/** `<session>|<slot>` in plain ids: nothing that grows when it is written as JSON. */
const MARK_ID = /^[^|"\\]+\|[!#-[\]-~]+$/;
const REV_CHARS = 16;

const digest = (text: string): string => sha256Hex(text).slice(0, REV_CHARS);
const mark = (sessionId: string, slot: string, rev: string): HideMark => ({ id: `${sessionId}|${slot}`, rev: digest(rev) });
const RESULT = 'result';
const REQUEST = 'request:';
const INPUT = 'input:';
const KEPT = 'kept';

/** The session a mark is about. */
export const hiddenSession = (id: string): string => id.slice(0, Math.max(0, id.indexOf('|')));

export const activityRev = (s: Pick<FeedSession, 'note' | 'updatedAt' | 'lastActivityAt'>): string => `${s.note}@${activityAt(s)}`;

/** What hiding a post marks: its one occurrence, or, for a result or a request several sessions share, one for each. */
export function hideMarks(post: FeedPost): HideMark[] {
  if (post.type === 'result') {
    const revs = post.rev.split('|');
    return post.sessionIds.map((id, i) => mark(id, RESULT, revs[i] ?? ''));
  }
  const { source, sessionId, rev } = post;
  // By the card itself: the first of a session's cards has the session's key, which the next one takes over.
  if (source.type === 'input') return [mark(sessionId, `${INPUT}${source.cardId}`, rev)];
  if (source.type === 'request') return (source.linked ?? [sessionId]).map((id) => mark(id, `${REQUEST}${digest(post.key)}`, rev));
  if (source.type === 'waiting') return [mark(sessionId, 'waiting', rev)];
  return [mark(sessionId, post.key.slice(`s:${sessionId}:`.length), rev)];
}

/** The mark of a next step read or opened in the feed and not answered: reading a question is not answering it. */
export const keepMark = (sessionId: string, messageId: string): HideMark => mark(sessionId, KEPT, messageId);
export const isKeepMark = (id: string): boolean => id.slice(hiddenSession(id).length + 1) === KEPT;
export function isKept(sessionId: string, messageId: string, marks: HiddenPosts): boolean {
  const { id, rev } = keepMark(sessionId, messageId);
  return marks[id] === rev;
}

/** Whether a post is hidden: a result once every session in it is, a request once it is for any session it is linked to. */
export function isHidden(post: FeedPost, hidden: HiddenPosts): boolean {
  const marks = hideMarks(post);
  const on = (m: HideMark) => hidden[m.id] === m.rev;
  return post.type === 'result' ? marks.every(on) : marks.some(on);
}

/** `hidden` with these marks made, or taken away. A mark made for a later occurrence is not taken by an older one's. */
export function withMarks(hidden: HiddenPosts, marks: readonly HideMark[], on: boolean): HiddenPosts {
  if (on) return { ...hidden, ...Object.fromEntries(marks.map((m) => [m.id, m.rev])) };
  const gone = new Set(marks.filter((m) => hidden[m.id] === m.rev).map((m) => m.id));
  return gone.size === 0 ? hidden : Object.fromEntries(Object.entries(hidden).filter(([id]) => !gone.has(id)));
}

const isMark = (id: unknown, rev: unknown): boolean => typeof id === 'string' && id.length <= ID_MAX && MARK_ID.test(id) && /^[!-~]+$/.test(id) && typeof rev === 'string' && rev.length === REV_CHARS && /^[0-9a-f]+$/.test(rev);

/** Marks from outside (a window, the account), or null when one of them is none. */
export function asHideMarks(value: unknown): HideMark[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > HIDE_BATCH) return null;
  const marks = value as Partial<HideMark>[];
  return marks.every((m) => typeof m === 'object' && m !== null && isMark(m.id, m.rev)) ? marks.map((m) => ({ id: m.id!, rev: m.rev! })) : null;
}

export function sanitizeHidden(value: unknown): HiddenPosts {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([id, rev]) => isMark(id, rev)));
}

/**
 * Whether the occurrence a mark was made for is still there, read from its session's row where that session runs. Only a
 * row that says so ends a mark: one that does not know its cards (`cardsRead` false, just after a start) leaves it.
 */
export function stillThere(id: string, rev: string, s: FeedSession, seen: Seen | null, cardsRead: boolean): boolean {
  const slot = id.slice(s.id.length + 1);
  const is = (text: string) => digest(text) === rev;
  if (slot === RESULT) return sessionDot(s, seen) === 'unread' && is(`${s.id}@${activityAt(s)}`);
  if (slot === 'failed') return statusOf(s) === 'failed' && is(activityRev(s));
  if (slot === 'waiting') return s.state === 'attention' && is(activityRev(s));
  if (slot.startsWith(REQUEST)) return s.request === 'open' || s.request === 'draft';
  if (slot.startsWith(INPUT)) return s.state === 'attention' && (!s.pendingInputIds?.length || s.pendingInputIds.includes(slot.slice(INPUT.length)));
  if (!cardsRead) return true;
  const cards = s.openCards;
  return [cards?.next, ...(cards?.suggestions ?? []).map((c) => c.id), ...(cards?.reviews ?? []).map((r) => r.endMark)].some((card) => card !== undefined && is(card));
}
