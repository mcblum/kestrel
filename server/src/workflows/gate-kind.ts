// A workflow's gate (Factories design, sections 6 and 15): a card that waits, raised by Kestrel only on the top of the run's
// lead's tree, with the stage's open ways as its choices, each worded by its `when`, and its form when it has one. The same
// card asks for a run's options before its first stage (`options`). Answered from the window or a phone as every card is;
// the answer is an event of the run (workflows/runner.ts `control`), and the form's answers travel as JSON in the
// answer's text. Kestrel never reasons about `when`: the button the user pressed names its stage, and a gate whose every
// way has a condition picks the one its answers meet (a single Continue).
//
// The red ×: at a gate it declines and pauses the run there, as a design card put away does (Resume raises it again);
// on the options card the run is never started, so it is stopped.
import { answersOfText, asGatePayload, choiceId, CONTINUE, GATE_KIND, gateButtons } from '../shared/workflow-gates.ts';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';
import type { Pressed, Proposal, SuggestionKind } from '../suggestions/registry.ts';

export interface GateKindDeps {
  /** The user answered the gate: its way (null when the card picks it) and its form's answers. Throws `Refused` with the reason. */
  answer(runId: string, stage: string, to: string | null, answers: Record<string, unknown>): Promise<void>;
  /** The red × at a gate: the run pauses there. Throws `Refused` with the reason; the card goes all the same. */
  decline(runId: string, stage: string, reason: string): Promise<void>;
  /** The user answered the options a run waits for. Throws `Refused` with the reason. */
  options(runId: string, answers: Record<string, unknown>): Promise<void>;
  /** The red × on the options card: the run, never started, stops. Throws `Refused` with the reason; the card goes all the same. */
  stop(runId: string, reason: string): Promise<void>;
}

const STOP = 'stop';
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export { GATE_KIND, CONTINUE };

export function gateKind(deps: GateKindDeps): SuggestionKind {
  return {
    kind: GATE_KIND,
    dismiss: STOP,
    kestrelOnly: true,
    async propose(_ctx, payload): Promise<Proposal> {
      const gate = asGatePayload(payload);
      if (!gate) return { type: 'refuse', reason: 'A gate card names its run, its stage, its question and at least one choice.' };
      return {
        type: 'show',
        draft: {
          title: gate.question,
          reason: [`${gate.workflow} · ${gate.stageName}`, gate.atDesk].filter(Boolean).join(' · '),
          payload: { ...gate },
          buttons: gateButtons(gate),
        },
      };
    },
    // Its form's answers come as the press's text; a card with no form takes none.
    refuse(card: Suggestion, button: string, text?: string): string | null {
      if (text === undefined || button === STOP) return null;
      return asGatePayload(card.payload)?.form ? null : 'That card has nothing to fill in.';
    },
    async press(_ctx, card: Suggestion, button: string, _picks, _toggles, text): Promise<Pressed> {
      const gate = asGatePayload(card.payload);
      if (!gate) throw new Error('A gate card without its run.');
      if (button === STOP) {
        if (gate.options) {
          // The × always puts the card away; a stop the run's computer refused is said on its line, never dropped.
          const problem = await deps.stop(gate.runId, `Not started: you put away its options.`).then(() => null, messageOf);
          return { state: 'dismissed', line: problem ? `Put away; the run was not stopped: ${problem}` : `Did not start ${gate.workflow}` };
        }
        const problem = await deps.decline(gate.runId, gate.stage, `Paused at the gate "${gate.stageName}": you put its card away. Resume the run to answer it.`).then(() => null, messageOf);
        return { state: 'dismissed', line: problem ? `Put away; the run was not paused: ${problem}` : `Paused the run at "${gate.stageName}"` };
      }
      const answers = answersOfText(text);
      if (gate.options) {
        if (button !== CONTINUE) throw new Error(`An options card has no answer "${button}".`);
        await deps.options(gate.runId, answers);
        return { state: 'answered', line: `Started ${gate.workflow}`, payload: { answered: answers } };
      }
      if (button === CONTINUE) {
        await deps.answer(gate.runId, gate.stage, null, answers);
        return { state: 'answered', line: `Answered "${gate.stageName}"`, payload: { answered: answers } };
      }
      const chosen = gate.choices.find((c) => choiceId(c.stage) === button);
      if (!chosen) throw new Error(`A gate card has no answer "${button}".`);
      await deps.answer(gate.runId, gate.stage, chosen.stage, answers);
      return { state: 'answered', line: `Chose: ${chosen.when || chosen.stage}`, payload: gate.form ? { answered: answers } : undefined };
    },
  };
}
