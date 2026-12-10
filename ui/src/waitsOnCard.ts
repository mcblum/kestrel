import type { SessionView } from '@kestrel/server/model';

/**
 * Whether a session waits on one of its cards, and not on a permission or question it raised: those are answered in
 * the Needs you card itself, which quotes them (blockingCards.tsx).
 */
export const waitsOnCard = (session: Pick<SessionView, 'state' | 'pendingInputIds'> | undefined): boolean =>
  session?.state === 'attention' && !session.pendingInputIds?.length;
