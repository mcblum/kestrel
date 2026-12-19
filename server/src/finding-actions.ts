// What the user does to one finding on a card in a conversation (2026-11-24): answer the reviewer's
// question about it, ask the session to fix it, dismiss it or take it back. Both reviews' cards go
// through here (shared/findings.ts is the one shape): a pull-request review's card (`review`) and a
// rounds review's (`roundFindings`). Nothing here blocks or waits: the card never stops the
// conversation, and a finding can be acted on at any time, a sidebar about it open or not.
//
// What is sent goes to the session the card is in, as the user's own message (the user clicked it):
// the reviewing agent for a pull-request review, the author for a rounds review. A pull-request
// review's findings are edited and dismissed on the card's own draft before posting
// (review-requests/reply.ts), so only answering goes through here for it.
//
// Asking for several of a rounds card's findings to be fixed is one message naming them all (Matt, 2026-11-29),
// worded as the review-end card's (`fixAllMessage`): `fix`, from the round card at the desk and a phone's
// `findings.act` with `findingIds` alike. One finding asked for alone is the same message for one.
import type { ChatMessage } from '@kestrel/agent-contract/model';
import { ANSWER_MAX, numberedFindings, type Finding } from '@kestrel/agent-contract/shared/findings';
import { answerMessage, fixAllMessage, reviewEndsOf, type RoundFindings, type EarlierFinding } from '@kestrel/agent-contract/shared/round-findings';
import type { TranscriptAction } from './transcript.ts';
import { Refused } from './workspace.ts';

type Card = Extract<TranscriptAction, { type: 'card' }>;

import { FINDING_ACTIONS, type FindingAction } from '@kestrel/agent-contract/shared/findings';

export { FINDING_ACTIONS, type FindingAction };
export const isFindingAction = (v: unknown): v is FindingAction => FINDING_ACTIONS.includes(v as FindingAction);

export interface FindingActionsHost {
  /** The messages of a session's conversation, as they are now. */
  messages(sessionId: string): readonly ChatMessage[];
  showCard(sessionId: string, card: Card): void;
  persist?(sessionId: string): Promise<void>;
  roundCard?(sessionId: string, cardId: string): import('@kestrel/agent-contract/shared/open-cards').ReviewCards[string] | undefined;
  /**
   * Send a message to the session as the user's own. `fix`: it asks for findings of a review to be fixed, a step
   * of that review and not the user taking the session back, so Autopilot stays on, as for the review-end card's
   * fix (review-end.ts). Throws `Refused` with the reason.
   */
  /** `fixIds`: of `findingIds`, those explicitly asked to be fixed (a submission may also answer or comment on others). */
  send(sessionId: string, text: string, fix?: boolean, findingIds?: string[], feedback?: string, fixIds?: string[]): Promise<unknown>;
  /** A rounds card's findings changed: a review-end card about it may have nothing left to decide (review-end.ts `findingsChanged`). */
  findingsChanged?(sessionId: string, cardId: string): Promise<void>;
  /** A bulk submission settles its own ending even when some findings were passed over. */
  submitted?(sessionId: string, endId: string): Promise<void>;
}

/** A card with findings, and how to put it back with changed findings. */
interface FindingsCard {
  id: string;
  findings: readonly Finding[];
  kind: 'review' | 'rounds';
  earlier?: EarlierFinding[];
  reviewer: string;
  submitted?: RoundFindings['submitted'];
  with(findings: Finding[], submitted?: RoundFindings['submitted']): Card;
}

function cardOf(message: Pick<ChatMessage, 'id' | 'at' | 'review' | 'roundFindings'> | undefined): FindingsCard | null {
  const id = message?.id;
  if (!id) return null;
  if (message.review) {
    const review = message.review;
    return { id, findings: review.findings ?? [], kind: 'review', reviewer: 'the reviewer', with: (findings) => ({ type: 'card', id, review: { ...review, findings }, ...(message.at !== undefined ? { at: message.at } : {}) }) };
  }
  if (message.roundFindings) {
    const round = message.roundFindings;
    return { id, findings: round.findings, kind: 'rounds', reviewer: round.reviewer, earlier: round.earlier, submitted: round.submitted, with: (findings, submitted = round.submitted) => ({ type: 'card', id, roundFindings: { ...round, findings, submitted }, ...(message.at !== undefined ? { at: message.at } : {}) }) };
  }
  return null;
}

