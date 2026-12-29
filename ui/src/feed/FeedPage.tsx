// Kestrel Feed: what waits on the user, then what finished, in one list, one post each, answered where it stands. The
// list is the Overview's own reading of the sessions (useFeed.ts); this page adds the place kept in it, and an end that
// has the posts answered here, the hidden ones and the state when nothing is left.
import { ArrowDown, ArrowUp, CircleCheck } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { WorkspaceState } from '@kestrel/agent-contract/core';
import { item } from '@kestrel/agent-contract/core';
import { counted, FEED_ORDER_LABEL, feedCounts, occurrenceOf, type FeedPost as Post } from '@kestrel/navigation';
import { ListingMore } from '../components/ListingMore.tsx';
import { runMenuAction } from '../commands.ts';
import { EmptyState } from '../pages/EmptyState.tsx';
import { PageHeader } from '../pages/PageHeader.tsx';
import { openCreateProject } from '../projectNav.ts';
import { FeedPost } from './FeedPost.tsx';
import { HandledPost } from './HandledPost.tsx';
import { feedActions } from './feedActions.ts';
import { feedPlace, saveFeedOrder, useFeedOrder } from './feedMemory.ts';
import { leaving } from './leaving.ts';
import { useFeed, type FeedView } from './useFeed.ts';
import { usePostLeaving } from './usePostLeaving.ts';
import './feed.css';

const PAGE_SIZE = 10;
const SCROLLED_PX = 40;

/** "2 hidden posts are still waiting." What is hidden is not handled, so the end of the feed names it. */
export function hiddenLine(hidden: readonly Pick<Post, 'type'>[]): string {
  const results = hidden.filter((p) => p.type === 'result').length;
  const waiting = hidden.length - results;
  return [
    waiting > 0 && `${counted(waiting, 'hidden post')} ${waiting === 1 ? 'is' : 'are'} still waiting.`,
    results > 0 && `${counted(results, 'hidden result')} ${results === 1 ? 'is' : 'are'} not read.`,
  ].filter(Boolean).join(' ');
}

/** "5 posts handled. 3 sessions are still running." Only what is true. */
export function caughtUpLine(handled: number, running: number, hidden: readonly Pick<Post, 'type'>[] = []): string {
  const done = handled > 0 ? `${counted(handled, 'post')} handled.` : '';
  const still = running > 0 ? `${counted(running, 'session')} ${running === 1 ? 'is' : 'are'} still running.` : '';
  return [done, hiddenLine(hidden), still].filter(Boolean).join(' ') || 'Nothing is waiting for you.';
}

/** Keeps the reader's place while the page is away, by the post at the top of the window rather than by pixels alone. */
function usePlace(root: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const scroller = root.current?.closest<HTMLElement>('.tab-body');
    if (!scroller) return;
    const { anchor, opened } = feedPlace;
    const posts = () => [...(root.current?.querySelectorAll<HTMLElement>('[data-post]:not([hidden])') ?? [])];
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

/** Whether the page is scrolled down from its start. */
function useScrolled(root: RefObject<HTMLElement | null>): boolean {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const scroller = root.current?.closest<HTMLElement>('.tab-body');
    if (!scroller) return;
    const look = () => setScrolled(scroller.scrollTop > SCROLLED_PX);
    look();
    scroller.addEventListener('scroll', look, { passive: true });
    return () => scroller.removeEventListener('scroll', look);
  }, [root]);
  return scrolled;
}

/** Back at the start, with the focus on the page's heading. */
function backToTop(root: HTMLElement | null): void {
  const scroller = root?.closest<HTMLElement>('.tab-body');
  if (scroller) scroller.scrollTop = 0;
  const heading = root?.querySelector<HTMLElement>('.page-head h1');
  if (!heading) return;
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}

/**
 * The end is an end: nothing more loads. It says what is not in the list, shows either in place, and has the commands
 * for the whole feed. With nothing left it is the page.
 */
