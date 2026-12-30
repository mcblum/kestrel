// Where work in a followup's plan can go from its page, by arrow key, by name and by drop, and the words between boxes.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Followup, FollowupPlan, PlanBox } from '@kestrel/agent-contract/core';
import { ANOTHER_TRACK, boxesOf, changePlan, layoutOf, type PlanFacts, type PlanLayout } from '@kestrel/factories';
import { boxPlaces, bridgesOf, chosenItems, itemPlaces, keyMove, laterItems, moveInto, moveToTrack, placeWords, startWords, waitsOf, type Move, type Moving } from '../src/followups/plan/moves.ts';

const box = (id: string, track: string, at: number, more: Partial<PlanBox> = {}): PlanBox => ({ id, track, at, name: `Box ${id}`, by: 'session', project: null, ...more });
const list: Followup = { title: 'Release', items: ['a', 'b', 'c', 'd', 'e'].map((key) => ({ key, text: `Do ${key}`, checked: false })) };
const facts: PlanFacts = { now: 1, sessionOf: () => null };
const plan = (more: Partial<FollowupPlan> = {}): FollowupPlan => ({
  state: 'ready', at: 0, tracks: { t1: 0, t2: 1 }, boxes: { one: box('one', 't1', 0), two: box('two', 't1', 1), three: box('three', 't2', 0) },
  places: { a: { box: 'one', at: 0 }, b: { box: 'one', at: 1 }, c: { box: 'two', at: 0 }, d: { box: 'three', at: 0 }, e: { box: 'three', at: 1 } },
  picks: { a: 'on', b: 'on', c: 'on', d: 'on', e: 'off' }, needs: { c: [{ key: 'a', why: 'Uses its result' }, { key: 'd', why: 'Checks it too' }] }, dates: {}, work: {}, ...more,
});
const layout = (p = plan()): PlanLayout => layoutOf(p, list, facts);
let minted = 0;
const after = (p: FollowupPlan, move: Move | null): string => {
  assert.ok(move, 'the move is offered');
  const next = layoutOf(changePlan(p, list, move, { ...facts, mint: () => `m${++minted}` }), list, facts);
  return next.tracks.map((t) => t.boxes.map((b) => b.items.map((i) => i.key).join('')).join(' ')).join(' | ');
};
const press = (moving: Moving, key: Parameters<typeof keyMove>[2], p = plan()) => keyMove(layout(p), moving, key);

test('arrow keys take a box up and down its track and to the track beside, and past the last to a new one', () => {
  assert.equal(after(plan(), press({ box: 'one' }, 'ArrowDown')), 'c ab | de');
  assert.equal(after(plan(), press({ box: 'two' }, 'ArrowUp')), 'c ab | de');
  assert.equal(after(plan(), press({ box: 'one' }, 'ArrowRight')), 'c | ab de');
  assert.equal(after(plan(), press({ box: 'two' }, 'ArrowRight')), 'ab | de c');
  assert.equal(press({ box: 'one' }, 'ArrowUp'), null);
  assert.equal(press({ box: 'one' }, 'ArrowLeft'), null);
  // Alone in the last track, a new track would be the same place.
  assert.equal(press({ box: 'three' }, 'ArrowRight'), null);
});

test('arrow keys take an item through its box, into the next one, and out to a box of its own', () => {
  assert.equal(after(plan(), press({ item: 'a' }, 'ArrowDown')), 'ba c | de');
  assert.equal(after(plan(), press({ item: 'b' }, 'ArrowUp')), 'ba c | de');
  assert.equal(after(plan(), press({ item: 'b' }, 'ArrowDown')), 'a bc | de');
  assert.equal(after(plan(), press({ item: 'c' }, 'ArrowUp')), 'abc | de');
  assert.equal(after(plan(), press({ item: 'e' }, 'ArrowDown')), 'ab c | d e');
  assert.equal(after(plan(), press({ item: 'e' }, 'ArrowRight')), 'ab c | d | e');
  assert.equal(after(plan(), press({ item: 'd' }, 'ArrowLeft')), 'd ab c | e');
});

test('two steps of one item change places by arrow key, and a step of one item is named by it', () => {
  const p = plan({ places: { a: { box: 'one', at: 0 }, c: { box: 'two', at: 0 }, d: { box: 'three', at: 0 }, e: { box: 'three', at: 1 }, b: { box: 'three', at: 2 } }, needs: {} });
  assert.equal(after(p, press({ item: 'a' }, 'ArrowDown', p)), 'c a | deb');
  assert.equal(after(p, press({ item: 'c' }, 'ArrowUp', p)), 'c a | deb');
  assert.equal(after(p, press({ item: 'a' }, 'ArrowRight', p)), 'c | a deb');
  const l = layout(p);
  assert.deepEqual(bridgesOf(l, l.tracks[0]!, boxesOf(l)[1]!), [{ text: 'After #1', more: 'Do a' }]);
  assert.equal(placeWords(l, { item: 'c' }), 'Do c, Track 1, step 2 of 2');
});

