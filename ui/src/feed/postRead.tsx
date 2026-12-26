// Whether a post was read, and reading it: the mark in its header, which is the command while the post is unread, and a
// click on the card's own surface, which does the same.
import type { MouseEvent } from 'react';
import { Mail, MailOpen } from 'lucide-react';

const OWN_CLICK = 'button, a, input, textarea, select, label, summary, img, video, audio, iframe, canvas, [contenteditable], [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="switch"], [role="menuitem"], dialog, [role="dialog"]';

/** Whether a click on a card is for the card itself: a plain one, on nothing that has a click of its own, selecting nothing. */
export function isCardClick(event: MouseEvent): boolean {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
  // The second click of a double-click selects a word, or lands on the post that took the place of the first.
  if (event.detail > 1) return false;
  const { target, currentTarget } = event;
  // What a post opens over the page (a review, the picture viewer) is outside the card, though its clicks arrive here.
  if (!(target instanceof Element) || !currentTarget.contains(target) || target.closest(OWN_CLICK)) return false;
  const selection = window.getSelection?.();
  return !selection || selection.isCollapsed;
}

export function ReadMark({ unread, onRead }: { unread: boolean; onRead: () => void }) {
  if (!unread) return <span className="feed-read-mark"><MailOpen aria-hidden />Read</span>;
  return (
    <span className="feed-read-mark feed-unread-mark">
      <span><Mail aria-hidden />Unread</span>
      <button type="button" className="link-button feed-link feed-read" data-feed-command="read" onClick={onRead}><MailOpen aria-hidden />Mark as read</button>
    </span>
  );
}
