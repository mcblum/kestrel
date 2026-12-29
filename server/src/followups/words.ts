// Fixed sentences that more than one part of followups says or looks for.

/** The note a followup's session sends to check off its item (runs.ts), which delegation takes as that, not as a message. */
export const COMPLETE_ITEM = 'Complete my assigned followup item.';

/** Why an item cannot be started twice (service.ts, claim.ts). */
export const HELD_BY_HAND = 'A session is being started for this item already. Wait for it to open.';
