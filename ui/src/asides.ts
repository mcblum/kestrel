// Sidebars (server: shared/asides.ts, asides.ts): side conversations started from a point of a
// session's conversation. A caller (a message's foot, a finding's control) asks the server for the
// sidebar with its key (the one there is, or a new one) and opens it in the pane column of the
// session page. The sidebar itself is server data like any session: its record is in the store's
// workspace, its conversation in the store's details and live slices. What this file holds is only
// which pane shows it, given by the session page.
import { createContext, useContext } from 'react';
import type { Agent, Session } from '@kestrel/agent-contract/core';
import { sameAside, type AsideSubject } from '@kestrel/agent-contract/sessions';
import { reviewEndDecided, reviewEndMark, reviewEndsOf, type PendingChoices } from '@kestrel/agent-contract/reviews';
import { act, appStore, bringBackCard, call, putAwayCard } from './store.ts';
import { settleMark } from './reviewLinks.ts';

/**
 * The sidebar with this key in this session, the newest when there are two: one made again with another agent on the
 * computer the session runs on replaces the old one, which may still be listed here for a moment. Newest by the order
 * that computer gave them (`AsideOf.order`), then by when made.
 */
export function newestAside(sessions: readonly Session[], sessionId: string, key: string): string | null {
  let found: Session | null = null;
  const rank = (x: Session) => [x.aside?.order ?? 0, x.createdAt] as const;
  for (const x of sessions) {
    if (!x.aside || !sameAside(x.aside, { sessionId, key })) continue;
    const [order, made] = rank(x);
    if (!found || order > rank(found)[0] || (order === rank(found)[0] && made > rank(found)[1])) found = x;
  }
  return found?.id ?? null;
}

/**
 * The sidebar a session's pane shows, chosen as `asideId` with its key `asideKey`: that one while it is listed; once its
 * row is gone, the one with the same key that replaced it (made again there, perhaps from another desktop), so the pane
 * follows it rather than saying it is gone. The choice itself when there is neither.
 */
export function paneAside(sessions: readonly Session[], sessionId: string, asideId: string | null, asideKey: string | null): string | null {
  if (!asideId || !asideKey || sessions.some((s) => s.id === asideId)) return asideId;
  return newestAside(sessions, sessionId, asideKey) ?? asideId;
}

/** What the session page gives the cards in its conversation. */
export interface AsideHost {
  /** The session whose conversation this is. */
  sessionId: string;
  /** The sidebar shown in the pane now, if any. */
  openId: string | null;
  /** Show this sidebar in the pane, with its key when known (so the pane follows it when it is made again). */
  show(asideId: string, asideKey?: string | null): void;
  /** Put text into this session's message box, after what is there; never sent from here. */
  putInMessageBox(text: string): void;
}

export const AsideContext = createContext<AsideHost | null>(null);

/** The session page's sidebar host, or null where there is none (a conversation drawn elsewhere: no sidebars there). */
export const useAsideHost = (): AsideHost | null => useContext(AsideContext);

/** What a caller asks for: the point, which sidebar (default: one per point), and what it is about. */
export interface AsideRequest {
  at: string;
  key?: string;
  subject?: AsideSubject;
  /** The agent picked in the sidebar's box before anything was asked: an untouched sidebar is made again with it. */
  agent?: Agent;
}

/** The key the server gives a sidebar asked for with none: one per point. */
export const pointKey = (at: string): string => `point:${at}`;

/** A sidebar from the server: the one there is with that key, or a new one. Null when refused (the reason is shown by `act`). */
export async function openAside(sessionId: string, request: AsideRequest): Promise<Session | null> {
  const made = await act(() => call<{ session: Session }>(`/api/sessions/${encodeURIComponent(sessionId)}/asides`, { method: 'POST', body: JSON.stringify(request) }));
  return made && typeof made === 'object' && 'session' in made ? made.session : null;
}

/** One finding action (server: finding-actions.ts). True when it went; a refusal is shown by `act`. */
export function actOnFinding(sessionId: string, cardId: string, findingId: string, action: 'answer' | 'fix' | 'dismiss' | 'restore', text?: string): Promise<boolean> {
  const pending = action === 'fix' ? { asked: [findingId] } : action === 'dismiss' ? { dismissed: [findingId] } : null;
  return postFindings(sessionId, cardId, pending, { findingId, action, ...(text !== undefined ? { text } : {}) });
}

/** Ask, in one message, for several of a round card's findings to be fixed (Matt, 2026-11-29). True when it went. */
export function askToFixFindings(sessionId: string, cardId: string, findingIds: readonly string[], answers?: Record<string, string>, comments?: Record<string, string>): Promise<boolean> {
  return postFindings(sessionId, cardId, { asked: findingIds }, { findingIds, answers, ...(comments && Object.keys(comments).length ? { comments } : {}), action: 'fix' });
}

async function postFindings(sessionId: string, cardId: string, pending: PendingChoices | null, body: Record<string, unknown>): Promise<boolean> {
  // What is submitted from the findings card closes the ending it answers, whatever was left out (finding-actions.ts
  // `submitted`). A fix asked for or a dismissal that leaves a review-end card about this round with nothing to decide: that card
  // goes at once, as the server closes it (`reviewEndDecided`), and comes back if this is refused.
  const messages = appStore.get().details.get(sessionId)?.messages ?? [];
  const ends = reviewEndsOf(messages, cardId);
  const answered = 'findingIds' in body ? ends.at(-1) : undefined;
  const leaving = ends.filter((c) => c === answered || (pending && reviewEndDecided(messages, c.end, pending)));
  for (const { id, end } of leaving) putAwayCard(reviewEndMark(id, end));
  const done = await act(() => call(`/api/sessions/${encodeURIComponent(sessionId)}/findings`, { method: 'POST', body: JSON.stringify({ cardId, ...body }) }).then(() => true));
  for (const { id, end } of leaving) {
    if (done === true) settleMark(sessionId, id, end);
    else bringBackCard(reviewEndMark(id, end));
  }
  return done === true;
}
