// Getting from the review of a session's own work to the reviewer's conversation, and acting on the
// card that stays when the review ended with findings open (server: shared/round-findings.ts,
// review-end.ts). Opening the review is the app's own way of opening a session, with a request to
// land on the reviewer's message the findings came from.
import type { ReviewEnd } from '@kestrel/server/round-findings';
import { openSession } from './route.ts';
import { act, bringBackCard, call, messageFocus, putAwayCard } from './store.ts';
import { toasts } from './toasts.ts';

/** Open the reviewer's session, at its message `at` when given. */
export function openReview(reviewerId: string, at: string | undefined, newTab = false): void {
  if (at) messageFocus.set(reviewerId, at);
  openSession(reviewerId, newTab);
}

/** What "Open the review" says, wherever it is offered. */
export const OPEN_REVIEW = 'Open the review';

/** What the one button that asks for the chosen findings to be fixed says, on the review-end card and a round's card. */
export const askToFixLabel = (chosen: number): string => (chosen === 0 ? 'Ask to fix the chosen' : `Ask to fix ${chosen === 1 ? 'the chosen one' : `these ${chosen}`}`);

type EndAction = 'fix' | 'close' | 'reopen';

async function endAction(sessionId: string, cardId: string, action: EndAction, findingIds: readonly string[] = []): Promise<boolean> {
  const done = await act(() => call<{ reviewEnd: ReviewEnd }>(`/api/sessions/${encodeURIComponent(sessionId)}/review-end`, { method: 'POST', body: JSON.stringify({ cardId, action, findingIds }) }).then(() => true));
  return done === true;
}

/**
 * The review-end card's actions (Matt, 2026-11-28: optimistic UI). What makes the card leave puts it away here at
 * once; a refusal brings it back, its reason in the error line.
 */
export const reviewEndActions = {
  /**
   * Ask the author, in one message, to fix the findings chosen. `leaves`: nothing would be left to decide on the card
   * then (`reviewEndDecided`), so it goes at once, as the server closes it.
   */
  async fix(sessionId: string, cardId: string, findingIds: readonly string[], leaves: boolean): Promise<boolean> {
    if (leaves) putAwayCard(cardId);
    const done = await endAction(sessionId, cardId, 'fix', findingIds);
    if (!done) bringBackCard(cardId);
    return done;
  },
  /** Carry on, and the card's x: the card leaves the foot of the conversation at once. Said in a toast, with Undo. */
  async close(sessionId: string, cardId: string): Promise<void> {
    putAwayCard(cardId);
    if (await endAction(sessionId, cardId, 'close')) toasts.show('Review findings put away. They stay on the round cards.', () => void reviewEndActions.reopen(sessionId, cardId));
    else bringBackCard(cardId);
  },
  /** Bring the card back above the message box. */
  reopen: (sessionId: string, cardId: string) => {
    bringBackCard(cardId);
    return endAction(sessionId, cardId, 'reopen');
  },
};
