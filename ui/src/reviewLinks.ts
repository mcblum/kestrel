// Getting from the review of a session's own work to the reviewer's conversation, and acting on the
// card that stays when the review ended with findings open (server: shared/round-findings.ts,
// review-end.ts). Opening the review is the app's own way of opening a session, with a request to
// land on the reviewer's message the findings came from.
import { isWanted } from '@kestrel/agent-contract/reviews';
import { fixLeftText, reviewEndMark, reviewEndsOf, type ReviewEnd } from '@kestrel/agent-contract/reviews';
import { openSession } from './route.ts';
import { askUntilSettled, openCopies } from './cards/cardLeaving.ts';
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
  const closed = () => !openCopies(sessionId).some((cards) => cards.reviews?.some((r) => r.cardId === cardId && !r.endMark));
  const done = await act(() => askUntilSettled(() => call(`/api/sessions/${encodeURIComponent(sessionId)}/findings`, { method: 'POST', body: JSON.stringify({ cardId, action: 'close' }) }), closed).then(() => true));
  if (done !== true) bringBackCard(mark);
  return done === true;
}

type EndAction = 'fix' | 'reopen';

/** Close and Cancel answer the same when asked twice, so a late answer is asked again; a fix is a message, sent once. */
async function endClosed(sessionId: string, cardId: string, end: ReviewEnd, action: 'close' | 'cancel'): Promise<boolean> {
  const mark = reviewEndMark(cardId, end);
  const closed = () => !openCopies(sessionId).some((cards) => cards.reviews?.some((r) => r.endMark === mark));
  const done = await act(() => askUntilSettled(() => call(`/api/sessions/${encodeURIComponent(sessionId)}/review-end`, { method: 'POST', body: JSON.stringify({ cardId, action, findingIds: [] }) }), closed).then(() => true));
  return done === true;
}

async function endAction(sessionId: string, cardId: string, action: EndAction, findingIds: readonly string[] = []): Promise<boolean> {
  const done = await act(() => call<{ reviewEnd: ReviewEnd }>(`/api/sessions/${encodeURIComponent(sessionId)}/review-end`, { method: 'POST', body: JSON.stringify({ cardId, action, findingIds }) }).then(() => true));
  return done === true;
}

/**
 * The server closed a review-end card this window had put away (`end`, as it was then): its mark goes once no copy this
 * window holds still shows that open ending, so a card shown again later is never hidden by a mark left behind. Three
 * copies can lag, each on its own: the stored conversation, the live one and the session's row (`openCards`). One of
 * another computer's can take far longer than a few seconds, so there is no time limit: with one, the card came back
 * until the copy caught up. Shown again on another device meanwhile, it has another mark (`restores`), so this one never
 * hides it. Held by
 * the request, not by the card's component: the conversation may not be on screen when the push comes.
 */
export function settleMark(sessionId: string, cardId: string, end: ReviewEnd): void {
  const mark = reviewEndMark(cardId, end);
  const settled = (): boolean => {
    const { details, live, sessionsById, putAway } = appStore.get();
    // Brought back by something else (Restore findings): nothing is left to settle.
    if (!putAway.has(mark)) return true;
    const open = [details.get(sessionId), live.get(sessionId)].flatMap((copy) => {
      const held = copy?.messages?.find((m) => m.id === cardId)?.reviewEnd;
      return held?.state === 'open' && reviewEndMark(cardId, held) === mark ? [held] : [];
    });
    // Shown again by a computer whose Kestrel does not count it (`restores`): only the first time can be told.
    if (!end.reopened && open.some((held) => held.reopened)) return true;
    return !open.length && !sessionsById.get(sessionId)?.openCards?.reviews?.some((r) => r.endMark === mark);
  };
  if (settled()) return bringBackCard(mark);
  const stop = appStore.subscribe(() => {
    if (!settled()) return;
    stop();
    bringBackCard(mark);
  });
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
    if (done) settleMark(sessionId, cardId, end);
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
    if (!(await endClosed(sessionId, cardId, end, 'close'))) {
      bringBackCard(reviewEndMark(cardId, end));
      return false;
    }
    settleMark(sessionId, cardId, end);
    if (canMerge) toasts.show(`${message} Autopilot may merge when checks pass.`);
    else toasts.show('Findings card closed.', () => void reviewEndActions.reopen(sessionId, cardId, end));
    return true;
  },
  async cancel(sessionId: string, cardId: string, end: ReviewEnd): Promise<boolean> {
    const mark = reviewEndMark(cardId, end);
    putAwayCard(mark);
    const done = await endClosed(sessionId, cardId, end, 'cancel');
    if (done) settleMark(sessionId, cardId, end);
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