/** The finding a sidebar or an action names, with its number on the card; throws the reason when there is none. */
export function findingOn(messages: readonly ChatMessage[], cardId: string, findingId: string): { finding: Finding; number: number | undefined; kind: 'review' | 'rounds' } {
  const card = cardOf(messages.find((m) => m.id === cardId));
  if (!card) throw new Refused('There is no such review card in this session.');
  const finding = card.findings.find((f) => f.id === findingId);
  if (!finding) throw new Refused('That card has no such finding.');
  return { finding, number: numberedFindings(card.findings, card.kind === 'rounds').numberOf.get(findingId), kind: card.kind };
}

/** A finding without fields left undefined by a merge. */
const clean = (f: Finding): Finding => Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined)) as unknown as Finding;

export class FindingActions {
  /** Findings with a message on its way, so a second click cannot send it twice. */
  private readonly sending = new Set<string>();

  constructor(private readonly host: FindingActionsHost) {}

  /** The card as the conversation holds it now; throws the reason when it is gone. */
  private current(sessionId: string, cardId: string): FindingsCard {
    const card = cardOf(this.host.roundCard?.(sessionId, cardId) ?? this.host.messages(sessionId).find((m) => m.id === cardId));
    if (!card) throw new Refused('There is no such review card in this session.');
    return card;
  }

  /** Write `change` into each named finding of the card as it is now. */
  private mark(sessionId: string, cardId: string, change: (f: Finding) => Finding): void {
    const now = this.current(sessionId, cardId);
    this.host.showCard(sessionId, now.with(now.findings.map(change).map(clean)));
  }

  /**
   * Save what the user decided on the card first, then relay it (2026-12-10): the card is stored with the answer or the
   * fix asked for before any message goes, so an answer outlives a restart or a later round, and a second answer from
   * another window or a phone reads it as given and is refused. When the message cannot go, the card is put back.
   */
  private async markThenSend(sessionId: string, cardId: string, ids: readonly string[], change: (f: Finding) => Finding, send: () => Promise<unknown>, submission?: { comments: Map<string, string>; endId?: string }): Promise<Finding[]> {
    const named = new Set(ids);
    const before = new Map(this.current(sessionId, cardId).findings.filter((f) => named.has(f.id)).map((f) => [f.id, f]));
    this.mark(sessionId, cardId, (f) => {
      if (!named.has(f.id)) return f;
      const next = change(f);
      return { ...next, pendingRelay: { ...(next.answer !== f.answer ? { answer: true } : {}), ...(next.fixAsked !== f.fixAsked ? { fixAsked: true } : {}) } };
    });
    try {
      if (this.host.persist) await this.host.persist(sessionId);
      await send();
    } catch (error) {
      // Only the fields this step wrote go back; anything else done to the finding meanwhile stays.
      this.mark(sessionId, cardId, (f) => {
        const was = before.get(f.id);
        return was ? { ...f, answer: was.answer, fixAsked: was.fixAsked, pendingRelay: undefined } : f;
      });
      if (this.host.persist) await this.host.persist(sessionId);
      throw error;
    }
    const now = this.current(sessionId, cardId);
    const findings = now.findings.map(f => named.has(f.id) ? clean({ ...f, pendingRelay: undefined }) : f);
    if (submission) {
      const comments = { ...now.submitted?.comments };
      for (const [id, text] of submission.comments) comments[id] = [...(comments[id] ?? []), text];
      this.host.showCard(sessionId, now.with(findings, { comments }));
      // Close only the ending we answered. Verification can already have produced another one.
      if (submission.endId && reviewEndsOf(this.host.messages(sessionId), cardId).some(e => e.id === submission.endId)) {
        await this.host.submitted?.(sessionId, submission.endId);
      }
    } else this.host.showCard(sessionId, now.with(findings));
    if (this.host.persist) await this.host.persist(sessionId);
    return this.current(sessionId, cardId).findings.filter((f) => named.has(f.id));
  }

