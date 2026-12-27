// Answers to optional actions (server: suggestions/api.ts). The card itself arrives on the session's
// live channel like any message, so these only send the answer; a refusal shows in the error line.
import type { RuleRow, RuleValue } from '@kestrel/navigation';
import type { AnswerSource, StandingAnswer, TicketAnswer, TicketChange } from '@kestrel/factories';
import { suggestionMark, type Suggestion } from '@kestrel/agent-contract/core';
import { askUntilSettled, openCopies } from './cards/cardLeaving.ts';
import { act, bringBackCard, call, putAwayCard, submitCard, suggestionHeld } from './store.ts';

const path = (sessionId: string, suggestionId: string, action: string) => `/api/sessions/${encodeURIComponent(sessionId)}/suggestions/${encodeURIComponent(suggestionId)}/${action}`;

/** The mark that puts away the card as it is drawn now (`suggestionMark`). */
const markNow = (sessionId: string, id: string) => suggestionMark({ id, reopened: suggestionHeld(sessionId, id)?.reopened });

export const suggestionActions = {
  // An answer that archives a session (the offer after an approval) is announced with Undo by the store,
  // as every archive this window did not make itself is (`archivedElsewhere`).
  // `picks`: what was chosen on a card that offers names to choose (a tag card's tags).
  // `text`: what was written with the answer (a design card's note when it is sent back).
  // `card`: a Factory Card's decision, the revision it was made on (server shared/factory-card-run.ts) and its form's
  // answers, sent apart from the note in `text` so each keeps its own bound. A run-change card sends only `answers`: what
  // the user changed on it (server followups/change-kind.ts).
  answer: (sessionId: string, suggestionId: string, button: string, picks?: readonly string[], toggles?: readonly string[], text?: string, card?: { revision?: string; answers?: Record<string, unknown> }) => {
    const mark = markNow(sessionId, suggestionId);
    return act(() => submitCard(sessionId, 'suggestion', suggestionId, button, () => call<{ suggestion: Suggestion }>(path(sessionId, suggestionId, 'answer'), { method: 'POST', body: JSON.stringify({ button, ...(picks ? { picks } : {}), ...(toggles ? { toggles } : {}), ...(text !== undefined ? { text } : {}), ...(card?.revision !== undefined ? { revision: card.revision } : {}), ...(card?.answers ? { answers: card.answers } : {}) }) }), (result) => {
      if (result.suggestion.state === 'open') return false;
      putAwayCard(mark);
      return true;
    }));
  },
  // Put the card away at once and restore it if the request could not be delivered.
  dismiss: (sessionId: string, suggestionId: string) =>
    act(() => {
      // Close even if an answer owns the submission lock. That answer still runs.
      const mark = markNow(sessionId, suggestionId);
      putAwayCard(mark);
      return submitCard(sessionId, 'suggestion', suggestionId, undefined, async () => {
        try {
          return await askUntilSettled(() => call(path(sessionId, suggestionId, 'dismiss'), { method: 'POST' }),
            () => !openCopies(sessionId).some((cards) => cards.suggestions?.some((s) => suggestionMark(s) === mark)));
        } catch (error) {
          bringBackCard(mark);
          throw error;
        }
      }, () => false);
    }),
  undo: (sessionId: string, suggestionId: string) => act(() => call(path(sessionId, suggestionId, 'undo'), { method: 'POST' })),
};

export interface TagPrefsView {
  enabled: boolean;
  rules: RuleRow[];
}

export const TAG_PREFS_PATH = '/api/suggestion-prefs/tags';
const PREFS = TAG_PREFS_PATH;

export const changeTagPrefs = (change: { enabled?: boolean; rule?: { key: string; value: RuleValue } }) => act(() => call<TagPrefsView>(PREFS, { method: 'PATCH', body: JSON.stringify(change) }));

/** Settings → Tickets: the standing answers to ticket changes (server: suggestions/api.ts). */
export const TICKET_ANSWERS_PATH = '/api/suggestion-prefs/tickets';

export const setTicketAnswer = (change: TicketChange, source: AnswerSource, answer: StandingAnswer | 'ask') =>
  act(() => call<{ answers: TicketAnswer[] }>(TICKET_ANSWERS_PATH, { method: 'PATCH', body: JSON.stringify({ change, source, answer }) }));
