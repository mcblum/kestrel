// What a design card draws, read from the suggestion alone (designCard.ts; issue 145).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { designButtons, designShows, type DesignResult } from '@kestrel/agent-contract/reviews';
import type { Suggestion } from '@kestrel/agent-contract/core';
import { designCardView } from '../src/designCard.ts';

const result = (over: Partial<DesignResult> = {}): DesignResult => ({
  designerId: 'd1',
  title: 'Checkout',
  agent: 'codex',
  designer: 'Astra',
  model: 'Codex · gpt-6.2-astra',
  starterId: 's1',
  shots: [
    { name: 'checkout-dark.png', sessionId: 'd1', kind: 'raw', ref: '/w/checkout-dark.png' },
    { name: 'checkout-light.png', sessionId: 'd1', kind: 'raw', ref: '/w/checkout-light.png' },
  ],
  live: null,
  spend: { pass: 6100, total: 18420 },
  ...over,
});

const card = (r: DesignResult, over: Partial<Suggestion> = {}, payload: Record<string, unknown> = {}): Suggestion => ({
  id: 'c1',
  sessionId: 's1',
  kind: 'design',
  title: 'Look at the design: Checkout',
  buttons: designButtons(designShows(r), payload.paused === true),
  state: 'open',
  createdAt: 1,
  ...over,
  payload: { ...r, ...payload },
});

test('an open card: its screens paired light first, each picture fetched by reference, the spend and who drew it', () => {
  const view = designCardView(card(result()))!;
  assert.deepEqual(view.screens, [{ name: 'checkout', key: 'checkout', id: 'checkout#d1', owner: 'd1', variants: [{ label: 'Light', picture: 1 }, { label: 'Dark', picture: 0 }] }]);
  assert.deepEqual(view.pictures.map((p) => [p.sessionId, p.kind, p.name]), [['d1', 'raw', '/w/checkout-dark.png'], ['d1', 'raw', '/w/checkout-light.png']]);
  assert.equal(view.spend, '6,100 tokens this pass, 18,420 in all');
  assert.equal(view.designer, 'Astra');
  assert.equal(view.canApprove, true);
  assert.equal(view.answer, undefined);
});

test('a card that could show nothing offers no Looks right and says why', () => {
  const view = designCardView(card(result({ shots: [], noScreen: 'Worker node 1 has no screen.', machine: 'Worker node 1' })))!;
  assert.equal(view.canApprove, false);
  assert.equal(view.unavailable, 'Worker node 1 has no screen. Open the designer’s session to see it.');
  assert.equal(view.model, 'Codex · gpt-6.2-astra on Worker node 1');
});

test('a live preview is offered to open', () => {
  const view = designCardView(card(result({ shots: [], live: { kind: 'browser', url: 'http://localhost:5173/' } })))!;
  assert.equal(view.previewUrl, 'http://localhost:5173/');
  assert.equal(view.canApprove, true);
});

test('answered, it stays as the record; put away or withdrawn, it is a quiet line', () => {
  assert.deepEqual(designCardView(card(result(), { state: 'answered', answer: 'approve' }))!.answer, { kind: 'approved' });
  assert.deepEqual(designCardView(card(result(), { state: 'answered', answer: 'return' }, { note: 'Calmer.' }))!.answer, { kind: 'returned', note: 'Calmer.' });
  assert.equal(designCardView(card(result(), { state: 'dismissed', answer: 'later' })), null);
  assert.equal(designCardView(card(result(), { state: 'expired' })), null);
});

test('paused: how many times it was sent back', () => {
  const view = designCardView(card(result(), {}, { paused: true, passes: 3 }))!;
  assert.equal(view.paused, true);
  assert.equal(view.passes, 3);
  assert.equal(view.canApprove, false);
});
