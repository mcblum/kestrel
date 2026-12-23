// Which copy of a session's conversation its page draws. The copy held in the store goes stale whenever the session
// changes (store.ts `detailIsCurrent`), which for a working session is all the time; it is read again behind.
import { useLayoutEffect, useRef } from 'react';
import type { SessionDetail } from '@kestrel/agent-contract/core';
import { actions, detailIsCurrent, focusRequests, lastRead, messageFocus, readSince, useApp } from '../store.ts';

/**
 * Reads the session's detail and gives the copy to draw; undefined only when there is none to draw yet.
 * A stale copy is drawn while it is read again, on a page just opened too: a "Loading…" line in its place flickers and
 * loses the scroll position. A page opened to land on a message waits for a copy sure to hold it: the current one, or
 * one asked for since it opened (a busy session can change during every read, and would never have a current one).
 */
export function useShownDetail(id: string): SessionDetail | undefined {
  const session = useApp((s) => s.sessionsById.get(id));
  const stored = useApp((s) => s.details.get(id));
  const isCurrent = useApp((s) => detailIsCurrent(s, id));
  // `session` changes identity whenever the server reports a change to it, which also makes the held copy stale.
  // Start the transcript before child panels queue their passive-effect requests.
  useLayoutEffect(() => {
    if (session) actions.loadDetail(id);
  }, [id, session, stored]);
  // By session: the page can show another one without remounting, and must never draw this one's conversation there.
  const last = useRef<{ id: string; opened: number; detail: SessionDetail | undefined }>(undefined);
  if (last.current?.id !== id) last.current = { id, opened: lastRead(), detail: undefined };
  const landing = messageFocus.has(id) || focusRequests.has(id);
  if (stored && (isCurrent || !landing || readSince(id, last.current.opened))) last.current = { ...last.current, detail: stored };
  return last.current.detail;
}
