// What the user does with the card that stays when the review of a session's own work ended with
// findings still open (shared/round-findings.ts `ReviewEnd`, Matt 2026-11-24): ask the author to fix
// the findings they chose, in one message, or carry on. Either way the card leaves the foot of the
// conversation (Matt, 2026-11-30, issue 138: whether or not every finding was chosen); the findings not
// chosen stay on the round's card, and Show the card again (or Undo) brings it back. Dismissing one finding, answering its question and starting a sidebar about
// it are a finding's own actions on its round's card (finding-actions.ts, asides.ts): the card reads
// its findings from there, so there is one copy. Nothing here blocks: findings warn, never block.
import type { ChatMessage, SessionState } from '@kestrel/agent-contract/core';
import { fixAllMessage, isReviewEndNote, openFindings, reviewEndDecided, reviewEndsOf, type ReviewEnd } from '@kestrel/agent-contract/reviews';
import type { TranscriptAction } from './transcript.ts';
import { Refused } from '@kestrel/agent-contract/core';

type Card = Extract<TranscriptAction, { type: 'card' }>;

import { REVIEW_END_ACTIONS, type ReviewEndAction } from '@kestrel/agent-contract/reviews';

export { REVIEW_END_ACTIONS, type ReviewEndAction };
export const isReviewEndAction = (v: unknown): v is ReviewEndAction => REVIEW_END_ACTIONS.includes(v as ReviewEndAction);

export interface ReviewEndHost {
  messages(sessionId: string): readonly ChatMessage[];
  showCard(sessionId: string, card: Card): void;
  persist?(sessionId: string): Promise<void>;
  /** Send a message to the session as the user's own. Throws `Refused` with the reason. */
  send(sessionId: string, text: string, findingIds: string[]): Promise<unknown>;
  /** The session's state and status line now. */
  stateOf(sessionId: string): Promise<{ state: SessionState; note?: string } | null>;
  /** The card no longer needs the user: the session reads as finished. */
  settle(sessionId: string): Promise<void>;
  /** The card closed: the review may be over, and whoever is owed its one report hears (delegation.ts `reviewOver`). */
  closed?(sessionId: string): Promise<void>;
  cancelNext?(sessionId: string, end: ReviewEnd): Promise<void>;
  /**
   * `work` once for these findings, by the guard the round card's own fix uses (finding-actions.ts `once`): a fix asked
   * for from this card and from the round's card at the same moment is sent once, and the other is refused.
   */
  once?(sessionId: string, cardId: string, findingIds: readonly string[], work: () => Promise<unknown>): Promise<void>;
}

export class ReviewEndActions {
  private readonly sending = new Set<string>();

  constructor(private readonly host: ReviewEndHost) {}

  /** Do `action` to the review-end card `cardId`; resolves with the card as it now is. Throws `Refused` with the reason. */
  async act(sessionId: string, cardId: string, action: ReviewEndAction, findingIds: readonly string[] = []): Promise<ReviewEnd> {
    const end = this.endOf(sessionId, cardId);
    if (action === 'fix') return this.fix(sessionId, cardId, end, findingIds);
    if (action === 'cancel') {
      if (end.state !== 'open') return end;
      if (this.sending.has(cardId)) throw new Refused('Findings are being sent. Try again in a moment.');
      this.sending.add(cardId);
      try {
        await this.host.cancelNext?.(sessionId, end);
        const current = this.endOf(sessionId, cardId);
        // The workflow reads the review outcome when this card closes. A cancelled decision needs a retry.
        return current.state === 'closed' ? current : await this.close(sessionId, cardId, {
          ...current, problem: current.problem ?? 'The review was cancelled.',
        });
      } finally {
        this.sending.delete(cardId);
      }
    }
    if (action === 'close') return this.close(sessionId, cardId, end.state === 'open' ? { ...end, continued: true } : end);
    const { continued, ...decision } = end;
    const next: ReviewEnd = { ...decision, state: 'open', reopened: true, ...(end.state === 'closed' ? { restores: (end.restores ?? 0) + 1 } : {}) };
    this.put(sessionId, cardId, next);
    return next;
  }

  /**
   * A finding of the round card `roundCard` changed (a fix asked for on that card, or one dismissed): each open
   * review-end card about it that has nothing left to decide leaves, as Carry on makes it leave (`reviewEndDecided`).
   * A fix asked for from the review-end card itself always closes it (`fix`).
   */
  async findingsChanged(sessionId: string, roundCard: string): Promise<void> {
    const messages = this.host.messages(sessionId);
    for (const { id, end } of reviewEndsOf(messages, roundCard)) if (reviewEndDecided(messages, end)) await this.close(sessionId, id, end);
  }

  /** Internal settlement after submission, cancellation or a merge must not approve other findings. */
  async settleCard(sessionId: string, cardId: string): Promise<void> {
    await this.close(sessionId, cardId, this.endOf(sessionId, cardId));
  }

