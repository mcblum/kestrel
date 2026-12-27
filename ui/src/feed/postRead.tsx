// Whether a post was read, said in its header, and the one command that reads it, at the end of its footer. Nothing else
// on the card does: a click on its surface is not a command (Matt, 2026-12-26).
import { Mail, MailOpen } from 'lucide-react';

export function ReadMark({ unread }: { unread: boolean }) {
  const Icon = unread ? Mail : MailOpen;
  return <span className="feed-read-mark"><Icon aria-hidden />{unread ? 'Unread' : 'Read'}</span>;
}

/** Shown over the card, with the keyboard on it, and always on a touch screen (feed.css). */
export function MarkReadButton({ onRead }: { onRead: () => void }) {
  return <button type="button" className="link-button feed-link feed-read" data-feed-command="read" onClick={onRead}><MailOpen aria-hidden />Mark as read</button>;
}