  /**
   * Cancel review (or Done) on a final rounds card that no review-end card decides: the card is marked closed and saved,
   * so it is not raised above the message box again, in this window after a reload, in another or on a phone
   * (`openCardsOf`). Nothing is sent and no finding changes. Closing one already closed changes nothing.
   */
  async close(sessionId: string, cardId: string): Promise<void> {
    const message = this.host.roundCard?.(sessionId, cardId) ?? this.host.messages(sessionId).find((m) => m.id === cardId);
    const round = message?.roundFindings;
    if (!message?.id || !round) throw new Refused('There is no such review card in this session.');
    if (round.closed) return;
    if (reviewEndsOf(this.host.messages(sessionId), cardId).some((e) => e.end.state === 'open')) throw new Refused('This review waits on its decision: cancel the review from its findings card.');
    this.host.showCard(sessionId, { type: 'card', id: message.id, roundFindings: { ...round, closed: true }, ...(message.at !== undefined ? { at: message.at } : {}) });
    if (this.host.persist) await this.host.persist(sessionId);
  }

  /** Do `action` to one finding of a card; resolves with the finding as it now is. Throws `Refused` with the reason. */
  async act(sessionId: string, cardId: string, findingId: string, action: FindingAction, text = ''): Promise<Finding> {
    if (action === 'close') throw new Refused('Close names the card only, with cardId.');
    const card = this.current(sessionId, cardId);
    if (!card.findings.some((f) => f.id === findingId)) throw new Refused('That card has no such finding.');
    if (action === 'answer' || action === 'fix') {
      let done: Finding | undefined;
      await this.once(sessionId, cardId, [findingId], async () => {
        // Read under the guard: an answer or fix given meanwhile is seen here.
        const now = this.current(sessionId, cardId);
        const finding = now.findings.find((f) => f.id === findingId)!;
        const number = numberedFindings(now.findings, now.kind === 'rounds').numberOf.get(findingId);
        [done] = action === 'answer' ? await this.answer(sessionId, now, finding, number, text) : await this.askFix(sessionId, now, finding, number);
      });
      if (card.kind === 'rounds' && action === 'fix') await this.host.findingsChanged?.(sessionId, cardId);
      return done!;
    }
    if (card.kind === 'review') throw new Refused('Change this review\'s findings on the card itself, before posting it.');
    this.mark(sessionId, cardId, (f) => {
      if (f.id !== findingId) return f;
      if (action === 'dismiss') return { ...f, dismissed: true };
      const { dismissed: _dropped, ...kept } = f;
      return kept;
    });
    if (card.kind === 'rounds' && action === 'dismiss') await this.host.findingsChanged?.(sessionId, cardId);
    return this.current(sessionId, cardId).findings.find((f) => f.id === findingId)!;
  }

  private answer(sessionId: string, card: FindingsCard, finding: Finding, number: number | undefined, text: string): Promise<Finding[]> {
    if (!finding.question) throw new Refused('This finding asks no question.');
    if (finding.answer) throw new Refused('This question was answered already.');
    const answer = text.trim();
    if (!answer) throw new Refused('Write an answer first.');
    if (answer.length > ANSWER_MAX) throw new Refused(`An answer can be at most ${ANSWER_MAX} characters.`);
    const message = answerMessage(finding, number, answer);
    return this.markThenSend(sessionId, card.id, [finding.id], (f) => ({ ...f, answer }),
      () => this.host.send(sessionId, message, false, [finding.id], card.kind === 'rounds' ? message : undefined));
  }

  private askFix(sessionId: string, card: FindingsCard, finding: Finding, number: number | undefined): Promise<Finding[]> {
    if (card.kind === 'review') throw new Refused('Change this review\'s findings on the card itself, before posting it.');
    if (finding.dismissed) throw new Refused('This finding was dismissed. Take it back first.');
    if (finding.fixAsked) throw new Refused('A fix was asked for already.');
    return this.markThenSend(sessionId, card.id, [finding.id], (f) => ({ ...f, fixAsked: true }),
      () => this.host.send(sessionId, fixAllMessage([{ finding, number }], card.reviewer, card.earlier), true, [finding.id]));
  }

