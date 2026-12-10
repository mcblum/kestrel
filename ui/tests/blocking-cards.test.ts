// Which waiting sessions the Needs you card leaves to the card already on screen (src/blockingCards.tsx).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { waitsOnCard } from '../src/waitsOnCard.ts';

test('a session needing the user with nothing of its own asked waits on one of its cards', () => {
  assert.equal(waitsOnCard({ state: 'attention' }), true);
  assert.equal(waitsOnCard({ state: 'attention', pendingInputIds: [] }), true);
});

test('a session that asked something itself, is working or finished, or is not there, does not', () => {
  assert.equal(waitsOnCard({ state: 'attention', pendingInputIds: ['ask-1'] }), false);
  assert.equal(waitsOnCard({ state: 'running' }), false);
  assert.equal(waitsOnCard({ state: 'done' }), false);
  assert.equal(waitsOnCard(undefined), false);
});
