// The reviews a post opens over the feed: the design review (components/DesignReview.tsx) and the findings a review of
// the session's work ended with (components/ReviewLightbox.tsx), each the one the conversation has, full screen, with
// its own state, drafts and commands. The feed adds only what becomes of the post: it leaves once the review is answered,
// with a receipt under the handled posts, and the review again, with the reason, when an answer was refused.
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { Suggestion } from '@kestrel/agent-contract/core';
import { variantShown } from '@kestrel/agent-contract/reviews';
import type { FeedPost, PostContent } from '@kestrel/navigation';
import { useCompletionPrefs } from '../completionPrefs.ts';
import { DesignReview, pickDesignScreen, type DesignOverlay } from '../components/DesignReview.tsx';
import { ReviewLightbox } from '../components/ReviewLightbox.tsx';
import { designCardView, type DesignCardView } from '../designCard.ts';
import { answered, ended, settled, type Told } from './feedActions.ts';
import { feedPlace, usePostError } from './feedMemory.ts';
import { PostPictures } from './PostParts.tsx';

/** The most screens a post shows; the review has them all. */
const PICTURES_MAX = 3;

/** The design a post is about, kept while the card that takes over from it is still being read. */
export function useDesignCard(content: PostContent): Suggestion | undefined {
  const { suggestion } = content;
  const now = content.kind === 'design' && suggestion?.state === 'open' ? suggestion : undefined;
  const last = useRef(now);
  if (now) last.current = now;
  return content.kind === 'design' ? now ?? last.current : undefined;
}

type Shown = { screen: DesignCardView['screens'][number]; variant: { label: string; picture: number } };

/** One screen in each of its appearances, or the first screens of several, in the appearance the reviews start with. */
function shownScreens(view: DesignCardView, first: 'light' | 'dark'): Shown[] {
  if (view.screens.length === 1) return view.screens[0]!.variants.map((variant) => ({ screen: view.screens[0]!, variant }));
  return view.screens.slice(0, PICTURES_MAX).flatMap((screen) => {
    const variant = variantShown(screen.variants, null, first);
    return variant ? [{ screen, variant }] : [];
  });
}

/** The design's pictures in the post. Pressing one opens the review at that screen. */
export function DesignPictures({ suggestion, onOpen }: { suggestion: Suggestion; onOpen?: () => void }) {
  const prefs = useCompletionPrefs();
  const first = prefs.state === 'ready' ? prefs.value.designFirst : 'light';
  const view = useMemo(() => designCardView(suggestion), [suggestion]);
  const shown = useMemo(() => (view ? shownScreens(view, first) : []), [view, first]);
  const pictures = useMemo(() => shown.flatMap(({ variant }) => view?.pictures[variant.picture] ?? []), [shown, view]);
  if (!view) return null;
  const open = onOpen && ((i: number) => {
    const at = shown[i];
    if (at) pickDesignScreen(suggestion, view, at.screen, at.variant.label);
    onOpen();
  });
  const more = view.screens.length - PICTURES_MAX;
  return <>
    <PostPictures pictures={pictures} {...(open ? { onOpen: open } : {})} />
    {more > 0 && <p className="feed-quiet">{PICTURES_MAX} of {view.screens.length} screens</p>}
  </>;
}

interface ReviewProps { post: FeedPost; told: Told; content: PostContent; design: Suggestion | undefined; close: () => void }

/** The review itself, over the feed. */
export function PostReview({ post, told, content, design, close }: ReviewProps) {
  const refusal = usePostError(post.key);
  if (design) {
    const overlay: DesignOverlay = {
      close, refusal,
      settle: (text, work, cancelled) => void (cancelled ? ended(post, text, work) : answered(post, told, text, work)),
      leave: () => { feedPlace.opened = post.key; close(); },
    };
    return <DesignReview sessionId={design.sessionId} suggestion={design} overlay={overlay} />;
  }
  if (content.round && content.at) {
    return <ReviewLightbox round={content.round} sessionId={post.sessionId} cardId={content.at} close={close} onSettled={(text, cancelled) => settled(post, told, text, cancelled)} />;
  }
  return null;
}

/** Whether a post's review is open. One whose answer was refused opens again by itself when its post is back. */
export function useReviewOpen(key: string): readonly [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(() => feedPlace.reviewing.has(key));
  return [open, (on) => {
    if (on) feedPlace.reviewing.add(key);
    else feedPlace.reviewing.delete(key);
    setOpen(on);
  }];
}

/**
 * Gives the focus to a post that is there again: when its review closes without an answer, unless the user has taken the
 * focus elsewhere, and when an Undo brings the post back, wherever the focus went meanwhile.
 */
export function usePostFocus(root: RefObject<HTMLElement | null>, key: string, reviewing: boolean, away: boolean): void {
  const was = useRef(reviewing);
  useEffect(() => {
    const closed = was.current && !reviewing;
    was.current = reviewing;
    if (reviewing || away) return;
    const card = root.current?.querySelector<HTMLElement>('.feed-card');
    if (feedPlace.restored === key) {
      feedPlace.restored = null;
      return card?.focus();
    }
    const { activeElement } = document;
    if (closed && (!activeElement || activeElement === document.body)) card?.focus({ preventScroll: true });
  }, [root, key, reviewing, away]);
}
