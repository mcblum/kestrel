// Which posts Kestrel Feed shows, and in what order. Pure, shared with the UI, and worked out from the sessions' rows
// alone: no conversation is read to know what waits, so a long feed costs what the Overview does. Nothing here decides
// what "waiting", "unread" or "working" means: `overviewSections` does, for the Overview and the feed alike, and the
// feed adds only the cards a finished session still holds for the user (a decision card, an open next step). Unread parts
// of one delegation are one post with all of them here, where the Overview lists the session above them alone.
//
// Order: what waits on the user, then results. `feedOf` gives each oldest first, and `inFeedOrder` puts them in the order
// the user chose. Work still running is a count.
//
// A post has two names. `key` is what it is about and survives the card being replaced (a design handed over again, a
// next step asked anew), so the post stays where it is and keeps what was typed in it. `rev` is this one occurrence, so
// a post handled once is shown again when something new waits under the same key.
import { DESIGN_KIND, VERIFY_KIND } from '@kestrel/agent-contract/reviews';
import { isDecisionKind, type RequestAttention } from '@kestrel/agent-contract/sessions';
import { activityAt } from '@kestrel/agent-contract/sidebar';
import { isUnread, statusOf, type Seen, type SessionView, type Workstream } from '@kestrel/agent-contract/core';
import { ancestorsOf, delegateParents, type DelegateLink } from './delegation.ts';
import { activityRev, isHidden, isKept, type HiddenPosts } from './feed-hidden.ts';
import { overviewSections } from './overview.ts';

export type FeedSession = Pick<SessionView, 'id' | 'title' | 'state' | 'note' | 'updatedAt'> &
  Partial<Pick<SessionView, 'request' | 'stopped' | 'markedComplete' | 'lastActivityAt' | 'openCards' | 'pendingInputIds' | 'createdAt'>>;

/** What a post is about, enough to find its card in the session's conversation. */
export type FeedSource =
  /** A permission, plan or question card, by its id. */
  | { type: 'input'; cardId: string }
  /** The session says it waits, and its row does not say on which card. */
  | { type: 'waiting' }
  | { type: 'next'; messageId: string }
  /** `about`: the session whose work the card is of, when another holds it. */
  | { type: 'suggestion'; suggestionId: string; kind: string; about?: string }
  /** The review of a session's own work ended with findings open. */
  | { type: 'review'; reviewerId: string; cardId?: string }
  | { type: 'failed' }
  /** `linked`: every session linked to the request. */
  | { type: 'request'; attention: RequestAttention; linked?: readonly string[] };

interface PostBase {
  key: string;
  rev: string;
  /** The session it is read from and answered in. */
  sessionId: string;
  /** When it started waiting, or finished, ms since 1970. */
  at: number;
}

export interface WaitingPost extends PostBase {
  type: 'waiting';
  source: FeedSource;
}

export interface ResultPost extends PostBase {
  type: 'result';
  /** Every session this result closes, `sessionId` first; more than one when they finished as parts of one piece of work. */
  sessionIds: readonly string[];
  /** The workstream they are parts of, when that is what holds them together. */
  workstreamId?: string;
}

export type FeedPost = WaitingPost | ResultPost;

export interface FeedInput<T extends FeedSession> {
  /** The sessions the Overview lists. */
  sessions: readonly T[];
  seen: Seen | null;
  /** The sessions whose pull request needs the user (`attentionBySession`). */
  attention: ReadonlyMap<string, RequestAttention>;
  links: readonly DelegateLink[];
  workstreams: readonly Pick<Workstream, 'id' | 'sessionIds'>[];
  /** Sessions listed on no page that hold a card for the user (a factory's foreman): their cards are posts, they are not. */
  unlisted?: readonly T[];
  /** The posts the user hid, and the next steps kept though their session was read (feed-hidden.ts). */
  hidden?: HiddenPosts;
}

export interface Feed {
  waiting: WaitingPost[];
  results: ResultPost[];
  /** The posts among them that are hidden, in the same order: in neither list, and still what they were. */
  hidden: FeedPost[];
  /** How many sessions are at work: the Overview's Working count. */
  running: number;
}

const waitedLongest = (a: FeedPost, b: FeedPost): number => a.at - b.at || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

