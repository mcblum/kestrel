// The feed as the page, the sidebar's row and the rail all see it: worked out once for each change of what it is read
// from. Every part comes from the Overview's own sources (its sessions, the seen record, the pull requests that need the
// user), so the two agree.
import { useMemo } from 'react';
import type { WorkspaceState } from '@kestrel/agent-contract/core';
import { inView } from '@kestrel/agent-contract/core';
import { rowDot, type SessionView } from '@kestrel/agent-contract/core';
import { activityAt } from '@kestrel/agent-contract/sidebar';
import { attentionBySession, FOREMAN_KIND } from '@kestrel/agent-contract/sessions';
import { feedOf, inFeedOrder, occurrenceOf, type Feed, type FeedPost, type HiddenPosts, type ResultPost } from '@kestrel/navigation';
import { useAttentionPrefs } from '../attentionPrefs.ts';
import { useApp, appStore } from '../store.ts';
import { useMinuteNow } from '../useNow.ts';
import { useHiddenPosts } from './hiddenPosts.ts';
import { isAnswer, RECEIPT_AGE_MS, RECEIPT_TRUST_MS, useFeedOrder, useReadPressed, useReceipts, type Receipt } from './feedMemory.ts';
import { useLeaving, type Leaving } from './leaving.ts';

type State = ReturnType<typeof appStore.get>;
type Inputs = [WorkspaceState | null, State['seen'], State['pullRequests'], ReturnType<typeof useAttentionPrefs>, HiddenPosts];

const NOTHING: Feed = { waiting: [], results: [], hidden: [], running: 0 };
let last: { inputs: Inputs; feed: Feed } | null = null;

function feedFrom(...inputs: Inputs): Feed {
  const [workspace, seen, pullRequests, prefs, hidden] = inputs;
  if (!workspace) return NOTHING;
  if (last && last.inputs.every((v, i) => v === inputs[i])) return last.feed;
  const sessions = workspace.sessions.filter((s) => s.purpose !== 'onboarding' && inView(s, { kind: 'overview' }));
  // A foreman's session is on no list, only on its factory's pages, but what it asks is for the user to answer.
  const unlisted = workspace.sessions.filter((s) => s.filing.status === 'hidden' && s.openCards?.suggestions?.some((c) => c.kind === FOREMAN_KIND));
  const attention = attentionBySession(sessions, (id) => pullRequests.get(id), prefs);
  const feed = feedOf({ sessions, unlisted, seen, attention, links: workspace.links, workstreams: [...workspace.workstreams, ...workspace.archivedWorkstreams], hidden });
  last = { inputs, feed };
  return feed;
}

export interface FeedView {
  waiting: FeedPost[];
  results: ResultPost[];
  /** The posts the user hid, for the end of the feed: they still wait, or are still new. */
  hidden: FeedPost[];
  /** Posts pressed just now whose work is on its way, of the feed and of the hidden ones: out of sight, and in no count. */
  sending: { feed: FeedPost[]; hidden: FeedPost[] };
  running: number;
  /** The posts answered here, newest first. */
  handled: readonly Receipt[];
  /** Every occurrence the rows have, whatever was pressed. */
  listed: ReadonlySet<string>;
}

type Pressed = Pick<FeedView, 'waiting' | 'results' | 'hidden' | 'sending' | 'handled'>;

/** The feed with what was pressed here laid over it. A press is believed while its work is on its way, and for a while after: then the row decides. */
export function pressedOver(feed: Pick<Feed, 'waiting' | 'results' | 'hidden'>, left: ReadonlyMap<string, Leaving>, receipts: readonly Receipt[], now: number): Pressed {
  const answered = new Map(receipts.map((r) => [occurrenceOf(r.post), r.handledAt]));
  const isSending = (post: FeedPost) => left.get(occurrenceOf(post))?.sending === true;
  const isOpen = (post: FeedPost) => {
    const id = occurrenceOf(post);
    const at = left.get(id)?.at ?? answered.get(id);
    return !isSending(post) && (at === undefined || now - at > RECEIPT_TRUST_MS);
  };
  const waiting = feed.waiting.filter(isOpen);
  // Ending a next step or a failure takes two requests: between them its session is not a result. By what was pressed,
  // since the first of them can take the post out of the rows before the second is answered.
  const busy = new Set([...left.values()].flatMap((entry) => (entry.sending && entry.sessionId ? [entry.sessionId] : [])));
  const results = feed.results.filter((p) => isOpen(p) && !p.sessionIds.some((id) => busy.has(id)));
  const hidden = feed.hidden.filter(isOpen);
  const open = new Set([...waiting, ...results, ...hidden].map(occurrenceOf));
  return {
    waiting, results, hidden,
    sending: { feed: [...feed.waiting, ...feed.results].filter(isSending), hidden: feed.hidden.filter(isSending) },
    handled: receipts.filter((r) => isAnswer(r) && now - r.handledAt < RECEIPT_AGE_MS && !open.has(occurrenceOf(r.post))).sort((a, b) => b.handledAt - a.handledAt),
  };
}

export function useFeed(): FeedView {
  const workspace = useApp((s) => s.workspace);
  const seen = useApp((s) => s.seen);
  const pullRequests = useApp((s) => s.pullRequests);
  const prefs = useAttentionPrefs();
  const receipts = useReceipts();
  const left = useLeaving();
  const hidden = useHiddenPosts();
  const now = useMinuteNow();
  const feed = feedFrom(workspace, seen, pullRequests, prefs, hidden);
  const order = useFeedOrder();
  return useMemo(() => {
    const pressed = pressedOver(feed, left, receipts, now);
    return {
      ...pressed, running: feed.running,
      waiting: inFeedOrder(pressed.waiting, order), results: inFeedOrder(pressed.results, order), hidden: inFeedOrder(pressed.hidden, order),
      sending: { feed: inFeedOrder(pressed.sending.feed, order), hidden: inFeedOrder(pressed.sending.hidden, order) },
      listed: new Set([...feed.waiting, ...feed.results, ...feed.hidden].map(occurrenceOf)),
    };
  }, [feed, left, receipts, now, order]);
}

/** What the feed holds, as the sidebar's row and the rail count it: the posts that wait on the user, and the results not read. */
export function useFeedCounts(): { waiting: number; results: number } {
  const { waiting, results } = useFeed();
  return { waiting: waiting.length, results: results.length };
}

/** Whether something in the session was not looked at yet: the rule of the sidebar's unread dot, for one that waits too. */
const isNew = (session: SessionView | undefined, seen: State['seen']): boolean => !!session && seen !== null && rowDot('done', activityAt(session), seen[session.id]) === 'unread';

/** Whether a post is new: any session it is of has not been read. */
export function usePostUnread(post: FeedPost): boolean {
  const pressed = useReadPressed(post.key);
  const unread = useApp((s) => (post.type === 'result' ? post.sessionIds : [post.sessionId]).some((id) => isNew(s.sessionsById.get(id), s.seen)));
  return pressed ?? unread;
}