test('started work stays, nothing goes before or into it, and what was left of it can still move out', () => {
  const p = plan({ work: { one: [{ id: 's1', kind: 'session', items: ['a'], at: 1, state: 'started' }] } });
  assert.equal(press({ box: 'one' }, 'ArrowDown', p), null);
  assert.equal(press({ item: 'a' }, 'ArrowDown', p), null);
  assert.equal(press({ box: 'two' }, 'ArrowUp', p), null);
  assert.equal(moveInto(layout(p), { item: 'c' }, 'one'), null);
  assert.equal(moveToTrack(layout(p), { box: 'three' }, 't1', 'one'), null);
  assert.equal(after(p, press({ item: 'b' }, 'ArrowDown', p)), 'a bc | de');
  // Beside a started box it goes after it, before what has not started.
  assert.deepEqual(press({ box: 'three' }, 'ArrowLeft', p), moveToTrack(layout(p), { box: 'three' }, 't1', 'two'));
});

test('every place a box or an item can be given by name works, and says which one it is in now', () => {
  const places = boxPlaces(layout(), boxesOf(layout())[0]!);
  assert.deepEqual(places.map((p) => [p.label, p.move === null]), [['Track 1 · Step 1', true], ['Track 1 · Step 2', false], ['Track 2 · Step 1', false], ['Track 2 · Step 2', false], ['A new track', false]]);
  assert.equal(after(plan(), places[1]!.move), 'c ab | de');
  assert.equal(after(plan(), places[4]!.move), 'c | de | ab');
  const own = itemPlaces(layout(), 'a');
  assert.deepEqual(own.map((p) => p.label), ['With #3 Do c', 'With “Box three”', 'On its own, last in Track 1', 'On its own, last in Track 2', 'On its own, in a new track']);
  assert.equal(after(plan(), own[0]!.move), 'b ca | de');
});

test('a drop where it already is changes nothing', () => {
  assert.equal(moveInto(layout(), { item: 'a' }, 'one', 'a'), null);
  assert.equal(moveInto(layout(), { item: 'a' }, 'one', 'b'), null);
  assert.equal(moveInto(layout(), { item: 'b' }, 'one'), null);
  assert.equal(moveToTrack(layout(), { box: 'one' }, 't1', 'one'), null);
  assert.equal(moveToTrack(layout(), { box: 'one' }, 't1', 'two'), null);
  assert.equal(moveToTrack(layout(), { box: 'three' }, ANOTHER_TRACK), null);
  // Alone in its box, an item is its box.
  assert.equal(moveToTrack(layout(), { item: 'c' }, 't1'), null);
});

test('the lines over a box give the review’s reason, and waits in other tracks are not lost', () => {
  const l = layout();
  const two = boxesOf(l)[1]!;
  assert.deepEqual(bridgesOf(l, l.tracks[0]!, two).map((b) => b.text), ['Uses its result', 'Waits for #4 in Track 2']);
  assert.deepEqual(waitsOf(l, two).map((w) => [w.on.key, w.why]), [['a', 'Uses its result'], ['d', 'Checks it too']]);
  const plain = layout(plan({ needs: {} }));
  assert.deepEqual(bridgesOf(plain, plain.tracks[0]!, boxesOf(plain)[1]!).map((b) => b.text), ['After “Box one”']);
  const free = layout(plan({ needs: {}, boxes: { ...plan().boxes, two: box('two', 't1', 1, { skip: ['a', 'b'] }) } }));
  assert.deepEqual(bridgesOf(free, free.tracks[0]!, boxesOf(free)[1]!).map((b) => b.text), ['Does not wait for “Box one”']);
});

test('the summary counts what would start, what is the user’s and what stays for later', () => {
  const p = plan({ boxes: { one: box('one', 't1', 0), two: box('two', 't1', 1, { by: 'you' }), three: box('three', 't2', 0, { by: 'factory', factory: 'f' }) } });
  assert.equal(startWords(layout(p)), 'On confirmation, Kestrel starts 1 session and 1 factory request, each in its turn. 1 item for you. 1 saved for later.');
  assert.deepEqual(chosenItems(layout(p)).map((i) => i.key), ['a', 'b', 'c', 'd']);
  assert.deepEqual(laterItems(layout(p)).map((i) => i.key), ['e']);
  assert.equal(placeWords(layout(), { item: 'b' }), 'Do b, in Box one, Track 1, item 2 of 2');
});
