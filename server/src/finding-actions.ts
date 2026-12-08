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
import type { ChatMessage } from './model.ts';
import { ANSWER_MAX, numberedFindings, type Finding } from './shared/findings.ts';
import { answerMessage, fixAllMessage, type EarlierFinding } from './shared/round-findings.ts';
import type { TranscriptAction } from './transcript.ts';
import { Refused } from './workspace.ts';

type Card = Extract<TranscriptAction, { type: 'card' }>;

import { FINDING_ACTIONS, type FindingAction } from './shared/findings.ts';

export { FINDING_ACTIONS, type FindingAction };
export const isFindingAction = (v: unknown): v is FindingAction => FINDING_ACTIONS.includes(v as FindingAction);

export interface FindingActionsHost {
  /** The messages of a session's conversation, as they are now. */
  messages(sessionId: string): readonly ChatMessage[];
  showCard(sessionId: string, card: Card): void;
  /**
   * Send a message to the session as the user's own. `fix`: it asks for findings of a review to be fixed, a step
   * of that review and not the user taking the session back, so Autopilot stays on, as for the review-end card's
   * fix (review-end.ts). Throws `Refused` with the reason.
   */
  send(sessionId: string, text: string, fix?: boolean, findingIds?: string[], feedback?: boolean): Promise<unknown>;
  /** A rounds card's findings changed: a review-end card about it may have nothing left to decide (review-end.ts `findingsChanged`). */
  findingsChanged?(sessionId: string, cardId: string): Promise<void>;
}

/** A card with findings, and how to put it back with changed findings. */
interface FindingsCard {
  id: string;
  findings: readonly Finding[];
  kind: 'review' | 'rounds';
  earlier?: EarlierFinding[];
  reviewer: string;
  with(findings: Finding[]): Card;
}

