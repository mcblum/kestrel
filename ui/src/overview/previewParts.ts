// What every preview row on the Overview dashboard shares: how it opens its session, the session's own menu on a
// right-click (as its row has everywhere else), and the agent's last words read quietly.
import { useEffect, useMemo, useRef, type MouseEvent } from 'react';
import type { SessionView } from '@kestrel/agent-contract/core';
import { markdownToText } from '@kestrel/conversation';
import { resultExcerpt, type OverviewSection } from '@kestrel/navigation';
import { openRowMenu } from '../components/sidebarMenuTarget.ts';
import { opener, openSession } from '../route.ts';
import { destinationOf } from '../splitNavigation.ts';
import { actions, useApp } from '../store.ts';

export const SECTION_TITLE: Readonly<Record<OverviewSection, string>> = {
  'needs-you': 'Needs you', unread: 'Unread', working: 'Working', review: 'Ready to review', interrupted: 'Interrupted', done: 'Recently done',
};

/** The handlers of a preview that opens a session. */
export const sessionLink = (id: string) => ({
  ...opener((newTab) => openSession(id, newTab)),
  onContextMenu: (event: MouseEvent) => {
    event.preventDefault();
    openRowMenu('session', id, { x: event.clientX, y: event.clientY, open: destinationOf(event) });
  },
});

/** Nothing the user could type in or press has the focus: it is on the page, or on a pane that only holds others. */
export function focusIsFree(): boolean {
  const focused = document.activeElement as HTMLElement | null;
  return !focused || focused === document.body || focused.tabIndex < 0;
}

/** What a finished session said last, from its conversation as the feed reads it; empty until it is read, or when it cannot be. */
export function useResultExcerpt(session: SessionView): string {
  const detail = useApp((s) => s.details.get(session.id));
  useEffect(() => actions.readPreview(session.id), [session, detail]);
  const read = useMemo(() => (detail ? resultExcerpt(detail.messages, session, markdownToText) : null), [detail, session]);
  // Only the newest few details read ahead are held: one let go while its card shows keeps its words until it is back.
  const last = useRef({ id: session.id, text: '' });
  useEffect(() => {
    if (read !== null) last.current = { id: session.id, text: read };
  }, [read, session.id]);
  return read ?? (last.current.id === session.id ? last.current.text : '');
}
