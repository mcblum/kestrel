// The foreman's question (Factories design, section 16; drawn as "foreman-question" in design/factories-studio/): one card
// that waits, raised by Kestrel only in the factory's foreman session, with what arrived (its first lines), the question,
// one button per project-and-workflow pair of the factory (the window draws them as two choices), the start the foreman
// proposed when the factory asks before every start, and room for a typed answer, which goes back to the foreman as its
// next turn. The red × declines the arrival. Answered from the window or a phone as every card is.
import { asQuestionPayload, ANSWER_BUTTON, choiceButton, DECLINE_BUTTON, FOREMAN_KIND, routeWords, START_PROPOSED_BUTTON, type ForemanQuestionPayload } from '../shared/foreman.ts';
import type { ArrivalRoute } from '@kestrel/agent-contract/shared/arrivals';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';
import type { Pressed, Proposal, SuggestionKind } from '../suggestions/registry.ts';

export interface ForemanKindDeps {
  /** The user chose where it goes (factories/foreman.ts `chosen`); the card's line. Throws `Refused` when it cannot. */
  chosen(p: ForemanQuestionPayload, routes: ArrivalRoute[]): Promise<string>;
  /** The user typed an answer for the foreman (`answered`). */
  answered(p: ForemanQuestionPayload, text: string): Promise<string>;
  /** The red ×: the arrival is declined (`declined`). */
  declined(p: ForemanQuestionPayload): Promise<string>;
}

export function foremanKind(deps: ForemanKindDeps): SuggestionKind {
  return {
    kind: FOREMAN_KIND,
    dismiss: DECLINE_BUTTON,
    kestrelOnly: true,
    async propose(_ctx, payload): Promise<Proposal> {
      const p = asQuestionPayload(payload);
      if (!p) return { type: 'refuse', reason: 'A foreman card names its arrival, its factory and its question.' };
      const buttons = [
        ...(p.proposed?.length ? [{ id: START_PROPOSED_BUTTON, label: `Start ${p.proposed.map((r) => routeWords(r, p.projects)).join(' and ')}`, primary: true as const }] : []),
        ...p.choices.map((r, n) => ({ id: choiceButton(n), label: routeWords(r, p.projects) })),
        { id: ANSWER_BUTTON, label: 'Answer the foreman' },
      ];
      return { type: 'show', draft: { title: p.question, reason: `${p.factoryName} · from ${p.from}`, payload: { ...p }, buttons } };
    },
    refuse(card: Suggestion, button: string, text?: string): string | null {
      if (button === ANSWER_BUTTON && !text?.trim()) return 'Type your answer for the foreman first, or choose where it goes.';
      void card;
      return null;
    },
    async press(_ctx, card: Suggestion, button: string, _picks?: readonly string[], _toggles?: readonly string[], text?: string): Promise<Pressed> {
      const p = asQuestionPayload(card.payload);
      if (!p) throw new Error('A foreman card without its arrival.');
      if (button === DECLINE_BUTTON) return { state: 'dismissed', line: await deps.declined(p) };
      if (button === ANSWER_BUTTON) return { state: 'answered', line: await deps.answered(p, text ?? '') };
      if (button === START_PROPOSED_BUTTON && p.proposed?.length) return { state: 'answered', line: await deps.chosen(p, p.proposed) };
      const chosen = p.choices.find((_r, n) => choiceButton(n) === button);
      if (!chosen) throw new Error(`A foreman card has no answer "${button}".`);
      return { state: 'answered', line: await deps.chosen(p, [chosen]) };
    },
  };
}
