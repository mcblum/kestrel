// One preview's page and the order of its rows. Rows never move under the user (@kestrel/navigation, `heldOrder`): while
// the pointer or the keyboard is on the section, or an answer given in it is on its way, nothing in it changes place.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FocusEvent } from 'react';
import type { SessionView } from '@kestrel/agent-contract/core';
import { heldOrder, OVERVIEW_LIMITS, previewHold, previewPage, type OverviewPreview, type PreviewPage } from '@kestrel/navigation';
import type { AnswerStep } from '../pages/ApprovalDecision.tsx';
import { keepOverviewPlace, overviewPlace } from './overviewPlace.ts';

/** A pointer that has rested this long is not someone about to click, so the section goes live under it again. */
export const POINTER_RESTS_MS = 60_000;

export interface Preview extends PreviewPage<SessionView> {
  section: OverviewPreview;
  /** How many the section lists, with any held in place. */
  total: number;
  /** The user is on the section: nothing in it moves. */
  still: boolean;
  step: (by: -1 | 1) => void;
  /** An answer to a session's request was given here: the session may leave its place, though the user is on it. */
  onAnswer: (sessionId: string, cardId: string, step: AnswerStep) => void;
  /** The request the user answered here in this session, until its next one shows. */
  answeredCard: (sessionId: string) => string | undefined;
  /** The session's next request shows: the answer before it is over. */
  settle: (sessionId: string) => void;
  /** For the section's element: what tells whether the user is on it. */
  surface: {
    ref: (element: HTMLElement | null) => void;
    onPointerEnter: () => void;
    onPointerMove: () => void;
    onPointerLeave: () => void;
    onFocus: (event: FocusEvent) => void;
    onBlur: (event: FocusEvent<HTMLElement>) => void;
  };
}

/** A click leaves the focus on what was clicked long after the user has gone, so only the keyboard's focus counts. */
function byKeyboard(target: Element): boolean {
  try {
    return target.matches(':focus-visible');
  } catch {
    return true;
  }
}

/** Whether the user is on an element: the pointer moved over it lately, or the keyboard's focus is in it. */
function useEngaged() {
  const [pointed, setPointed] = useState(false);
  const [focused, setFocused] = useState(false);
  const element = useRef<HTMLElement | null>(null);
  const resting = useRef<ReturnType<typeof setTimeout>>(undefined);

  const leave = useCallback(() => {
    clearTimeout(resting.current);
    setPointed(false);
  }, []);
  const point = useCallback(() => {
    clearTimeout(resting.current);
    resting.current = setTimeout(() => setPointed(false), POINTER_RESTS_MS);
    setPointed(true);
  }, []);
  const ref = useCallback((next: HTMLElement | null) => {
    element.current = next;
    // A section that left the page is not left by the pointer.
    if (next) return;
    leave();
    setFocused(false);
  }, [leave]);
  useEffect(() => () => clearTimeout(resting.current), []);
  // What the pointer was on may be gone, and then no leave is said: it left once it is over anything else.
  useEffect(() => {
    if (!pointed) return;
    const over = (event: PointerEvent) => {
      if (!element.current?.contains(event.target as Node)) leave();
    };
    document.addEventListener('pointerover', over);
    return () => document.removeEventListener('pointerover', over);
  }, [pointed, leave]);
  // What had the focus may be gone, which not every browser says.
  useLayoutEffect(() => {
    if (focused && !element.current?.contains(document.activeElement)) setFocused(false);
  });

  return {
    engaged: pointed || focused,
    surface: {
      ref,
      onPointerEnter: point,
      onPointerMove: point,
      onPointerLeave: leave,
      onFocus: (event: FocusEvent) => setFocused(byKeyboard(event.target)),
      onBlur: (event: FocusEvent<HTMLElement>) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      },
    },
  };
}

export function usePreview(section: OverviewPreview, now: readonly SessionView[], byId: ReadonlyMap<string, SessionView>): Preview {
  const limit = OVERVIEW_LIMITS[section];
  const [asked, setAsked] = useState(() => overviewPlace().pages[section] ?? 0);
  const [sending, setSending] = useState(0);
  const { engaged, surface } = useEngaged();
  const held = useRef<readonly string[]>([]);
  const answered = useRef(new Map<string, string>());

  const hold = previewHold({ engaged: engaged || sending > 0, page: previewPage(now, limit, asked).page });
  const ids = heldOrder(held.current, now.map((s) => s.id), hold, (id) => !byId.has(id) || answered.current.has(id));
  const sessions = ids.flatMap((id) => byId.get(id) ?? []);
  const page = previewPage(sessions, limit, asked);

  const turnTo = useCallback((next: number) => {
    setAsked(next);
    keepOverviewPlace({ pages: { ...overviewPlace().pages, [section]: next } });
  }, [section]);

  useLayoutEffect(() => {
    held.current = ids;
    for (const id of answered.current.keys()) if (!ids.includes(id)) answered.current.delete(id);
    // The page asked for is gone: the last one there is becomes the one asked for.
    if (sessions.length > 0 && page.page !== asked) turnTo(page.page);
  });

  const onAnswer = useCallback((sessionId: string, cardId: string, step: AnswerStep) => {
    if (step === 'sent') answered.current.set(sessionId, cardId);
    else if (step === 'refused' && answered.current.get(sessionId) === cardId) answered.current.delete(sessionId);
    setSending((n) => Math.max(0, n + (step === 'sent' ? 1 : -1)));
  }, []);

  return {
    ...page,
    section,
    total: sessions.length,
    still: hold === 'still',
    step: (by) => {
      const next = page.page + by;
      if (next >= 0 && next < page.pages) turnTo(next);
    },
    onAnswer,
    answeredCard: useCallback((sessionId: string) => answered.current.get(sessionId), []),
    settle: useCallback((sessionId: string) => void answered.current.delete(sessionId), []),
    surface,
  };
}
