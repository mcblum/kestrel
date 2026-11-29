// The Instructions tab's draft when the stored text changes under it (src/instructionsDraft.ts): taken when
// nothing is typed, kept with a line saying so when something is.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { followStored, INSTRUCTIONS_CHANGED_UNDER, storedChangedUnder } from '../src/instructionsDraft.ts';

test('with nothing typed, the editor shows the stored text as it changes', () => {
  const draft = { text: 'old', base: 'old' };
  assert.deepEqual(followStored(draft, 'new'), { text: 'new', base: 'new' });
  assert.equal(followStored(draft, 'old'), draft);
});

test('a draft is kept when the stored text changes under it, and the tab says so until it is saved or discarded', () => {
  const draft = { text: 'old and mine', base: 'old' };
  const after = followStored(draft, 'changed elsewhere');
  assert.equal(after.text, 'old and mine');
  assert.equal(storedChangedUnder(after, 'changed elsewhere'), true);
  assert.match(INSTRUCTIONS_CHANGED_UNDER, /changed/);
  // Saved: the stored text is now the draft, and nothing is said.
  assert.deepEqual(followStored(after, 'old and mine'), { text: 'old and mine', base: 'old and mine' });
  assert.equal(storedChangedUnder({ text: 'old and mine', base: 'old and mine' }, 'old and mine'), false);
});
