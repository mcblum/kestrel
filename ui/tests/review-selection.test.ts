import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectionRange, updateSelection } from '../src/selection.ts';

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
