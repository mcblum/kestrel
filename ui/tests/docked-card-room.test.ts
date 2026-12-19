// The room a card docked above the message box has (src/dockedCardRoom.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dockedCardRoom } from '../src/dockedCardRoom.ts';

test('the room is the dock’s most less the message box and the other cards, whatever the card’s own height', () => {
  // A dock of 700 that may be 840: the box above the message box is 600 high and holds the card (500) and 100 else.
  const fits = dockedCardRoom({ most: 840, dock: 700, aboveClient: 600, aboveScroll: 600, card: 500 });
  assert.equal(fits, 840 - 100 - 100);
  // Taller than the dock allows, the box scrolls: what else it holds is the same, so the room is too.
  assert.equal(dockedCardRoom({ most: 840, dock: 840, aboveClient: 740, aboveScroll: 1100, card: 1000 }), fits);
});

test('the room is never negative', () => {
  assert.equal(dockedCardRoom({ most: 100, dock: 300, aboveClient: 50, aboveScroll: 400, card: 10 }), 0);
});