  /**
   * Ask, in one message, for the rounds card's findings `findingIds` to be fixed; resolves with each named finding as
   * it now is. One already asked for or dismissed is passed over; refused when none is left, or an id is not on the card.
   */
  async fix(sessionId: string, cardId: string, findingIds: readonly string[], answers: Record<string, string> = {}, comments: Record<string, string> = {}): Promise<Finding[]> {
    const card = this.current(sessionId, cardId);
    if (card.kind === 'review') throw new Refused('Change this review\'s findings on the card itself, before posting it.');
    const ids = [...new Set(findingIds)];
    const answered = new Map(Object.entries(answers).map(([id, text]) => [id, text.trim()]));
    const commented = new Map(Object.entries(comments).map(([id, text]) => [id, text.trim()] as const));
    for (const [id, text] of commented) {
      if (!card.findings.some((f) => f.id === id)) throw new Refused('That card has no such finding.');
      if (card.submitted?.comments[id]?.includes(text)) commented.delete(id);
    }
    if (!commented.size && Object.keys(comments).length && !answered.size && !ids.length) throw new Refused('Those comments were sent already.');
    for (const id of answered.keys()) {
      const finding = card.findings.find((f) => f.id === id);
      if (!finding?.question || finding.dismissed || finding.answer) throw new Refused('That question is no longer open.');
    }
    if (ids.length === 0 && !answered.size && !commented.size) throw new Refused('Choose the findings to be fixed first.');
    const named = ids.map((id) => card.findings.find((f) => f.id === id));
    if (named.some((f) => !f)) throw new Refused('That card has no such finding.');
    const { numberOf } = numberedFindings(card.findings, true);
    // In the card's order, so the message numbers them as the card does.
    const asking = numberedFindings(named as Finding[], true).shown.filter((f) => !f.dismissed && !f.fixAsked);
    if (asking.length === 0 && !answered.size && !commented.size) throw new Refused(named.every((f) => f!.fixAsked && !f!.dismissed) ? 'A fix was asked for already for each of those.' : 'Each of those was dismissed or has had a fix asked for already.');
    // Saved, then sent, under one guard (`once`), which the review-end card's fix shares: no other request can read
    // these findings as not asked for or not answered while the message goes, and a restart keeps what was decided.
    let findings: Finding[] = [];
    const withAnswer = (f: Finding) => answered.has(f.id) ? { ...f, answer: answered.get(f.id)! } : f;
    const marked = new Set(asking.map((f) => f.id));
    const touched = [...new Set([...asking.map((f) => f.id), ...answered.keys(), ...commented.keys()])];
    await this.once(sessionId, cardId, touched, async () => {
      const now = this.current(sessionId, cardId);
      for (const id of answered.keys()) if (now.findings.find((f) => f.id === id)?.answer) throw new Refused('That question is no longer open.');
      if (now.findings.some((f) => marked.has(f.id) && f.fixAsked)) throw new Refused('A fix was asked for already.');
      const parts: string[] = [];
      for (const f of card.findings) {
        if (commented.has(f.id)) parts.push(`Comment on ${numberOf.has(f.id) ? "finding " + numberOf.get(f.id) : f.id} ("${f.brief}"):\n${commented.get(f.id)}`);
        if (answered.has(f.id) && !marked.has(f.id)) parts.push(answerMessage(f, numberOf.get(f.id), answered.get(f.id)!));
      }
      // The reviewer sees the full submission. The author gets only the fixes still
      // requested after interpretation, so keep the user's feedback separate.
      const feedback = answered.size || commented.size ? parts.join('\n\n') : undefined;
      if (asking.length) parts.unshift(fixAllMessage(asking.map((f) => ({ finding: withAnswer(f), number: numberOf.get(f.id) })), card.reviewer, card.earlier));
      const endId = reviewEndsOf(this.host.messages(sessionId), cardId).at(-1)?.id;
      await this.markThenSend(sessionId, cardId, [...marked, ...answered.keys()], (f) => (marked.has(f.id) ? { ...withAnswer(f), fixAsked: true } : withAnswer(f)),
        () => this.host.send(sessionId, parts.join('\n\n'), asking.length > 0, touched, feedback, [...marked]), { comments: commented, endId });
      findings = [...this.current(sessionId, cardId).findings];
    });
    return [...new Set([...ids, ...answered.keys(), ...commented.keys()])].flatMap((id) => findings.filter((f) => f.id === id));
  }

  /**
   * `work` once for these findings: refused while a message about any of them is on its way. A finding is known by its
   * session, its card and its own id together, so two reviewers' cards that both number a finding f1 never block or
   * stand in for each other.
   */
  async once(sessionId: string, cardId: string, findingIds: readonly string[], work: () => Promise<unknown>): Promise<void> {
    const keys = findingIds.map((id) => JSON.stringify([sessionId, cardId, id]));
    if (keys.some((key) => this.sending.has(key))) throw new Refused('That is being sent.');
    for (const key of keys) this.sending.add(key);
    try {
      await work();
    } finally {
      for (const key of keys) this.sending.delete(key);
    }
  }
}
