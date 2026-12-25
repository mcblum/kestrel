// Where the focus goes when the post that had it leaves the page (hidden, dismissed, read, or answered somewhere else):
// the next post, the one before when it was the last, and what the page ends with when none is left.
import { useEffect, useRef, type RefObject } from 'react';

const POST = '[data-post]';

export function usePostLeaving(root: RefObject<HTMLElement | null>): (event: { target: EventTarget }) => void {
  const focused = useRef<Element | null>(null);
  const order = useRef<Element[]>([]);
  // After every drawing of the page: a post leaves in one of them.
  useEffect(() => {
    const before = order.current;
    const post = focused.current;
    order.current = [...(root.current?.querySelectorAll(POST) ?? [])];
    if (!post || post.isConnected) return;
    focused.current = null;
    const { activeElement } = document;
    if (activeElement && activeElement !== document.body) return;
    const at = before.indexOf(post);
    const next = [...before.slice(at + 1), ...before.slice(0, Math.max(at, 0)).reverse()].find((el) => el.isConnected);
    const to = next?.querySelector<HTMLElement>('.feed-card') ?? root.current?.querySelector<HTMLElement>('.feed-caught-up, .feed-end');
    to?.focus();
  });
  return ({ target }) => {
    focused.current = target instanceof Element ? target.closest(POST) : null;
  };
}
