// Getting from the review of a session's own work to the reviewer's conversation, and acting on the
// card that stays when the review ended with findings open (server: shared/round-findings.ts,
// review-end.ts). Opening the review is the app's own way of opening a session, with a request to
// land on the reviewer's message the findings came from.
import { isWanted } from '@kestrel/agent-contract/shared/autopilot';
import { fixLeftText, reviewEndMark, reviewEndsOf, type ReviewEnd } from '@kestrel/agent-contract/shared/round-findings';
import { openSession } from './route.ts';
import { act, appStore, bringBackCard, call, messageFocus, putAwayCard } from './store.ts';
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

/**
 * Optional findings (a final rounds card no review-end card decides), put away in this window at once while the server
 * marks the card closed (`closeOptionalFindings`); the saved mark keeps it gone after a reload and on other devices.
 */
export const optionalReviewMark = (sessionId: string, cardId: string) => JSON.stringify(['optional-review', sessionId, cardId]);

/**
 * Cancel review, or Done, on optional findings: put away here at once, then closed at its owner (finding-actions.ts
 * `close`, the same route a phone's card uses) so it is never raised again; a refusal brings it back.
 */
export async function closeOptionalFindings(sessionId: string, cardId: string): Promise<boolean> {
  const mark = optionalReviewMark(sessionId, cardId);
  putAwayCard(mark);
  const done = await act(() => call(`/api/sessions/${encodeURIComponent(sessionId)}/findings`, { method: 'POST', body: JSON.stringify({ cardId, action: 'close' }) }).then(() => true));
  if (done !== true) bringBackCard(mark);
  return done === true;
}

type EndAction = 'fix' | 'close' | 'cancel' | 'reopen';

async function endAction(sessionId: string, cardId: string, action: EndAction, findingIds: readonly string[] = []): Promise<boolean> {
  const done = await act(() => call<{ reviewEnd: ReviewEnd }>(`/api/sessions/${encodeURIComponent(sessionId)}/review-end`, { method: 'POST', body: JSON.stringify({ cardId, action, findingIds }) }).then(() => true));
  return done === true;
}

/** How long a put-away mark is kept after the server agreed, when its closed card has not been seen here: then it goes anyway. */
export const MARK_SETTLE_MS = 5000;

/**
 * The server closed a review-end card this window had put away (`mark`, `reviewEndMark`): the mark goes once this
 * window's copy of the card is no longer that open ending (the push arrived), or after `MARK_SETTLE_MS` whatever is
 * drawn, so a card shown again later, from here or another device, is never hidden by a mark left behind. Held by the
 * request, not by the card's component: the conversation may not be on screen when the push comes.
 */
export function settleMark(sessionId: string, cardId: string, mark: string): void {
  const stillOpen = (): boolean => {
    const end = appStore.get().details.get(sessionId)?.messages.find((m) => m.id === cardId)?.reviewEnd;
    return end?.state === 'open' && reviewEndMark(cardId, end) === mark;
  };
  if (!stillOpen()) return bringBackCard(mark);
  const done = (): void => {
    clearTimeout(timer);
    stop();
    bringBackCard(mark);
  };
  const stop = appStore.subscribe(() => {
    if (!stillOpen()) done();
  });
  const timer = setTimeout(done, MARK_SETTLE_MS);
}

/**
 * The review-end card's actions (Matt, 2026-11-28: optimistic UI). What makes the card leave puts it away here at
 * once, by its mark (`reviewEndMark`, so a later review's card is never hidden by it); a refusal brings it back, its
 * reason in the error line.
 */
export const reviewEndActions = {
  /**
   * Ask the author, in one message, to fix the findings chosen. The card leaves at once, as the server closes it,
   * whether or not every finding was chosen (Matt, 2026-11-30, issue 138). `left`: how many findings that leaves
   * undecided; they stay on the round's card, and a toast says so, with Undo to bring the card back.
   */
  async fix(sessionId: string, cardId: string, end: ReviewEnd, findingIds: readonly string[], left: number): Promise<boolean> {
    putAwayCard(reviewEndMark(cardId, end));
    const done = await endAction(sessionId, cardId, 'fix', findingIds);
    if (done) settleMark(sessionId, cardId, reviewEndMark(cardId, end));
    else bringBackCard(reviewEndMark(cardId, end));
    const said = done ? fixLeftText(left) : null;
    if (said) toasts.show(said, () => void reviewEndActions.reopen(sessionId, cardId, end));
    return done;
  },
  /** Carry on, and the card's x: the card leaves the foot of the conversation at once. Closing can release an automatic merge. */
  async close(sessionId: string, cardId: string, end: ReviewEnd, message: string): Promise<boolean> {
    const pilot = appStore.get().sessionsById.get(sessionId)?.autopilot;
    const canMerge = isWanted(pilot) && pilot.merge;
    putAwayCard(reviewEndMark(cardId, end));
    if (!(await endAction(sessionId, cardId, 'close'))) {
      bringBackCard(reviewEndMark(cardId, end));
      return false;
    }
    settleMark(sessionId, cardId, reviewEndMark(cardId, end));
    if (canMerge) toasts.show(`${message} Autopilot may merge when checks pass.`);
    else toasts.show('Findings card closed.', () => void reviewEndActions.reopen(sessionId, cardId, end));
    return true;
  },
  async cancel(sessionId: string, cardId: string, end: ReviewEnd): Promise<boolean> {
    const mark = reviewEndMark(cardId, end);
    putAwayCard(mark);
    const done = await endAction(sessionId, cardId, 'cancel');
    if (done) settleMark(sessionId, cardId, mark);
    else bringBackCard(mark);
    return done;
  },
  /** Bring the card back above the message box. */
  reopen: (sessionId: string, cardId: string, end: ReviewEnd) => {
    bringBackCard(reviewEndMark(cardId, end));
    return endAction(sessionId, cardId, 'reopen');
  },
};

/** The dock and expanded viewer cancel the same decision. An optional review has no pending action. */
export async function cancelRoundFindings(sessionId: string, cardId: string): Promise<boolean> {
  const end = reviewEndsOf(appStore.get().details.get(sessionId)?.messages ?? [], cardId)[0];
  if (end) return reviewEndActions.cancel(sessionId, end.id, end.end);
  return closeOptionalFindings(sessionId, cardId);
}

export const roundMinimizedKey = (sessionId: string, cardId: string) => JSON.stringify(['minimized-round', sessionId, cardId]);
