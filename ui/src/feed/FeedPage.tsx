// Kestrel Feed: what waits on the user, then what finished, one post each, answered where it stands. The list is the
// Overview's own reading of the sessions (useFeed.ts); this page adds the place kept in it, the posts handled here as
// receipts, and the state when nothing is left.
import { CircleCheck } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { WorkspaceState } from '@kestrel/agent-contract/core';
import { item } from '@kestrel/agent-contract/core';
import { counted, feedCounts, occurrenceOf, type FeedPost as Post } from '@kestrel/navigation';
import { ListingMore } from '../components/ListingMore.tsx';
import { PageSection } from '../components/PageSection.tsx';
import { runMenuAction } from '../commands.ts';
import { EmptyState } from '../pages/EmptyState.tsx';
import { PageHeader } from '../pages/PageHeader.tsx';
import { openCreateProject } from '../projectNav.ts';
import { FeedPost } from './FeedPost.tsx';
import { feedActions } from './feedActions.ts';
import { feedPlace, retireReceipts, type Receipt } from './feedMemory.ts';
import { useFeed, type FeedView } from './useFeed.ts';
import { usePostLeaving } from './usePostLeaving.ts';
import './feed.css';

const PAGE_SIZE = 10;

interface Shown { post: Post; receipt?: Receipt }

/** The live posts with the receipts of this round between them, each where its post stood. */
export function withReceipts(posts: readonly Post[], receipts: Iterable<Receipt>, type: Post['type']): Shown[] {
  const live = new Set(posts.map((p) => p.key));
  const kept = [...receipts].filter((r) => r.post.type === type && !r.past && !live.has(r.post.key));
  return [...posts.map((post): Shown => ({ post })), ...kept.map((receipt) => ({ post: receipt.post, receipt }))].sort((a, b) => a.post.at - b.post.at || (a.post.key < b.post.key ? -1 : 1));
}

/** "2 hidden posts are still waiting." What is hidden is not handled, so the end of the feed names it. */
export function hiddenLine(hidden: readonly Pick<Post, 'type'>[]): string {
  const results = hidden.filter((p) => p.type === 'result').length;
  const waiting = hidden.length - results;
  return [
    waiting > 0 && `${counted(waiting, 'hidden post')} ${waiting === 1 ? 'is' : 'are'} still waiting.`,
    results > 0 && `${counted(results, 'hidden result')} ${results === 1 ? 'is' : 'are'} not read.`,
  ].filter(Boolean).join(' ');
}

/** "5 decisions handled and 5 results read. 3 sessions are still running." Only what is true. */
export function caughtUpLine(receipts: readonly Receipt[], running: number, hidden: readonly Pick<Post, 'type'>[] = []): string {
  const results = receipts.filter((r) => r.post.type === 'result').length;
  const decisions = receipts.length - results;
  const done = [decisions > 0 && `${counted(decisions, 'decision')} handled`, results > 0 && `${counted(results, 'result')} read`].filter(Boolean).join(' and ');
  const still = running > 0 ? `${counted(running, 'session')} ${running === 1 ? 'is' : 'are'} still running.` : '';
  return [done && `${done}.`, hiddenLine(hidden), still].filter(Boolean).join(' ') || 'Nothing is waiting for you.';
}

/** Keeps the reader's place while the page is away, by the post at the top of the window rather than by pixels alone. */
function usePlace(root: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const scroller = root.current?.closest<HTMLElement>('.tab-body');
    if (!scroller) return;
    const { anchor, opened } = feedPlace;
    const posts = () => [...(root.current?.querySelectorAll<HTMLElement>('[data-post]') ?? [])];
    const restore = () => {
      if (!anchor) return;
      const at = posts().find((p) => p.dataset.post === anchor.key);
      scroller.scrollTop = at ? scroller.scrollTop + at.getBoundingClientRect().top - scroller.getBoundingClientRect().top - anchor.offset : anchor.top;
    };
    restore();
    if (opened) posts().find((p) => p.dataset.post === opened)?.querySelector<HTMLElement>('.feed-session')?.focus({ preventScroll: true });
    feedPlace.opened = null;
    // Posts above may still grow as they are read: hold the place until the reader moves.
    const growing = typeof ResizeObserver === 'undefined' || !anchor ? null : new ResizeObserver(restore);
    if (growing) for (const p of posts()) growing.observe(p);
    const settle = () => growing?.disconnect();
    const save = () => {
      const top = scroller.getBoundingClientRect().top;
      const first = posts().find((p) => p.getBoundingClientRect().bottom > top);
      feedPlace.anchor = first?.dataset.post ? { key: first.dataset.post, offset: first.getBoundingClientRect().top - top, top: scroller.scrollTop } : null;
    };
    const moves = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    for (const move of moves) scroller.addEventListener(move, settle, { passive: true });
    scroller.addEventListener('scroll', save, { passive: true });
    return () => {
      growing?.disconnect();
      for (const move of moves) scroller.removeEventListener(move, settle);
      scroller.removeEventListener('scroll', save);
    };
  }, [root]);
}

/** The first `count` posts still to handle, with the receipts among them: what was handled never pushes a live post off the page. */
export function firstLive(shown: readonly Shown[], count: number): readonly Shown[] {
  let left = count;
  const end = shown.findIndex((s) => !s.receipt && left-- === 0);
  return end < 0 ? shown : shown.slice(0, end);
}

