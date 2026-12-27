// The words of the one Cancel cards share (InteractionCard's `cancel`; design doc, "One Cancel, in the same place, on
// every card"): each worded once here, so every card that ends the same thing says it the same way. What each Cancel
// does is the card's own handler, the same as its red stoplight's.
import type { CardCancelProps } from './components/InteractionCard.tsx';

/** A run waiting on the user (a gate, a factory card, a stage's question): pausing keeps everything and can be resumed. */
export const PAUSE_RUN: CardCancelProps = {
  label: 'Cancel and pause run',
  effect: 'Pauses the run here. Nothing is lost: resume it from the run’s page.',
};

/** A run waiting for its options before it starts. */
export const NOT_STARTED: CardCancelProps = { label: 'Cancel before start', effect: 'The run never starts: nothing of it runs.' };

/** A proposal an agent made (an agent, a workflow, a knowledge entry, a ticket change, a tag, ...). */
export const proposalCancel = (what: string): CardCancelProps => ({
  label: `Cancel ${what}`,
  effect: 'Declines it. The agent is told and does not propose it again unless you ask in a new message.',
});

/** A request that came into a factory, waiting on the user to route it (the arrival's answer card, the foreman's question). */
export const DECLINE_ARRIVAL: CardCancelProps = {
  label: 'Cancel this request',
  effect: 'Declines it: no run starts, the arrival is recorded as declined and the foreman is told.',
};

/** A design waiting for the user's look. */
export const DESIGN_CANCEL: CardCancelProps = {
  label: 'Cancel design review',
  effect: 'Withdraws the review and tells the requesting session. A workflow waiting for design approval pauses. Nothing is approved.',
};

/** The findings a review of a session's work ended with. */
export const FINDINGS_CANCEL: CardCancelProps = {
  label: 'Cancel review',
  effect: 'Ends this review without sending your responses or requesting fixes. Existing findings stay in the conversation.',
};

/** An agent's next step, dismissed from its post in the feed: there it reads the session too, so it does not come back as a result. */
export const DISMISS_NEXT_STEP: CardCancelProps = {
  label: 'Dismiss next step',
  effect: 'Ends the next step and marks the session read, without sending a reply.',
};

/** What a suggestion card's Cancel ends, by its kind (the server's suggestion kinds); any other kind is a suggestion. */
const SUGGESTION_CANCELS: Readonly<Record<string, CardCancelProps>> = {
  review: { label: 'Cancel review', effect: 'Declines this offer without starting a review or changing future review preferences.' },
  autopilot: { label: 'Cancel Autopilot', effect: 'Leaves Autopilot off for this pull request. Turn it on later from the Autopilot control.' },
  'pull-request': { label: 'Cancel fix', effect: 'Leaves the pull request as it is. Asked again only if this happens again.' },
  tag: { label: 'Dismiss', effect: 'Leave the session’s tags unchanged.' },
  ticket: { label: 'Cancel ticket change', effect: 'Denies this change: the ticket stays as it is.' },
  'ticket-work': { label: 'Cancel ticket choice', effect: 'Works on none of these tickets here.' },
  knowledge: proposalCancel('knowledge entry'),
  followup: proposalCancel('followup'),
  move: proposalCancel('move'),
  archive: proposalCancel('archive'),
  'imported-file': proposalCancel('filing'),
  'imported-project': proposalCancel('new project'),
  'job-action': proposalCancel('job change'),
  'run-change': proposalCancel('run change'),
  lesson: proposalCancel('lesson'),
  'agent-proposal': proposalCancel('agent change'),
  'factory-proposal': proposalCancel('workflow change'),
  'factory-change': proposalCancel('factory change'),
};

export const suggestionCancel = (kind: string): CardCancelProps => SUGGESTION_CANCELS[kind] ?? proposalCancel('suggestion');

/** A factory an agent is drafting, or its proposal waiting for approval. */
export const DISCARD_DRAFT: CardCancelProps = { label: 'Cancel draft', effect: 'Discards the draft and ends its agent session. Nothing is saved to the factory.' };
