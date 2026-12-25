// The feed as the page, the sidebar's row and the rail all see it: worked out once for each change of what it is read
// from. Every part comes from the Overview's own sources (its sessions, the seen record, the pull requests that need the
// user), so the two agree.
import { useMemo } from 'react';
import type { WorkspaceState } from '@kestrel/agent-contract/core';
import { inView } from '@kestrel/agent-contract/core';
import { rowDot, type SessionView } from '@kestrel/agent-contract/core';
import { activityAt } from '@kestrel/agent-contract/sidebar';
import { attentionBySession, FOREMAN_KIND } from '@kestrel/agent-contract/sessions';
import { feedOf, occurrenceOf, type Feed, type FeedPost, type HiddenPosts, type ResultPost } from '@kestrel/navigation';
import { useAttentionPrefs } from '../attentionPrefs.ts';
import { useApp, appStore } from '../store.ts';
import { useMinuteNow } from '../useNow.ts';
import { useHiddenPosts } from './hiddenPosts.ts';
import { RECEIPT_TRUST_MS, useKeptNextSteps, useReadPressed, useReceipts, type Receipt } from './feedMemory.ts';

type State = ReturnType<typeof appStore.get>;
type Inputs = [WorkspaceState | null, State['seen'], State['pullRequests'], ReturnType<typeof useAttentionPrefs>, ReadonlySet<string>, HiddenPosts];

const NOTHING: Feed = { waiting: [], results: [], hidden: [], running: 0 };
let last: { inputs: Inputs; feed: Feed } | null = null;

function feedFrom(...inputs: Inputs): Feed {
  const [workspace, seen, pullRequests, prefs, kept, hidden] = inputs;
  if (!workspace) return NOTHING;
  if (last && last.inputs.every((v, i) => v === inputs[i])) return last.feed;
  const sessions = workspace.sessions.filter((s) => s.purpose !== 'onboarding' && inView(s, { kind: 'overview' }));
  // A foreman's session is on no list, only on its factory's pages, but what it asks is for the user to answer.
  const unlisted = workspace.sessions.filter((s) => s.filing.status === 'hidden' && s.openCards?.suggestions?.some((c) => c.kind === FOREMAN_KIND));
  const attention = attentionBySession(sessions, (id) => pullRequests.get(id), prefs);
  const feed = feedOf({ sessions, unlisted, seen, attention, links: workspace.links, workstreams: [...workspace.workstreams, ...workspace.archivedWorkstreams], kept, hidden });
  last = { inputs, feed };
  return feed;
}

export interface FeedView {
  waiting: FeedPost[];
  results: ResultPost[];
  /** The posts the user hid, for the end of the feed: they still wait, or are still new. */
  hidden: FeedPost[];
  running: number;
  /** The posts handled here that are not simply gone, by occurrence. */
  receipts: ReadonlyMap<string, Receipt>;
}

/** A receipt is believed while its answer may still be on its way, and once the row agrees. */
export function openPosts<T extends FeedPost>(posts: readonly T[], receipts: ReadonlyMap<string, Receipt>, now: number): T[] {
  return posts.filter((post) => {
    const receipt = receipts.get(occurrenceOf(post));
    return !receipt || now - receipt.handledAt > RECEIPT_TRUST_MS;
  });
}

export function useFeed(): FeedView {
  const workspace = useApp((s) => s.workspace);
  const seen = useApp((s) => s.seen);
  const pullRequests = useApp((s) => s.pullRequests);
  const prefs = useAttentionPrefs();
  const kept = useKeptNextSteps();
  const list = useReceipts();
  const hidden = useHiddenPosts();
  const now = useMinuteNow();
  const feed = feedFrom(workspace, seen, pullRequests, prefs, kept, hidden);
  return useMemo(() => {
    const receipts = new Map(list.map((r) => [occurrenceOf(r.post), r]));
    return { waiting: openPosts(feed.waiting, receipts, now), results: openPosts(feed.results, receipts, now), hidden: openPosts(feed.hidden, receipts, now), running: feed.running, receipts };
  }, [feed, list, now]);
}

/** How many posts wait on the user: the count on the sidebar's row, and the page's own. */
export const useFeedCount = (): number => useFeed().waiting.length;

/** Whether something in the session was not looked at yet: the rule of the sidebar's unread dot, for one that waits too. */
const isNew = (session: SessionView | undefined, seen: State['seen']): boolean => !!session && seen !== null && rowDot('done', activityAt(session), seen[session.id]) === 'unread';

/** Whether a post is new: any session it is of has not been read. */
export function usePostUnread(post: FeedPost): boolean {
  const pressed = useReadPressed(post.key);
  const unread = useApp((s) => (post.type === 'result' ? post.sessionIds : [post.sessionId]).some((id) => isNew(s.sessionsById.get(id), s.seen)));
  return pressed ?? unread;
}