function cardOf(message: ChatMessage | undefined): FindingsCard | null {
  const id = message?.id;
  if (!id) return null;
  if (message.review) {
    const review = message.review;
    return { id, findings: review.findings ?? [], kind: 'review', reviewer: 'the reviewer', with: (findings) => ({ type: 'card', id, review: { ...review, findings }, ...(message.at !== undefined ? { at: message.at } : {}) }) };
  }
  if (message.roundFindings) {
    const round = message.roundFindings;
    return { id, findings: round.findings, kind: 'rounds', reviewer: round.reviewer, earlier: round.earlier, with: (findings) => ({ type: 'card', id, roundFindings: { ...round, findings }, ...(message.at !== undefined ? { at: message.at } : {}) }) };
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

  /** Do `action` to one finding of a card; resolves with the finding as it now is. Throws `Refused` with the reason. */
  async act(sessionId: string, cardId: string, findingId: string, action: FindingAction, text = ''): Promise<Finding> {
    const card = cardOf(this.host.messages(sessionId).find((m) => m.id === cardId));
    if (!card) throw new Refused('There is no such review card in this session.');
    const finding = card.findings.find((f) => f.id === findingId);
    if (!finding) throw new Refused('That card has no such finding.');
    const number = numberedFindings(card.findings, card.kind === 'rounds').numberOf.get(findingId);
    const next = await this.changed(sessionId, card, finding, number, action, text);
    // Read again after sending: the card may have changed while the message went.
    const now = cardOf(this.host.messages(sessionId).find((m) => m.id === cardId)) ?? card;
    this.host.showCard(sessionId, now.with(now.findings.map((f) => (f.id === findingId ? { ...f, ...next, ...(action === 'restore' ? { dismissed: undefined } : {}) } : f)).map(clean)));
    if (now.kind === 'rounds' && (action === 'fix' || action === 'dismiss')) await this.host.findingsChanged?.(sessionId, cardId);
    return next;
  }

  private async changed(sessionId: string, card: FindingsCard, finding: Finding, number: number | undefined, action: FindingAction, text: string): Promise<Finding> {
    if (action === 'answer') {
      if (!finding.question) throw new Refused('This finding asks no question.');
      if (finding.answer) throw new Refused('This question was answered already.');
      const answer = text.trim();
      if (!answer) throw new Refused('Write an answer first.');
      if (answer.length > ANSWER_MAX) throw new Refused(`An answer can be at most ${ANSWER_MAX} characters.`);
      await this.once(sessionId, [finding.id], () => this.host.send(sessionId, answerMessage(finding, number, answer), false, [finding.id], card.kind === 'rounds'));
      return { ...finding, answer };
    }
    if (card.kind === 'review') throw new Refused('Change this review\'s findings on the card itself, before posting it.');
    if (action === 'fix') {
      if (finding.dismissed) throw new Refused('This finding was dismissed. Take it back first.');
      if (finding.fixAsked) throw new Refused('A fix was asked for already.');
      await this.once(sessionId, [finding.id], async () => {
        await this.host.send(sessionId, fixAllMessage([{ finding, number }], card.reviewer, card.earlier), true, [finding.id]);
        // Marked under the same guard, so no other request reads it as not asked for meanwhile (`act` writes it again, the same).
        const now = cardOf(this.host.messages(sessionId).find((m) => m.id === card.id));
        if (now) this.host.showCard(sessionId, now.with(now.findings.map((f) => (f.id === finding.id ? { ...f, fixAsked: true } : f))));
      });
      return { ...finding, fixAsked: true };
    }
    if (action === 'dismiss') return { ...finding, dismissed: true };
    const { dismissed: _dropped, ...kept } = finding;
    return kept;
  }

  /**
   * Ask, in one message, for the rounds card's findings `findingIds` to be fixed; resolves with each named finding as
   * it now is. One already asked for or dismissed is passed over; refused when none is left, or an id is not on the card.
   */
  async fix(sessionId: string, cardId: string, findingIds: readonly string[], answers: Record<string, string> = {}, comments: Record<string, string> = {}): Promise<Finding[]> {
    const card = cardOf(this.host.messages(sessionId).find((m) => m.id === cardId));
    if (!card) throw new Refused('There is no such review card in this session.');
    if (card.kind === 'review') throw new Refused('Change this review\'s findings on the card itself, before posting it.');
    const ids = [...new Set(findingIds)];
    const answered = new Map(Object.entries(answers).map(([id, text]) => [id, text.trim()]));
    const commented = new Map(Object.entries(comments).map(([id, text]) => [id, text.trim()]));
    for (const id of commented.keys()) {
      if (!card.findings.some((f) => f.id === id)) throw new Refused('That card has no such finding.');
    }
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
    // Sent and marked under one guard (`once`), which the review-end card's fix shares: no other request can read
    // these findings as not asked for between the message going and the card saying so.
    let findings: Finding[] = [];
    const withAnswer = (f: Finding) => answered.has(f.id) ? { ...f, answer: answered.get(f.id)! } : f;
    await this.once(sessionId, [...answered.keys(), ...commented.keys(), ...asking.map((f) => f.id)], async () => {
      const parts: string[] = [];
      if (asking.length) parts.push(fixAllMessage(asking.map((f) => ({ finding: withAnswer(f), number: numberOf.get(f.id) })), card.reviewer, card.earlier));
      for (const f of card.findings) {
        if (commented.has(f.id)) parts.push(`Comment on ${numberOf.has(f.id) ? "finding " + numberOf.get(f.id) : f.id} ("${f.brief}"):\n${commented.get(f.id)}`);
        if (answered.has(f.id) && !asking.includes(f)) parts.push(answerMessage(f, numberOf.get(f.id), answered.get(f.id)!));
      }
      await this.host.send(sessionId, parts.join('\n\n'), asking.length > 0, [...new Set([...asking.map((f) => f.id), ...answered.keys(), ...commented.keys()])], !!(answered.size || commented.size));
      // Read again after sending: the card may have changed while the message went.
      const now = cardOf(this.host.messages(sessionId).find((m) => m.id === cardId)) ?? card;
      const marked = new Set(asking.map((f) => f.id));
      findings = now.findings.map((f) => (marked.has(f.id) ? { ...withAnswer(f), fixAsked: true } : withAnswer(f)));
      this.host.showCard(sessionId, now.with(findings));
    });
    await this.host.findingsChanged?.(sessionId, cardId);
    return [...new Set([...ids, ...answered.keys(), ...commented.keys()])].flatMap((id) => findings.filter((f) => f.id === id));
  }

  /** `work` once for these findings: refused while a message about any of them is on its way. */
  async once(sessionId: string, findingIds: readonly string[], work: () => Promise<unknown>): Promise<void> {
    const keys = findingIds.map((id) => `${sessionId}:${id}`);
    if (keys.some((key) => this.sending.has(key))) throw new Refused('That is being sent.');
    for (const key of keys) this.sending.add(key);
    try {
      await work();
    } finally {
      for (const key of keys) this.sending.delete(key);
    }
  }
}
