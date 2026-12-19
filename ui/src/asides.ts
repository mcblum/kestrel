// Sidebars (server: shared/asides.ts, asides.ts): side conversations started from a point of a
// session's conversation. A caller (a message's foot, a finding's control) asks the server for the
// sidebar with its key (the one there is, or a new one) and opens it in the pane column of the
// session page. The sidebar itself is server data like any session: its record is in the store's
// workspace, its conversation in the store's details and live slices. What this file holds is only
// which pane shows it, given by the session page.
import { createContext, useContext } from 'react';
import type { Agent, Session } from '@kestrel/agent-contract/model';
import type { AsideSubject } from '@kestrel/agent-contract/shared/asides';
import { reviewEndDecided, reviewEndMark, reviewEndsOf, type PendingChoices } from '@kestrel/agent-contract/shared/round-findings';
import { act, appStore, bringBackCard, call, putAwayCard } from './store.ts';
import { settleMark } from './reviewLinks.ts';

/** What the session page gives the cards in its conversation. */
export interface AsideHost {
  /** The session whose conversation this is. */
  sessionId: string;
  /** The sidebar shown in the pane now, if any. */
  openId: string | null;
  /** Show this sidebar in the pane. */
  show(asideId: string): void;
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
  // A fix asked for or a dismissal that leaves a review-end card about this round with nothing to decide: that card
  // goes at once, as the server closes it (`reviewEndDecided`), and comes back if this is refused.
  const messages = appStore.get().details.get(sessionId)?.messages ?? [];
  const leaving = pending ? reviewEndsOf(messages, cardId).filter(({ end }) => reviewEndDecided(messages, end, pending)).map((c) => ({ id: c.id, mark: reviewEndMark(c.id, c.end) })) : [];
  for (const { mark } of leaving) putAwayCard(mark);
  const done = await act(() => call(`/api/sessions/${encodeURIComponent(sessionId)}/findings`, { method: 'POST', body: JSON.stringify({ cardId, ...body }) }).then(() => true));
  for (const { id, mark } of leaving) {
    if (done === true) settleMark(sessionId, id, mark);
    else bringBackCard(mark);
  }
  return done === true;
}
