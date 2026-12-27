// What a session waits for the user to answer, by its own records alone: the requests and cards it holds open. What an
// agent only wrote is never read for a question. Pure.
import type { SessionView } from '../core/model.ts';
import { statusOf } from '../core/status.ts';
import { isDecisionKind } from './decision-cards.ts';

export type SessionAsk =
  /** An approval or a question its agent waits on. */
  | { type: 'input'; id: string }
  /** A card that holds work until it is decided (a gate, a design to sign off). */
  | { type: 'card'; id: string; card: string }
  /** The next step its last turn ended with, with replies to pick from. */
  | { type: 'next'; messageId: string }
  /** A review whose result the user decides on. */
  | { type: 'review'; reviewerId: string; cardId?: string }
  /** It says it needs the user, and nothing here says on what: its computer has an older Kestrel, or has not said yet. */
  | { type: 'waiting' };

export type AskingSession = Pick<SessionView, 'state' | 'note'> & Partial<Pick<SessionView, 'request' | 'stopped' | 'pendingInputIds' | 'openCards'>>;

/** Everything a session asks the user now, the ones its agent waits on first. */
export function asksOf(s: AskingSession): SessionAsk[] {
  const status = statusOf(s);
  const asks: SessionAsk[] = [
    ...(s.pendingInputIds ?? []).map((id) => ({ type: 'input' as const, id })),
    ...(s.openCards?.reviews ?? []).map((r) => ({ type: 'review' as const, reviewerId: r.reviewerId, ...(r.cardId ? { cardId: r.cardId } : {}) })),
    ...(s.openCards?.suggestions ?? []).flatMap((c) => (isDecisionKind(c.kind) ? [{ type: 'card' as const, id: c.id, card: c.kind! }] : [])),
    // While its agent works or waits on something else, its last next step is not the question.
    ...(s.openCards?.next && status !== 'working' && status !== 'needs-you' ? [{ type: 'next' as const, messageId: s.openCards.next }] : []),
  ];
  return asks.length || status !== 'needs-you' ? asks : [{ type: 'waiting' }];
}
