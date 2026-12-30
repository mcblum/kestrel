// A person's controls of a run, one definition for the run's routes and for `run.control` (Matt, 2026-12-20: every
// control of a run works from any computer of the account, not only Stop). The route reads a control from its name and
// body; a run another computer holds gets the same control as `run.control` arguments, read back the same way there.
import { Refused } from '@kestrel/agent-contract/core';
import { RUN_CONTROL_NOTE_MAX, type RunControlArgs } from '@kestrel/agent-contract/connect';
import type { RunEvent } from '@kestrel/agent-contract/workflows';

const text = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** The control a route names, as the run's event; null for none. */
export function controlOf(name: string | undefined, body: Record<string, unknown>): RunEvent | null {
  switch (name) {
    case 'retry':
      return { type: 'retry' };
    case 'skip':
      return { type: 'skip', ...(text(body.to) ? { to: text(body.to) } : {}) };
    case 'pause':
      return { type: 'pause' };
    case 'resume':
      return { type: 'resume' };
    case 'stop':
      return { type: 'stop', reason: text(body.reason)?.slice(0, 500) || 'Stopped by you.', ...(body.now === true ? { now: true as const } : {}) };
    case 'answer': {
      const stage = text(body.stage);
      const to = text(body.to);
      if (!stage) throw new Refused('Say the gate\'s stage, and the choice unless the gate picks it.');
      const answers = typeof body.answers === 'object' && body.answers !== null && !Array.isArray(body.answers) ? (body.answers as Record<string, unknown>) : undefined;
      // A card gate's answer names the card revision it was made on, and its note (docs/designs/factory-cards.md).
      const revision = text(body.revision)?.slice(0, 100);
      const note = text(body.note)?.slice(0, 4_000);
      const phone = body.phone === true;
      const card = revision || note || phone ? { card: { ...(revision ? { revision } : {}), ...(note ? { note } : {}), ...(phone ? { phone } : {}) } } : {};
      return { type: 'answer', stage, ...(to ? { to } : {}), ...(answers ? { answers } : {}), ...card };
    }
    case 'options': {
      const answers = body.answers;
      if (typeof answers !== 'object' || answers === null || Array.isArray(answers)) throw new Refused('Give the answers as an object, each option\'s id with its answer.');
      return { type: 'options', answers: answers as Record<string, unknown> };
    }
    case 'decline': {
      // A gate's or card's red ×: the run pauses at the gate, with the card's words as its reason.
      const stage = text(body.stage);
      if (!stage) throw new Refused('Say the gate\'s stage.');
      return { type: 'declined', stage, reason: text(body.note)?.slice(0, 4_000) || 'You put its card away.' };
    }
    default:
      return null;
  }
}

/**
 * A control as `run.control` carries it to the computer that runs the run, read back there by `controlOf`. Stop has
 * its own operation (`run.stop`); anything that is not a person's control is refused, never sent.
 */
export function controlArgsOf(run: string, event: RunEvent): RunControlArgs {
  switch (event.type) {
    case 'retry':
    case 'pause':
    case 'resume':
      return { run, control: event.type };
    case 'skip':
      return { run, control: 'skip', ...(event.to ? { to: event.to } : {}) };
    case 'answer':
      return {
        run, control: 'answer', stage: event.stage,
        ...(event.to ? { to: event.to } : {}),
        ...(event.answers ? { answers: event.answers } : {}),
        ...(event.card?.revision ? { revision: event.card.revision } : {}),
        ...(event.card?.note ? { note: event.card.note } : {}),
        ...(event.card?.phone ? { phone: true } : {}),
      };
    case 'declined':
      return { run, control: 'decline', stage: event.stage, note: event.reason.slice(0, RUN_CONTROL_NOTE_MAX) };
    case 'options':
      return { run, control: 'options', answers: event.answers };
    default:
      throw new Refused('Only Retry, Skip, Pause, Resume, a gate\'s answer or decline, or a run\'s options go to the computer that runs it.');
  }
}
