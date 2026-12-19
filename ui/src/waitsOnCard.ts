import type { SessionView } from '@kestrel/agent-contract/model';

/**
 * Whether a session can be covered by another blocking card (blockingCards.tsx).
 * Pending permissions and questions have their own traced cards in ComposerFoot.
 */
export const waitsOnCard = (session: Pick<SessionView, 'state' | 'pendingInputIds'> | undefined): boolean =>
  session?.state === 'attention' && !session.pendingInputIds?.length;