/** The cards a session waits on, by its state: the ones the Overview lists under Needs you, one post for each card. */
function stateSources(s: FeedSession): { slot: string; rev: string; source: FeedSource }[] {
  const status = statusOf(s);
  if (status === 'failed') return [{ slot: 'failed', rev: activityRev(s), source: { type: 'failed' } }];
  if (status !== 'needs-you') return [];
  // The first card keeps one key for the session, so a request made again after a restart renews its post.
  const inputs = (s.pendingInputIds ?? []).map((cardId, i) => ({ slot: i === 0 ? 'input' : `input:${cardId}`, rev: cardId, source: { type: 'input', cardId } as const }));
  if (inputs.length > 0) return inputs;
  const reviews = (s.openCards?.reviews ?? []).flatMap((r) => (r.endMark
    ? [{ slot: `review:${r.reviewerId}`, rev: r.endMark, source: { type: 'review', reviewerId: r.reviewerId, ...(r.cardId ? { cardId: r.cardId } : {}) } as const }]
    : []));
  if (reviews.length > 0) return reviews;
  // A decision card it holds is what it waits on, and is a post already.
  if (decisionSources(s).length > 0) return [];
  return [{ slot: 'input', rev: activityRev(s), source: { type: 'waiting' } }];
}

/** The decision cards a session holds, whatever else it is doing. A design handed over again takes its post over. */
function decisionSources(s: FeedSession): { slot: string; rev: string; source: FeedSource }[] {
  const cards = (s.openCards?.suggestions ?? []).filter((c) => isDecisionKind(c.kind));
  const latest = new Map<string, { slot: string; rev: string; source: FeedSource }>();
  for (const c of cards) {
    const renewed = c.kind === DESIGN_KIND || c.kind === VERIFY_KIND;
    const slot = renewed ? `${c.kind}${c.about ? `:${c.about}` : ''}` : `card:${c.id}`;
    latest.set(slot, { slot, rev: c.id, source: { type: 'suggestion', suggestionId: c.id, kind: c.kind!, ...(c.about ? { about: c.about } : {}) } });
  }
  return [...latest.values()];
}

/** The open next step of a session at rest, until it is answered, or the session is read other than in the feed (as the Overview's Unread). */
function nextSource(s: FeedSession, seen: Seen | null, marks: HiddenPosts = {}): { slot: string; rev: string; source: FeedSource }[] {
  const messageId = s.openCards?.next;
  if (!messageId || s.state === 'running' || s.state === 'attention') return [];
  if (!isUnread(s, seen) && !isKept(s.id, messageId, marks)) return [];
  return [{ slot: 'next', rev: messageId, source: { type: 'next', messageId } }];
}

const requestRev = (a: RequestAttention): string => a.reasons.map((r) => `${r.reason}:${r.occurrence}`).join('|');

/** The requests that need the user, one post each, however many sessions are linked to one. */
function requestPosts(rows: readonly FeedSession[], attention: ReadonlyMap<string, RequestAttention>): WaitingPost[] {
  const posts = new Map<string, WaitingPost>();
  const linkedTo = new Map<string, readonly string[]>();
  for (const s of rows) {
    const found = attention.get(s.id);
    if (!found || statusOf(s) === 'failed') continue;
    const key = `request:${found.host}:${found.url || `${s.id}#${found.number}`}`;
    const linked = linkedTo.get(key) ?? [];
    linkedTo.set(key, [...linked, s.id]);
    if (!posts.has(key)) posts.set(key, { type: 'waiting', key, rev: requestRev(found), sessionId: s.id, at: s.updatedAt, source: { type: 'request', attention: found } });
  }
  return [...posts.values()].map((post) => {
    const linked = linkedTo.get(post.key)!;
    return linked.length > 1 && post.source.type === 'request' ? { ...post, source: { ...post.source, linked } } : post;
  });
}

/** The top of the delegation a session is part of, by the recorded links only. */
const rootOf = (id: string, parents: ReadonlyMap<string, string>): string => ancestorsOf(id, parents).at(-1) ?? id;

/** Finished sessions as results: the parts of one workstream, or of one delegation, together. */
function resultPosts(rows: readonly FeedSession[], input: Pick<FeedInput<FeedSession>, 'links' | 'workstreams'>): ResultPost[] {
  const parents = delegateParents(input.links);
  const streams = new Map(input.workstreams.flatMap((w) => w.sessionIds.map((id) => [id, w.id] as const)));
  const groups = new Map<string, { sessions: FeedSession[]; root: string; workstreamId?: string }>();
  for (const s of rows) {
    const root = rootOf(s.id, parents);
    const workstreamId = streams.get(s.id) ?? streams.get(root);
    const id = workstreamId ? `w:${workstreamId}` : `s:${root}`;
    const group = groups.get(id) ?? { sessions: [], root, ...(workstreamId ? { workstreamId } : {}) };
    groups.set(id, { ...group, sessions: [...group.sessions, s] });
  }
  return [...groups].map(([id, { sessions, root, workstreamId }]) => {
    const newest = [...sessions].sort((a, b) => b.updatedAt - a.updatedAt);
    // The session the others worked for tells the result; without it, the last to finish does.
    const above = newest.find((s) => sessions.every((other) => other === s || rootOf(other.id, parents) === s.id));
    const lead = above ?? newest.find((s) => s.id === root) ?? newest[0]!;
    const rest = sessions.filter((s) => s !== lead).sort((a, b) => a.updatedAt - b.updatedAt);
    const parts = sessions.length > 1;
    return {
      type: 'result', key: `result:${id}`, rev: [lead, ...rest].map((s) => `${s.id}@${activityAt(s)}`).join('|'), sessionId: lead.id, at: newest[0]!.updatedAt,
      sessionIds: [lead.id, ...rest.map((s) => s.id)], ...(parts && workstreamId ? { workstreamId } : {}),
    };
  });
}

