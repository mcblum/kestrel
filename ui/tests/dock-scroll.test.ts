// What a card docked above the message box keeps in view as the dock scrolls (src/components/dockScroll.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dockPins } from '../src/components/dockScroll.ts';

test('a card keeps its header and footer while they leave its content half of the room', () => {
  assert.deepEqual(dockPins({ room: 400, band: 37, header: 80, footer: 52 }), { header: 'whole', footer: true });
  assert.deepEqual(dockPins({ room: 264, band: 37, header: 80, footer: 52 }), { header: 'whole', footer: true });
});

test('a title of many lines, or a short dock, keeps only the band with the stoplights', () => {
  assert.deepEqual(dockPins({ room: 400, band: 37, header: 300, footer: 52 }), { header: 'band', footer: true });
  assert.deepEqual(dockPins({ room: 200, band: 37, header: 80, footer: 52 }), { header: 'band', footer: true });
});

test('a footer too tall for the dock scrolls; the stoplights never do', () => {
  assert.deepEqual(dockPins({ room: 400, band: 37, header: 80, footer: 260 }), { header: 'whole', footer: false });
  assert.deepEqual(dockPins({ room: 60, band: 37, header: 80, footer: 52 }), { header: 'band', footer: false });
});
