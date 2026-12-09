import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changeListingSelection, isSelectionSurface, selectionRange, updateSelection } from '../src/selection.ts';

test('Shift-click adds an inclusive range in displayed order, in either direction', () => {
  const shown = ['d', 'a', 'c', 'b'];
  assert.deepEqual(selectionRange(shown, 'a', 'b'), ['a', 'c', 'b']);
  assert.deepEqual(selectionRange(shown, 'b', 'a'), ['a', 'c', 'b']);
  assert.deepEqual([...updateSelection(new Set(['d']), selectionRange(shown, 'b', 'a'), true)], shown);
});

test('Shift-click after filtering out the anchor selects only the clicked row', () => {
  assert.deepEqual(selectionRange(['a', 'c'], 'b', 'c'), ['c']);
  assert.deepEqual(selectionRange(['a', 'c'], null, 'a'), ['a']);
});

test('filtering prunes hidden selections and clears a hidden range anchor', () => {
  const state = { picked: new Set(['a', 'b']), anchor: 'b' };
  const filtered = changeListingSelection(state, { type: 'visible', keys: ['a', 'c'] });
  assert.deepEqual(filtered, { picked: new Set(['a']), anchor: null });
  assert.equal(changeListingSelection(filtered, { type: 'visible', keys: ['c', 'a'] }), filtered);
});

test('select-all resets the anchor for the next shift-click', () => {
  const keys = ['a', 'b', 'c'];
  const state = changeListingSelection({ picked: new Set(['a']), anchor: 'a' }, { type: 'all', keys, checked: false });
  const next = changeListingSelection(state, { type: 'row', keys, key: 'c', checked: true, range: true });
  assert.deepEqual(next, { picked: new Set(['c']), anchor: 'c' });
});

test('row selection leaves title buttons, links and checkbox clicks to their own handlers', () => {
  for (const ancestor of ['button', 'a', 'input', 'label', '[role="button"]', 'span']) {
    const target = { closest: (selector: string) => selector.split(', ').includes(ancestor) ? {} as Element : null } as Pick<Element, 'closest'>;
    assert.equal(isSelectionSurface(target), ancestor === 'span');
  }
});