function FeedEnd({ feed, root }: { feed: FeedView; root: RefObject<HTMLElement | null> }) {
  const { waiting, results, hidden, handled, running, sending } = feed;
  const [showing, setShowing] = useState(feedPlace.showing);
  const scrolled = useScrolled(root);
  const caughtUp = waiting.length + results.length === 0;
  const toggle = (which: 'handled' | 'hidden') => {
    const next = showing === which ? null : which;
    feedPlace.showing = next;
    setShowing(next);
  };
  const said = ['End of the feed', handled.length > 0 && counted(handled.length, 'handled post'), hidden.length > 0 && counted(hidden.length, 'hidden post')].filter(Boolean).join(' · ');
  const actions = [
    scrolled && !caughtUp && <button key="top" type="button" className="secondary-button" onClick={() => backToTop(root.current)}><ArrowUp aria-hidden />Back to top</button>,
    results.length > 1 && <button key="read" type="button" className="secondary-button" onClick={() => void feedActions.readAll(results)}>Mark {results.length} results as read</button>,
    handled.length > 0 && <button key="handled" type="button" className="secondary-button" aria-expanded={showing === 'handled'} onClick={() => toggle('handled')}>{showing === 'handled' ? 'Close handled posts' : 'Review handled posts'}</button>,
    hidden.length > 0 && <button key="hidden" type="button" className="secondary-button" aria-expanded={showing === 'hidden'} onClick={() => toggle('hidden')}>{showing === 'hidden' ? 'Close hidden posts' : 'Show hidden posts'}</button>,
  ].filter(Boolean);
  return <>
    <div className={caughtUp ? 'feed-caught-up' : 'feed-end'} role={caughtUp ? 'status' : undefined} tabIndex={-1}>
      {caughtUp && <><CircleCheck aria-hidden /><h2>You’re caught up</h2></>}
      <p>{caughtUp ? caughtUpLine(handled.length, running, hidden) : said}</p>
      {actions.length > 0 && <div className="feed-end-actions">{actions}</div>}
    </div>
    {showing === 'handled' && handled.map((receipt) => <HandledPost key={occurrenceOf(receipt.post)} receipt={receipt} />)}
    {showing === 'hidden' && [...hidden.map((post) => <FeedPost key={post.key} post={post} hidden />), ...sending.hidden.map((post) => <FeedPost key={post.key} post={post} hidden away />)]}
  </>;
}

/** Turns the order round. It starts again at the top: the post the reader was at is somewhere else now. */
function OrderButton({ root }: { root: RefObject<HTMLElement | null> }) {
  const order = useFeedOrder();
  const other = order === 'newest' ? 'oldest' : 'newest';
  const turn = () => {
    const scroller = root.current?.closest<HTMLElement>('.tab-body');
    if (scroller) scroller.scrollTop = 0;
    feedPlace.anchor = null;
    saveFeedOrder(other);
  };
  return (
    <button type="button" className="secondary-button small" title={`Show ${FEED_ORDER_LABEL[other].toLowerCase()}`} aria-label={`Order of the feed: ${FEED_ORDER_LABEL[order].toLowerCase()}`} onClick={turn}>
      {order === 'newest' ? <ArrowDown aria-hidden /> : <ArrowUp aria-hidden />}{FEED_ORDER_LABEL[order]}
    </button>
  );
}

/** One list: every post that waits, then the results, a page at a time. */
function FeedList({ feed }: { feed: FeedView }) {
  const { waiting, results, sending } = feed;
  const [pages, setPages] = useState(feedPlace.pages);
  const drawn = results.slice(0, pages * PAGE_SIZE);
  // A post on its way out stays drawn, out of sight, for what is typed in it. One never drawn has nothing to keep.
  const onPage = useRef<ReadonlySet<string>>(new Set());
  const away = sending.feed.filter((post) => onPage.current.has(post.key));
  useEffect(() => {
    onPage.current = new Set([...waiting, ...drawn, ...away].map((post) => post.key));
  });
  const more = () => {
    feedPlace.pages = pages + 1;
    setPages(pages + 1);
  };
  return <>
    {[...[...waiting, ...drawn].map((post) => <FeedPost key={post.key} post={post} />), ...away.map((post) => <FeedPost key={post.key} post={post} away />)]}
    <ListingMore shown={drawn.length} total={results.length} next={Math.min(PAGE_SIZE, results.length - drawn.length)} of="results" onMore={more} />
  </>;
}

export function FeedPage({ workspace }: { workspace: WorkspaceState }) {
  const feed = useFeed();
  const root = useRef<HTMLDivElement>(null);
  usePlace(root);
  const onFocus = usePostLeaving(root);
  const { waiting, results, running, listed } = feed;
  useEffect(() => leaving.settle(listed), [listed]);
  const none = !workspace.sessions.some((s) => s.purpose !== 'onboarding');
  const counts = feedCounts({ waiting: waiting.length, results: results.length, running });
  return (
    <div className="page column feed-page" ref={root} onFocus={onFocus}>
      <PageHeader title="Feed" actions={waiting.length + results.length > 0 && <><span className="feed-counts" role="status">{counts.join(' · ')}</span><OrderButton root={root} /></>} />
      {none ? <EmptyState kind="list" onNewSession={(newTab) => void runMenuAction(item.newSession().action!, newTab)} onAddProject={() => openCreateProject()} onClearFilters={() => undefined} />
        : <><FeedList feed={feed} /><FeedEnd feed={feed} root={root} /></>}
    </div>
  );
}
