// A Factory Card (docs/designs/factory-cards.md): raised by Kestrel only, on the top of the run's lead's tree. A decision
// card is a card gate's snapshot; its answers are the decisions in its payload, never buttons, so a client that draws a
// kind's buttons draws none (`buttons: []`). The answer names the decision and the revision it was made on, and the
// run's step checks it against the snapshot it holds (shared/factory-card-run.ts `checkCardAnswer`): a stale revision,
// a decision not offered, an expired or incomplete approval, a missing note or a phone answering a card for the desk
// are refused in words. A report card shows what a stage reported and has no decision: Done puts it away.
//
// The red × on a decision card pauses the run at the gate, as an ordinary gate's does: never a decision.
import { asCardPayload, CARD_KIND } from '@kestrel/agent-contract/shared/factory-card-payload';
import { answersOfText } from '../shared/workflow-gates.ts';
import type { CardAnswer } from '@kestrel/agent-contract/shared/factory-card-run';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';
import type { Pressed, Proposal, SuggestionKind } from '../suggestions/registry.ts';

export interface CardKindDeps {
  /** The person decided: the gate's way, its form's answers and what the decision carries. Throws `Refused` with the reason. */
  answer(runId: string, stage: string, to: string, answers: Record<string, unknown>, card: CardAnswer): Promise<void>;
  /** The red × on a decision card: the run pauses at the gate. Throws `Refused` with the reason; the card goes all the same. */
  decline(runId: string, stage: string, reason: string): Promise<void>;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const PUT_AWAY = 'put-away';
const TO = 'to:';

export { CARD_KIND };

/** What a press's text carries: the note, or with a form `{ note, answers }` as JSON. */
function noteAndAnswers(text: string | undefined, hasForm: boolean): { note?: string; answers: Record<string, unknown> } {
  if (!hasForm) return { ...(text ? { note: text } : {}), answers: {} };
  const read = answersOfText(text);
  const note = typeof read.note === 'string' ? read.note : undefined;
  const answers = typeof read.answers === 'object' && read.answers !== null && !Array.isArray(read.answers) ? (read.answers as Record<string, unknown>) : {};
  return { ...(note ? { note } : {}), answers };
}

export function cardKind(deps: CardKindDeps): SuggestionKind {
  return {
    kind: CARD_KIND,
    dismiss: PUT_AWAY,
    kestrelOnly: true,
    async propose(_ctx, payload): Promise<Proposal> {
      const card = asCardPayload(payload);
      if (!card) return { type: 'refuse', reason: 'A Factory Card names its run, its stage, its revision and its blocks.' };
      return { type: 'show', draft: { title: card.title, reason: `${card.workflow} · ${card.stageName}`, payload: { ...card }, buttons: [] } };
    },
    acceptsButton(card: Suggestion, button: string): boolean {
      const payload = asCardPayload(card.payload);
      return payload?.mode === 'decision' && button.startsWith(TO);
    },
    refuse(card: Suggestion, button: string, text?: string): string | null {
      const payload = asCardPayload(card.payload);
      if (!payload) return 'That card cannot be read.';
      if (button === PUT_AWAY) return null;
      if (payload.mode === 'report') return 'A report card has nothing to decide: Done puts it away.';
      if (text !== undefined && text.length > 4_000) return 'The note is too long.';
      return null;
    },
    async press(_ctx, card: Suggestion, button: string, _picks, _toggles, text, meta): Promise<Pressed> {
      const payload = asCardPayload(card.payload);
      if (!payload) throw new Error('A Factory Card without its run.');
      if (button === PUT_AWAY) {
        if (payload.mode === 'report') return { state: 'dismissed', line: `Read "${payload.title}"` };
        // The × always puts the card away; a pause the run's computer refused is said on its line, never dropped.
        const problem = await deps.decline(payload.runId, payload.stage, `Paused at "${payload.stageName}": you put its card away. Resume the run to decide.`).then(() => null, messageOf);
        return { state: 'dismissed', line: problem ? `Put away; the run was not paused: ${problem}` : `Paused the run at "${payload.stageName}"` };
      }
      const to = button.slice(TO.length);
      // Answers sent apart from the note (`meta.answers`), each within its own bound; else, as an older client sends them,
      // packed with the note into `text`.
      const { note, answers } = meta?.answers ? { ...(text ? { note: text } : {}), answers: meta.answers } : noteAndAnswers(text, !!payload.form && payload.form.length > 0);
      await deps.answer(payload.runId, payload.stage, to, answers, { ...(meta?.revision ? { revision: meta.revision } : {}), ...(note ? { note } : {}), ...(meta?.phone ? { phone: true } : {}) });
      const label = payload.decisions.find((d) => d.id === button)?.label ?? to;
      return { state: 'answered', line: `Decided: ${label}${note ? ` (“${note.length > 80 ? `${note.slice(0, 79)}…` : note}”)` : ''}`, payload: { decided: { decision: button, revision: meta?.revision ?? null } } };
    },
  };
}
