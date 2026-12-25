// The cards the feed's tests post about: a design, a gate and a review's findings, each as its session holds it.
import type { ChatMessage, SessionView, Suggestion } from '@kestrel/agent-contract/core';
import { designButtons, passDrawings, type DesignShot, type RoundFindings } from '@kestrel/agent-contract/reviews';
import { asked, now, said, session } from './feed-dom.ts';

export const TITLE = 'Look at the design: Cart';
export const shot = (name: string): DesignShot => ({ name: `${name}.png`, sessionId: 'drawer', kind: 'raw', ref: `/x/${name}.png` });
export function design(id: string, names: readonly string[] = ['cart-light', 'cart-dark']): Suggestion {
  const shots = names.map(shot);
  const { drawings, pass } = passDrawings(shots, null);
  return { id, sessionId: 'lead', about: 'drawer', kind: 'design', title: TITLE, reason: 'For “Cart”.', state: 'open', buttons: designButtons('screenshots'), createdAt: now,
    payload: { designerId: 'drawer', title: 'Cart', agent: 'codex', designer: 'Design', model: 'Codex', starterId: 'lead', live: null, draft: 'lead.drawer.1', shots, drawings, pass } } as unknown as Suggestion;
}
export const holds = (card: Suggestion): ChatMessage[] => [asked, said(`m-${card.id}`, { suggestion: card })];
export const holder = (card: Suggestion, patch: Partial<SessionView> = {}): SessionView =>
  session('lead', 'Checkout', { openCards: { suggestions: [{ id: card.id, kind: card.kind, ...(card.about ? { about: card.about } : {}) }] }, ...patch } as Partial<SessionView>);


export const ENDED = 'The review ended with findings open';
export const round: RoundFindings = { reviewer: 'Reviewer', reviewerId: 'rev', at: 'v', round: 1, rounds: 1, verdict: 'findings', final: true, summary: 'The total can differ from the receipt.', earlier: [],
  findings: [{ id: 'f1', since: 1, priority: 'high', blocking: true, brief: 'The total is read twice.', detail: 'It is read again after payment.', refs: [] }] } as unknown as RoundFindings;
export const reviewed = session('lead', 'Checkout', { state: 'attention', note: 'Needs you · Review findings', openCards: { reviews: [{ reviewerId: 'rev', cardId: 'r1', endMark: 'e1' }] } } as unknown as Partial<SessionView>);
export const ending = said('e1', { reviewEnd: { reviewer: 'Reviewer', reviewerId: 'rev', rounds: 1, state: 'open', card: 'r1' } } as unknown as Partial<ChatMessage>);

export const gate: Suggestion = { id: 'g1', sessionId: 'lead', kind: 'factory-gate', title: 'Publish the notice?', reason: 'Notice · Approve', state: 'open', createdAt: now, dismiss: 'decline',
  payload: { runId: 'run', stage: 'approve', stageName: 'Approve', workflow: 'Notice', title: 'Fares', question: 'Publish the notice?', choices: [{ stage: 'end', when: 'Publish' }] },
  buttons: [{ id: 'to:end', label: 'Publish', primary: true }] } as unknown as Suggestion;

/** A check of finished work with one claim that failed; its screenshot is still on its way. */
export const verify: Suggestion = { id: 'v1', sessionId: 'lead', about: 'qa', kind: 'verify', title: 'One claim failed', state: 'open', createdAt: now, dismiss: 'decline',
  reason: 'For “Try the cart”, a session this one started. 0 work · 1 fail · 0 could not try. Tried by Quality check, 18,400 tokens. The total is right until a reload.',
  payload: { verifierId: 'qa', title: 'Try the cart', agent: 'claude', verifier: 'Quality check', authorId: 'lead', authorTitle: 'Checkout', starterId: 'lead', limit: 3,
    rounds: [{ round: 1, tokens: 18_400, at: now, summary: 'The total is right until a reload.', claims: [{ claim: 'The total stays after a reload', result: 'fails', note: 'It was zero again.', shots: [shot('total')] }] }] },
  buttons: [{ id: 'open', label: 'Open QA session' }, { id: 'accept', label: 'Accept as is' }, { id: 'send', label: 'Send failure to builder', primary: true }] } as unknown as Suggestion;