/**
 * The sessions whose work is on a waiting card of another: the designers of a design review, a verifier, the reviewer
 * whose findings wait. Until it is settled their own finished turn is that card, not a result as well.
 */
function onCards(rows: readonly FeedSession[], waiting: readonly WaitingPost[]): string[] {
  return [
    ...rows.flatMap((s) => (s.openCards?.suggestions ?? []).filter((c) => isDecisionKind(c.kind)).flatMap((c) => [...(c.about ? [c.about] : []), ...(c.also ?? [])])),
    ...waiting.flatMap((p) => (p.source.type === 'review' ? [p.source.reviewerId] : [])),
  ];
}

/**
 * Whether a session's work was on a card the user has since decided, and it has done nothing after it. Not read for that:
 * the Overview still lists it as unread, and its next turn is a result here.
 */
function decidedAlready(rows: readonly FeedSession[]): (s: FeedSession) => boolean {
  const through = new Map<string, number>();
  for (const { about, through: at } of rows.flatMap((s) => s.openCards?.settled ?? [])) through.set(about, Math.max(at, through.get(about) ?? 0));
  return (s) => activityAt(s) <= (through.get(s.id) ?? -1);
}

/** Every post of the feed, from the rows the Overview lists. */
export function feedOf<T extends FeedSession>(input: FeedInput<T>): Feed {
  const { rows, counts } = overviewSections(input.sessions as readonly (T & SessionView)[], input.seen, input.attention);
  const posts = (s: T, sources: ReturnType<typeof decisionSources>): WaitingPost[] => sources
    .map(({ slot, rev, source }) => ({ type: 'waiting', key: `s:${s.id}:${slot}`, rev, sessionId: s.id, at: s.updatedAt, source }));
  const own = [
    ...input.sessions.flatMap((s) => posts(s, [...stateSources(s), ...decisionSources(s), ...nextSource(s, input.seen, input.hidden)])),
    ...(input.unlisted ?? []).flatMap((s) => posts(s, decisionSources(s))),
  ];
  const waiting = [...own, ...requestPosts(rows['needs-you'], input.attention)].sort(waitedLongest);
  // A session with something to answer is one post, not also a result; nor is work a card shows, or showed the user.
  const holders = [...input.sessions, ...(input.unlisted ?? [])];
  const asking = new Set([...waiting.map((p) => p.sessionId), ...onCards(holders, waiting)]);
  const decided = decidedAlready(holders);
  const results = resultPosts(rows.unread.filter((s) => !asking.has(s.id) && !decided(s)), input).sort(waitedLongest);
  // Hidden after the rest is worked out: a hidden question still keeps its session from being a result as well.
  const { hidden = {} } = input;
  const shown = (post: FeedPost) => !isHidden(post, hidden);
  return { waiting: waiting.filter(shown), results: results.filter(shown), hidden: [...waiting, ...results].filter((p) => !shown(p)), running: counts.working };
}

/** Which end of each part of the feed has the newer posts. What waits on the user stays before the results in both. */
export type FeedOrder = 'newest' | 'oldest';

/** A stored order, checked: whatever is not one is newest first. */
export const asFeedOrder = (raw: string): FeedOrder => (raw === 'oldest' ? 'oldest' : 'newest');

export const FEED_ORDER_LABEL: Record<FeedOrder, string> = { newest: 'Newest first', oldest: 'Oldest first' };

/** Posts in the order asked for. The key settles a tie, so the order never flickers. */
export function inFeedOrder<T extends FeedPost>(posts: readonly T[], order: FeedOrder): T[] {
  return [...posts].sort(order === 'oldest' ? waitedLongest : (a, b) => waitedLongest(b, a));
}

/** A post was handled here: this occurrence of it, so a renewed one is live again. */
export const occurrenceOf = (post: Pick<FeedPost, 'key' | 'rev'>): string => JSON.stringify([post.key, post.rev]);

/** "5 waiting for you", "1 new result", "3 running": the parts of the header that say something. */
export function feedCounts(feed: { waiting: number; results: number; running: number }): string[] {
  return [
    ...(feed.waiting > 0 ? [`${feed.waiting} waiting for you`] : []),
    ...(feed.results > 0 ? [`${feed.results} new ${feed.results === 1 ? 'result' : 'results'}`] : []),
    ...(feed.running > 0 ? [`${feed.running} running`] : []),
  ];
}
