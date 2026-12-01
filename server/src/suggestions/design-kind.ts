// The card a Design part's result is looked at on (issue 145, part 3; shared/design-review.ts): raised by Kestrel only,
// on the top of the part's tree, about the designer's session. Looks right, Send back with a note, Talk to the
// designer (which opens the designer's session and leaves the card open), offered by what the card has to show (`designButtons`); the x puts it away unanswered. What each answer
// does is the design reviews' (design-reviews.ts): this kind only checks and words it. A phone answers through
// `suggestion.answer`, the note as its `text`.
import { DESIGN_ANSWER, DESIGN_KIND, designAnswerRefusal, designButtons, designShows, sanitizeDesignResult, showingText, spendText, type DesignResult } from '../shared/design-review.ts';
import type { Suggestion } from '../shared/suggestions.ts';
import type { Pressed, Proposal, SuggestionKind } from './registry.ts';

export interface DesignKindDeps {
  /**
   * The user answered a design card: Kestrel does what the answer means (tells the starter, sends the note to the
   * designer, pauses the passes). Resolves with the card's line; throws `Refused` with the reason when it cannot.
   */
  answered(card: Suggestion, answer: 'approve' | 'return' | 'later', note: string | null): Promise<string>;
}

/** The card's title and the line under it: what it shows and who drew it, with the tokens. */
export function designDraft(result: DesignResult, paused: boolean, finalPass = false) {
  const who = [result.designer, result.model].filter(Boolean).join(' · ');
  return {
    title: paused ? `Design passes paused: ${result.title}` : `Look at the design: ${result.title}`,
    reason: `${showingText(result)} Drawn by ${who || 'the designer'}${result.machine ? ` on ${result.machine}` : ''}, ${spendText(result.spend)}.`,
    buttons: designButtons(designShows(result), paused, finalPass),
  };
}

export function designKind(deps: DesignKindDeps): SuggestionKind {
  return {
    kind: DESIGN_KIND,
    dismiss: DESIGN_ANSWER.later,
    kestrelOnly: true,
    async propose(_ctx, payload): Promise<Proposal> {
      const result = sanitizeDesignResult(payload);
      if (!result) return { type: 'refuse', reason: 'A design card names its designer and the session that started it.' };
      const paused = payload.paused === true;
      const finalPass = payload.finalPass === true;
      const { title, reason, buttons } = designDraft(result, paused, finalPass);
      return { type: 'show', draft: { title, reason, payload: { ...result, ...(finalPass ? { finalPass: true } : {}), ...(paused ? { paused: true, ...(typeof payload.passes === 'number' ? { passes: payload.passes } : {}) } : {}), ...(typeof payload.note === 'string' ? { note: payload.note } : {}) }, buttons } };
    },
    refuse(card, button, text) {
      if (button === DESIGN_ANSWER.later) return null;
      return designAnswerRefusal(card, button, text);
    },
    async press(_ctx, card, button, _picks, _toggles, text): Promise<Pressed> {
      if (button === DESIGN_ANSWER.approve) return { state: 'answered', line: await deps.answered(card, 'approve', null) };
      if (button === DESIGN_ANSWER.sendBack) {
        const note = (text ?? '').trim();
        return { state: 'answered', line: await deps.answered(card, 'return', note), payload: { note } };
      }
      // It opens the designer's session and answers nothing: the card stays as it is (a phone opens the id it is given).
      if (button === DESIGN_ANSWER.talk) return { state: 'answered', line: '', keepOpen: true, opens: card.payload.designerId as string };
      if (button === DESIGN_ANSWER.later) return { state: 'dismissed', line: await deps.answered(card, 'later', null) };
      throw new Error(`A design card has no answer "${button}".`);
    },
  };
}
