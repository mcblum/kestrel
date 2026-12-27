// Whether a session at rest still holds a card that waits on the user. Its turn has ended, so its state is `done`, yet
// nothing goes on until the user answers: the card asking how its pull request workflow should run, a workflow stopped
// on a question or a failure, a review's findings, a design to sign off or another decision card. The dot is yellow for
// it (unread.ts) until the card is settled. An offer (a tag, a follow-up) and a next step hold nothing up. Pure.
import type { SessionView } from './model.ts';
import { isDecisionKind } from '../sessions/decision-cards.ts';

/** How a workflow whose request was closed reads: over, with nothing left to answer. */
export const REQUEST_CLOSED_LINE = 'The pull request was closed.';

/** What is read of a session; a computer with an older Kestrel may leave any of it out. */
export type CardHolder = Partial<Pick<SessionView, 'openCards' | 'prWorkflow' | 'prWorkflows' | 'markedComplete'>>;

type Flow = NonNullable<SessionView['prWorkflow']>;

const flowWaits = (flow: Pick<Flow, 'awaitingStart' | 'status' | 'line' | 'mergedAt'>): boolean =>
  flow.awaitingStart === true || (flow.status !== 'working' && flow.mergedAt === undefined && flow.line !== REQUEST_CLOSED_LINE);

/** A session the user marked complete asks nothing more, whatever card was left on it. */
export function holdsCardForUser(s: CardHolder): boolean {
  if (s.markedComplete) return false;
  const flows = s.prWorkflows ?? (s.prWorkflow ? [s.prWorkflow] : []);
  return flows.some(flowWaits) || (s.openCards?.reviews?.length ?? 0) > 0 || (s.openCards?.suggestions ?? []).some((c) => isDecisionKind(c.kind));
}
