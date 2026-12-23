import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { notesFileFor, notesPathFor } from './notes.ts';

describe('notesFileFor', () => {
  it('starts a file for every cut, only a new minor, or none', () => {
    const path = 'changes/{major}.{minor}/{version}.md';
    assert.equal(notesFileFor({ path, newFileFor: 'every' }, '1.0.1-rc.1'), 'changes/1.0/1.0.1-rc.1.md');
    assert.equal(notesFileFor({ path, newFileFor: 'minor' }, '1.0.0'), 'changes/1.0/1.0.0.md');
    assert.equal(notesFileFor({ path, newFileFor: 'minor' }, '1.0.1'), null);
    assert.equal(notesFileFor({ path, newFileFor: 'minor' }, '1.0.0-rc.1'), null);
    assert.equal(notesFileFor({ path, newFileFor: 'none' }, '1.0.0'), null);
    assert.equal(notesFileFor(null, '1.0.0'), null);
  });

  it('names no file for text that is not a version', () => {
    assert.equal(notesFileFor({ path: '{version}.md', newFileFor: 'every' }, '1.0'), null);
    assert.equal(notesPathFor('{major}-{version}', '1.0'), '-1.0');
  });
});
