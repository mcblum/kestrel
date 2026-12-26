// Where the focus goes when the post that had it leaves the page (hidden, ended, read, or answered, here or somewhere
// else): the next post, the one before when it was the last, and what the page ends with when none is left. Hide and
// Mark as read, which can be taken back, go to the same command there, so either can be pressed again; anything else
// goes to the card, never to a decision. A command of the page's end that goes with what it did leaves it on the end.
import { useEffect, useRef, type RefObject } from 'react';

const POST = '[data-post]';
const END = '.feed-caught-up, .feed-end';
const SHOWN = `${POST}:not([hidden])`;
const isShown = (el: Element): boolean => el.isConnected && !el.hasAttribute('hidden');

export function usePostLeaving(root: RefObject<HTMLElement | null>): (event: { target: EventTarget }) => void {
  const focused = useRef<{ post: Element; command?: string } | null>(null);
  const order = useRef<Element[]>([]);
  // After every drawing of the page: a post leaves in one of them.
  useEffect(() => {
    const before = order.current;
    const at = focused.current;
    order.current = [...(root.current?.querySelectorAll(SHOWN) ?? [])];
    if (!at || isShown(at.post)) return;
    focused.current = null;
    const { activeElement } = document;
    // A post out of sight keeps the focus until the browser next draws.
    if (activeElement && activeElement !== document.body && !at.post.contains(activeElement)) return;
    const index = before.indexOf(at.post);
    const next = at.post.matches(POST) ? [...before.slice(index + 1), ...before.slice(0, Math.max(index, 0)).reverse()].find(isShown) : undefined;
    const to = (at.command && next?.querySelector<HTMLElement>(`[data-feed-command="${at.command}"]`)) || next?.querySelector<HTMLElement>('.feed-card')
      || root.current?.querySelector<HTMLElement>(END);
    to?.focus();
  });
  return ({ target }) => {
    const post = target instanceof Element ? target.closest(POST) ?? target.closest(`:is(${END}) button`) : null;
    focused.current = post && { post, command: (target as Element).closest<HTMLElement>('[data-feed-command]')?.dataset.feedCommand };
  };
}
