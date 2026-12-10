import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mirroredCardKey, mirroredCards, shownMirroredCards } from '@kestrel/server/open-cards';

const sessions = [
  { id: 'parent', openCards: { suggestions: [{ id: 'signoff', about: 'child' }] } },
  { id: 'child', openCards: { suggestions: [{ id: 'tag' }], next: 'prompt', todos: 'tasks' } },
  { id: 'unrelated', openCards: { next: 'outside' } },
];

test('a parent can reopen its remembered child card, with the correct session as action target', () => {
  const cards = mirroredCards('parent', sessions, new Set(['child']));
  const next = cards.find(card => card.kind === 'next')!;
  assert.deepEqual(shownMirroredCards(cards, new Set(), mirroredCardKey(next)).selected,
    { holder: 'child', owner: 'child', kind: 'next', id: 'prompt' });
  assert.equal(cards.some(card => card.holder === 'unrelated'), false);
});

test('sign-off mirrors to its child but actions still route to the holding session', () => {
  const cards = mirroredCards('child', sessions, new Set());
  assert.deepEqual(cards, [{ holder: 'parent', owner: 'child', kind: 'suggestion', id: 'signoff' }]);
  assert.equal(shownMirroredCards(cards, new Set(['signoff']), mirroredCardKey(cards[0]!)).selected, undefined);
});

test('when the chosen suggestion is dismissed, the next visible card takes its place', () => {
  const cards = mirroredCards('parent', sessions, new Set(['child']));
  const selection = shownMirroredCards(cards, new Set(['tag']), mirroredCardKey(cards[0]!));
  assert.equal(selection.selected?.kind, 'next');
  assert.deepEqual(selection.visible.map(card => card.kind), ['next', 'todos']);
});
