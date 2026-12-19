// The card a Design part's result is looked at on (issue 145, part 3; shared/design-review.ts): raised by Kestrel only,
// on the top of the part's tree, about the designer's session. Looks right, Send back with a note, Talk to the
// designer (which opens the designer's session and leaves the card open), offered by what the card has to show (`designButtons`); the x puts it away unanswered,
// and Cancel design review withdraws it so it holds nothing back. What each answer
// does is the design reviews' (design-reviews.ts): this kind only checks and words it. A phone answers through
// `suggestion.answer`, the note as its `text`.
import { allApproved, decideScreen, DESIGN_ANSWER, DESIGN_KIND, designAnswerRefusal, designButtons, designShows, drawingsOfPayload, passOfPayload, readDecisions, readScreenDecision, draftOfPayload, sanitizeDesignResult, screenDecisionRefusal, sendBackText, showingText, spendText, type DesignResult } from '@kestrel/agent-contract/shared/design-review';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';
import type { Pressed, Proposal, SuggestionKind } from './registry.ts';

export interface DesignKindDeps {
  approve(card: Suggestion): Pressed;
  /** Send a design back, dismiss it or cancel its review, returning the card's line. */
  answered(card: Suggestion, answer: 'return' | 'later' | 'cancel', note: string | null): Promise<string>;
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
      const drawings = drawingsOfPayload(payload.drawings);
      const draft = draftOfPayload(payload.draft);
      return { type: 'show', draft: { title, reason, payload: { ...result, ...(drawings.length ? { drawings } : {}), ...(draft ? { draft } : {}), ...(typeof payload.pass === 'number' ? { pass: passOfPayload(payload) } : {}), ...(finalPass ? { finalPass: true } : {}), ...(paused ? { paused: true, ...(typeof payload.passes === 'number' ? { passes: payload.passes } : {}) } : {}), ...(typeof payload.note === 'string' ? { note: payload.note } : {}) }, buttons } };
    },
    // A screen approved or reopened on its own is no button: the card stays open, with the decision on it.
    // Cancel design review is offered on every open card, whatever it shows: it is no button of the card's own list.
    acceptsButton: (card, button) => button === DESIGN_ANSWER.cancel || (button === DESIGN_ANSWER.screen && drawingsOfPayload(card.payload.drawings).length > 0),
    refuse(card, button, text, meta) {
      if (button === DESIGN_ANSWER.later || button === DESIGN_ANSWER.cancel) return null;
      if (button === DESIGN_ANSWER.screen) return screenDecisionRefusal(card, text);
      return designAnswerRefusal(card, button, text, { phone: meta?.phone === true });
    },
    async press(_ctx, card, button, _picks, _toggles, text): Promise<Pressed> {
      const drawings = drawingsOfPayload(card.payload.drawings);
      if (button === DESIGN_ANSWER.approve) {
        const pressed = deps.approve(card);
        return drawings.length ? { ...pressed, payload: { decisions: allApproved(drawings) } } : pressed;
      }
      if (button === DESIGN_ANSWER.sendBack) {
        // Decisions per drawing (each to revise with its own note, the rest approved), or one note for the whole design.
        const read = readDecisions(text, drawings);
        if (read && 'problem' in read) throw new Error(read.problem);
        const note = read ? sendBackText(drawings, read.decisions, read.whole) : (text ?? '').trim();
        return { state: 'answered', line: await deps.answered(card, 'return', note), payload: { note, ...(read ? { decisions: read.decisions, ...(read.whole ? { whole: read.whole } : {}) } : {}) } };
      }
      if (button === DESIGN_ANSWER.screen) {
        // Recorded on the open card at once, so another window and a phone see it, and it outlives a renewal and a restart.
        const decision = readScreenDecision(text)!;
        return { state: 'answered', line: '', keepOpen: true, payload: { drawings: decideScreen(drawings, decision, passOfPayload(card.payload)) } };
      }
      // It opens the designer's session and answers nothing: the card stays as it is (a phone opens the id it is given).
      if (button === DESIGN_ANSWER.talk) return { state: 'answered', line: '', keepOpen: true, opens: card.payload.designerId as string };
      if (button === DESIGN_ANSWER.later) return { state: 'dismissed', line: await deps.answered(card, 'later', null) };
      // The review is called off: the card is withdrawn, so it holds nothing back (shared/design-gate.ts).
      if (button === DESIGN_ANSWER.cancel) return { state: 'dismissed', line: await deps.answered(card, 'cancel', null), payload: { withdrawn: true, cancelled: true } };
      throw new Error(`A design card has no answer "${button}".`);
    },
  };
}
