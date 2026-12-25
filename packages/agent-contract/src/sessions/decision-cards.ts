// The suggestion cards that hold work until the user answers them, told apart from the ones that only offer something
// (a tag, a follow-up, a note). A decision card waits on the user as an approval does; an offer never does. Pure.
import { CARD_KIND } from '../factories/factory-cards.ts';
import { DESIGN_KIND } from '../reviews/design-review.ts';
import { VERIFY_KIND } from '../reviews/verify-report.ts';

/** A workflow's gate, or the options a run asks for before it starts. */
export const GATE_KIND = 'factory-gate';
/** The foreman's question about something that came in. */
export const FOREMAN_KIND = 'foreman-question';

/** Every suggestion kind that waits for the user's decision. */
export const DECISION_KINDS: readonly string[] = [DESIGN_KIND, VERIFY_KIND, GATE_KIND, CARD_KIND, FOREMAN_KIND];
export const isDecisionKind = (kind: string | undefined): boolean => kind !== undefined && DECISION_KINDS.includes(kind);
