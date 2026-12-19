import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TAG_MAX, addTag, hasTag, parseTag, removeTag, tagCounts } from './index.ts';

describe('parseTag', () => {
  it('trims, collapses inner whitespace and keeps the case typed', () => {
    assert.deepEqual(parseTag('  PLAT-1234 '), { tag: 'PLAT-1234' });
    assert.deepEqual(parseTag('release \t  train\n'), { tag: 'release train' });
  });
  it('refuses empty, too long and non-text tags with a reason', () => {
    assert.deepEqual(parseTag('   '), { reason: 'Write the tag first.' });
    assert.deepEqual(parseTag('x'.repeat(TAG_MAX)), { tag: 'x'.repeat(TAG_MAX) });
    assert.deepEqual(parseTag('x'.repeat(TAG_MAX + 1)), { reason: `A tag is at most ${TAG_MAX} characters.` });
    assert.deepEqual(parseTag(42), { reason: 'A tag must be text.' });
  });
});

describe('a session’s tags', () => {
  it('compare without regard to case and keep the case first typed, with no duplicates', () => {
    const one = addTag([], 'PLAT-1234');
    assert.deepEqual(one, ['PLAT-1234']);
    assert.equal(addTag(one, 'plat-1234'), one);
    assert.equal(hasTag(one, 'Plat-1234'), true);
    assert.deepEqual(addTag(one, 'infra'), ['PLAT-1234', 'infra']);
  });
  it('are removed in any case, and stay the same array when the tag is not there', () => {
    const tags = ['PLAT-1234', 'infra'];
    assert.deepEqual(removeTag(tags, 'plat-1234'), ['infra']);
    assert.equal(removeTag(tags, 'other'), tags);
  });
});

describe('tagCounts', () => {
  it('counts each tag once per session, in the case of the earliest session, alphabetically', () => {
    const counts = tagCounts([{ tags: ['PLAT-10', 'infra'] }, { tags: ['plat-10'] }, { tags: ['PLAT-9', 'Alpha'] }, { tags: [] }]);
    assert.deepEqual(counts, [
      { tag: 'Alpha', count: 1 },
      { tag: 'infra', count: 1 },
      { tag: 'PLAT-9', count: 1 },
      { tag: 'PLAT-10', count: 2 },
    ]);
  });
});