  /** Carry on: the card leaves the foot of the conversation, and the session no longer needs the user for it. Closing one already closed changes nothing and is not refused. */
  private async close(sessionId: string, cardId: string, end: ReviewEnd): Promise<ReviewEnd> {
    const next: ReviewEnd = { ...end, state: 'closed' };
    // A late attention update can outlive the card. Repeat settlement, but never
    // issue another revision for a decision that was already stored.
    if (end.state !== 'closed') {
      this.put(sessionId, cardId, next);
      await this.host.persist?.(sessionId);
    }
    // Carrying on is the user acting on what they were told to look at: the session no longer needs them for it.
    const now = await this.host.stateOf(sessionId);
    if (now?.state === 'attention' && isReviewEndNote(now.note) &&
        !this.host.messages(sessionId).some(m => m.reviewEnd?.state === 'open')) await this.host.settle(sessionId);
    await this.host.closed?.(sessionId);
    return next;
  }

  private endOf(sessionId: string, cardId: string): ReviewEnd {
    const end = this.host.messages(sessionId).find((m) => m.id === cardId)?.reviewEnd;
    if (!end) throw new Refused('There is no such review card in this session.');
    return end;
  }

  private put(sessionId: string, cardId: string, end: ReviewEnd): void {
    const message = this.host.messages(sessionId).find((m) => m.id === cardId);
    this.host.showCard(sessionId, { type: 'card', id: cardId, reviewEnd: end, ...(message?.at !== undefined ? { at: message.at } : {}) });
  }

  /**
   * One message to the author asking for the chosen findings to be fixed; each is marked on its round's card, and the
   * card leaves as Carry on makes it, whether or not every finding was chosen (Matt, 2026-11-30, issue 138). The
   * session is at work on the fix by then, so it is not settled; whoever is owed the review's report hears when that turn ends.
   */
  private async fix(sessionId: string, cardId: string, end: ReviewEnd, ids: readonly string[]): Promise<ReviewEnd> {
    if (ids.length === 0) throw new Refused('Choose the findings to be fixed first.');
    const messages = this.host.messages(sessionId);
    const { findings, numberOf, earlier } = openFindings(messages, end);
    const chosen = ids.map((id) => findings.find((f) => f.id === id));
    if (chosen.some((f) => !f)) throw new Refused('One of those findings is not open on this card any more: it was dismissed, or the card changed.');
    const asking = chosen.filter((f) => !f!.fixAsked).map((f) => ({ finding: f!, number: numberOf.get(f!.id) }));
    if (asking.length === 0) throw new Refused('A fix was asked for already for each of those.');
    if (this.sending.has(cardId)) throw new Refused('That is being sent.');
    this.sending.add(cardId);
    // Sent and marked under one guard, shared with the round card's own fix (`once`): the same finding is never asked for twice.
    // Marked first, then sent (2026-12-10): a restart or a second window reads the fix as asked for. Put back if it cannot go.
    const marked = new Set(asking.map((a) => a.finding.id));
    const markRound = (asked: 'pending' | 'sent' | 'rollback'): void => {
      const round = end.card ? this.host.messages(sessionId).find((m) => m.id === end.card) : undefined;
      if (!round?.roundFindings || !end.card) return;
      const roundFindings = { ...round.roundFindings, findings: round.roundFindings.findings.map((f) => {
        if (!marked.has(f.id)) return f;
        if (asked === 'pending') return { ...f, fixAsked: true as const, pendingRelay: { fixAsked: true as const } };
        const { fixAsked, pendingRelay: _pending, ...rest } = f;
        return asked === 'sent' ? { ...rest, fixAsked } : rest;
      }) };
      this.host.showCard(sessionId, { type: 'card', id: end.card, roundFindings, ...(round.at !== undefined ? { at: round.at } : {}) });
    };
    const sendAndMark = async (): Promise<void> => {
      const round = end.card ? this.host.messages(sessionId).find((m) => m.id === end.card)?.roundFindings : undefined;
      if (round?.findings.some((f) => marked.has(f.id) && f.fixAsked)) throw new Refused('A fix was asked for already.');
      markRound('pending');
      try {
        if (this.host.persist) await this.host.persist(sessionId);
        await this.host.send(sessionId, fixAllMessage(asking, end.reviewer, earlier), asking.map((a) => a.finding.id));
      } catch (error) {
        markRound('rollback');
        if (this.host.persist) await this.host.persist(sessionId);
        throw error;
      }
      markRound('sent');
      if (this.host.persist) await this.host.persist(sessionId);
    };
    try {
      if (this.host.once) await this.host.once(sessionId, end.card ?? cardId, asking.map((a) => a.finding.id), sendAndMark);
      else await sendAndMark();
    } finally {
      this.sending.delete(cardId);
    }
    // Read again: the card may have changed while the message went (closed meanwhile is not refused).
    return this.close(sessionId, cardId, this.endOf(sessionId, cardId));
  }
}
