import { describe, expect, it } from 'vitest';
import { arrangementRecordOf, asArrangementRecord, asFields, BEFORE_THE_ACCOUNT, boundFields, later, MAX_CLEARED, mergeFields, sameFields, stampChanges, stampSet, type Fields } from '@kestrel/agent-contract/shared/arrangement';

describe('the arrangement, merged per field', () => {
  it('keeps per field the later change, a value and a clear alike', () => {
    const laptop: Fields = { 'g|a|name': [10, 'Launch'], 's|x|group': [20, 'a'] };
    const mini: Fields = { 'g|a|name': [30, 'Ship'], 's|x|group': [15, null] };
    expect(mergeFields([laptop, mini])).toEqual({ 'g|a|name': [30, 'Ship'], 's|x|group': [20, 'a'] });
  });

  it('breaks a tie the same way on every computer: a value over a clear, then the larger value', () => {
    expect(later([5, null], [5, 'a'])).toEqual([5, 'a']);
    expect(later([5, 'a'], [5, 'b'])).toEqual([5, 'b']);
    const a: Fields = { k: [5, 'a'] };
    const b: Fields = { k: [5, 'b'] };
    expect(mergeFields([a, b])).toEqual(mergeFields([b, a]));
  });

  it('comes to the same answer in any order, and again merged with itself', () => {
    const a: Fields = { x: [1, 'a'], y: [9, ['1', '2']] };
    const b: Fields = { x: [2, null], z: [3, true] };
    const merged = mergeFields([a, b]);
    expect(sameFields(mergeFields([b, a]), merged)).toBe(true);
    expect(sameFields(mergeFields([merged, a, b]), merged)).toBe(true);
  });
});

describe('stamping what changed here', () => {
  it('stamps a changed value now, past the stamp it replaces, and leaves the rest as it was', () => {
    const book: Fields = { 's|x|title': [100, 'Old'], 's|y|title': [50, 'Same'] };
    const next = stampChanges(book, { 's|x|title': 'New', 's|y|title': 'Same' }, () => true, 70);
    expect(next).toEqual({ 's|x|title': [101, 'New'], 's|y|title': [50, 'Same'] });
    expect(stampChanges(next, { 's|x|title': 'New', 's|y|title': 'Same' }, () => true, 200)).toBe(next);
  });

  it('clears a field this computer owns and no longer has, and leaves another computer’s alone', () => {
    const book: Fields = { 'g|a': [1, { createdAt: 1, auto: false }], 's|remote|group': [2, 'a'] };
    const next = stampChanges(book, {}, (key) => key.startsWith('g|'), 10);
    expect(next).toEqual({ 'g|a': [10, null], 's|remote|group': [2, 'a'] });
  });

  it('stamps what a computer had before it knew the account at 1, so the account’s changes win over it', () => {
    const first = stampChanges({}, { 'o|projects': ['a'] }, () => true, 500, () => BEFORE_THE_ACCOUNT);
    expect(first).toEqual({ 'o|projects': [1, ['a']] });
    expect(mergeFields([first, { 'o|projects': [2, ['b']] }])['o|projects']).toEqual([2, ['b']]);
  });

  it('stamps a field the book has no entry for by when its value was set, where that is known, never later than now', () => {
    const setAt = (key: string) => (key.startsWith('s|new|') ? 40 : key === 's|future|title' ? 900 : undefined);
    const next = stampChanges({ 's|old|title': [10, 'Old'], 's|new|tags': [20, null] }, { 's|old|title': 'Renamed', 's|new|title': 'Made', 's|new|tags': ['a'], 's|future|title': 'Skewed', 'o|tags': ['a'] }, () => true, 70, setAt);
    expect(next).toEqual({
      // Changed since the book had it: found now.
      's|old|title': [70, 'Renamed'],
      // No entry yet: as of when it was set.
      's|new|title': [40, 'Made'],
      // A clear is an entry: a value after it is a change found now.
      's|new|tags': [70, ['a']],
      's|future|title': [70, 'Skewed'],
      'o|tags': [70, ['a']],
    });
  });

  it('sets fields of another computer’s session now', () => {
    expect(stampSet({ 's|r|tags': [900, ['a']] }, { 's|r|tags': ['a', 'b'] }, 10)).toEqual({ 's|r|tags': [901, ['a', 'b']] });
  });
});

describe('a record', () => {
  it('opens as it was sealed, keeping only what is well formed', () => {
    const fields: Fields = { 'g|a|name': [1, 'Launch'], 'o|tags': [2, ['x', 'y']], 'g|a': [3, { createdAt: 4, auto: false }] };
    expect(asArrangementRecord(JSON.parse(JSON.stringify(arrangementRecordOf({ id: 'mini-1', name: 'Mac mini' }, fields))))).toEqual({ machineId: 'mini-1', fields });
    expect(asArrangementRecord({ kind: 'pins', machine: { id: 'm' } })).toBeNull();
    expect(asFields({ ok: [1, 'x'], bad: [-1, 'x'], short: [1], nan: [1, Number.NaN], fn: [1, { a: undefined }] })).toEqual({ ok: [1, 'x'] });
  });

  it('remembers only the newest clears', () => {
    const many: Record<string, readonly [number, null]> = Object.fromEntries(Array.from({ length: MAX_CLEARED + 5 }, (_, i) => [`d|${i}`, [i + 1, null] as const]));
    const bounded = boundFields({ ...many, keep: [0, 'value'] });
    expect(Object.keys(bounded)).toHaveLength(MAX_CLEARED + 1);
    expect(bounded['d|0']).toBeUndefined();
    expect(bounded.keep).toEqual([0, 'value']);
  });
});