/** Part of the feed, a page at a time. */
function Posts({ shown, part, of }: { shown: readonly Shown[]; part: 'waiting' | 'results'; of: string }) {
  const [pages, setPages] = useState(feedPlace.pages[part]);
  const drawn = firstLive(shown, pages * PAGE_SIZE);
  const live = shown.filter((s) => !s.receipt).length;
  const liveDrawn = drawn.filter((s) => !s.receipt).length;
  const more = () => {
    feedPlace.pages[part] = pages + 1;
    setPages(pages + 1);
  };
  return <>
    {drawn.map(({ post, receipt }) => <FeedPost key={post.key} post={post} receipt={receipt} />)}
    <ListingMore shown={liveDrawn} total={live} next={Math.min(PAGE_SIZE, live - liveDrawn)} of={of} onMore={more} />
  </>;
}

/** What is hidden, at the end of the feed: the control, and the posts themselves in place, each to show in the feed again. */
function useHiddenShown(posts: readonly Post[]) {
  const [open, setOpen] = useState(feedPlace.showingHidden);
  const toggle = () => {
    feedPlace.showingHidden = !open;
    setOpen(!open);
  };
  if (posts.length === 0) return { control: null, shown: null };
  return {
    control: <button type="button" className="secondary-button" aria-expanded={open} onClick={toggle}>{open ? 'Close hidden posts' : 'Show hidden posts'}</button>,
    shown: open && posts.map((post) => <FeedPost key={post.key} post={post} hidden />),
  };
}

function CaughtUp({ receipts, running, hidden }: { receipts: readonly Receipt[]; running: number; hidden: readonly Post[] }) {
  const [reviewing, setReviewing] = useState(false);
  const { control, shown } = useHiddenShown(hidden);
  return <>
    <div className="feed-caught-up" role="status" tabIndex={-1}>
      <CircleCheck aria-hidden />
      <h2>You’re caught up</h2>
      <p>{caughtUpLine(receipts, running, hidden)}</p>
      {(receipts.length > 0 || control) && <div className="feed-end-actions">
        {receipts.length > 0 && <button type="button" className="secondary-button" aria-expanded={reviewing} onClick={() => setReviewing(!reviewing)}>{reviewing ? 'Hide handled posts' : 'Review handled posts'}</button>}
        {control}
      </div>}
    </div>
    {reviewing && [...receipts].reverse().map((r) => <FeedPost key={occurrenceOf(r.post)} post={r.post} receipt={r} />)}
    {shown}
  </>;
}

/** The end is an end: nothing more loads. One press goes back up to what is still unhandled. */
function FeedEnd({ hidden }: { hidden: readonly Post[] }) {
  const { control, shown } = useHiddenShown(hidden);
  const goTo = () => {
    // The first with its new mark; once all that wait were read, the first still to handle.
    const live = [...document.querySelectorAll<HTMLElement>('.feed-page .feed-card:not(.feed-handled)')];
    const first = live.find((card) => card.querySelector('.feed-meta > .status-dot')) ?? live[0];
    first?.scrollIntoView({ block: 'start' });
    first?.focus({ preventScroll: true });
  };
  return <>
    <div className="feed-end" tabIndex={-1}>
      <p>End of the feed{hidden.length > 0 && ` · ${counted(hidden.length, 'hidden post')}`}</p>
      <div className="feed-end-actions"><button type="button" className="secondary-button" onClick={goTo}>Go to first unread post</button>{control}</div>
    </div>
    {shown}
  </>;
}

function FeedList({ feed }: { feed: FeedView }) {
  const { waiting, results, hidden, receipts } = feed;
  const own = useMemo(() => withReceipts(waiting, receipts.values(), 'waiting'), [waiting, receipts]);
  const finished = useMemo(() => withReceipts(results, receipts.values(), 'result'), [results, receipts]);
  return <>
    <Posts shown={own} part="waiting" of="posts waiting for you" />
    {finished.length > 0 && <PageSection title="Results" className="feed-results" headingAction={results.length > 0 && (
      <button type="button" className="link-button feed-link" onClick={() => void feedActions.readAll(results)}>Mark all as read</button>)}>
      <Posts shown={finished} part="results" of="results" />
    </PageSection>}
    <FeedEnd hidden={hidden} />
  </>;
}

export function FeedPage({ workspace }: { workspace: WorkspaceState }) {
  const feed = useFeed();
  const root = useRef<HTMLDivElement>(null);
  usePlace(root);
  const onFocus = usePostLeaving(root);
  const { waiting, results, hidden, running, receipts } = feed;
  const left = waiting.length + results.length;
  const caughtUp = left === 0;
  useEffect(() => {
    if (caughtUp) retireReceipts();
  }, [caughtUp, receipts]);
  const none = !workspace.sessions.some((s) => s.purpose !== 'onboarding');
  const counts = feedCounts({ waiting: waiting.length, results: results.length, running });
  return (
    <div className="page column feed-page" ref={root} onFocus={onFocus}>
      <PageHeader title="Feed" actions={!caughtUp && <span className="feed-counts" role="status">{counts.join(' · ')}</span>} />
      {none ? <EmptyState kind="list" onNewSession={(newTab) => void runMenuAction(item.newSession().action!, newTab)} onAddProject={() => openCreateProject()} onClearFilters={() => undefined} />
        : caughtUp ? <CaughtUp receipts={[...receipts.values()]} running={running} hidden={hidden} /> : <FeedList feed={feed} />}
    </div>
  );
}
