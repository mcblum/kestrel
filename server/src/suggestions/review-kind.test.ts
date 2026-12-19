// A review offer the user cancelled is not raised again for the same work (design/card-cancel/, 2026-12-18).
import { describe, expect, it } from 'vitest';
import { declinedOffer, REVIEW_KIND } from './review-kind.ts';
import type { ChatMessage } from '@kestrel/agent-contract/model';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';

const offer = (state: Suggestion['state'], payload: Record<string, unknown> = {}): ChatMessage => ({
  id: `o-${state}`, author: 'agent', time: '', text: '',
  suggestion: { id: `s-${state}`, sessionId: 's', kind: REVIEW_KIND, title: 'Review?', payload, buttons: [], state, createdAt: 1 },
});
const you = (): ChatMessage => ({ author: 'you', time: '', text: 'Please review it now.' });

describe('declinedOffer', () => {
  it('holds back a pull request whose offer the user cancelled, whatever was said since', () => {
    const cancelled = offer('dismissed', { host: 'github', number: 7 });
    expect(declinedOffer([cancelled], { host: 'github', number: 7 })).toContain('cancelled the review of this pull request');
    expect(declinedOffer([cancelled, you()], { host: 'github', number: 7 })).toContain('Do not offer it again');
  });

  it('lets another pull request be offered', () => {
    expect(declinedOffer([offer('dismissed', { host: 'github', number: 7 })], { host: 'github', number: 8 })).toBeNull();
    expect(declinedOffer([offer('dismissed', { host: 'github', number: 7 })], { host: 'gitlab', number: 7 })).toBeNull();
  });

  it('holds back work with no request until the user writes again', () => {
    expect(declinedOffer([offer('dismissed')], null)).toContain('has not asked for one since');
    expect(declinedOffer([offer('dismissed'), you()], null)).toBeNull();
  });

  it('never holds back for an offer that was answered, withdrawn or is still open', () => {
    expect(declinedOffer([offer('answered', { host: 'github', number: 7 })], { host: 'github', number: 7 })).toBeNull();
    expect(declinedOffer([offer('expired')], null)).toBeNull();
    expect(declinedOffer([], null)).toBeNull();
  });
});
