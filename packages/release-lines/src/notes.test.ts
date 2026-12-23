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

  it('names a file for any version, but never one whose path needs numbers the version has not', () => {
    assert.equal(notesFileFor({ path: '{version}.md', newFileFor: 'every' }, 'aurora'), 'aurora.md');
    assert.equal(notesFileFor({ path: '{major}.md', newFileFor: 'every' }, 'aurora'), null);
    assert.equal(notesFileFor({ path: '{version}.md', newFileFor: 'minor' }, 'aurora'), null);
    assert.equal(notesFileFor({ path: '{major}.{minor}.md', newFileFor: 'minor' }, '1.4'), '1.4.md');
    assert.equal(notesFileFor({ path: '{major}.{minor}.md', newFileFor: 'minor' }, '1.4.0.1'), null);
    assert.equal(notesPathFor('{major}-{version}', 'a/b:c'), '-a-b-c');
  });
});
