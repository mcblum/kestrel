import { describe, expect, it } from 'vitest';
import { STORE_DEPTH_MAX } from '@kestrel/agent-contract/factories';
import { editStoreValue, readStoreSource, rebaseStoreDraft, storeDraftOverlaps, storeDraftWrite, storeFieldChanges, storeNumberExact, storeSourceText } from './store-draft.ts';

const fieldsOf = (text: string) => {
  const read = readStoreSource(text);
  if ('problem' in read) throw new Error(read.problem);
  return read.fields;
};
const problemOf = (text: string) => {
  const read = readStoreSource(text);
  return 'problem' in read ? { problem: read.problem, on: text.slice(read.at, read.at + 8) } : null;
};

describe('reading a record’s JSON', () => {
  it('gives back every value and the order of every key', () => {
    const text = '{\n  "b": {"z": 1, "a": [null, true, {}, []], "": "sp ace"},\n  "a": -1.5e-7, "text": "é \\u00e9 \\n \\"q\\" \\\\"\n}';
    expect(JSON.stringify(fieldsOf(text))).toBe(JSON.stringify(JSON.parse(text)));
    expect(fieldsOf(storeSourceText(fieldsOf(text)))).toEqual(JSON.parse(text));
    expect(Object.keys(fieldsOf('{"__proto__": {"x": 1}, "a": 1}'))).toEqual(['__proto__', 'a']);
  });

  it('refuses two keys of one name at any depth, however they are written, and points at the second', () => {
    expect(problemOf('{"a": 1,\n "a": 2}')).toEqual({ problem: expect.stringContaining('same name on line 2'), on: '"a": 2}' });
    expect(problemOf('{"x": [{"k": 1, "\\u006b": 2}]}')).toEqual({ problem: expect.stringContaining('same name'), on: '"\\u006b"' });
    expect(problemOf('{"a": {"k": 1}, "b": {"k": 1}, "c": "\\"a\\": 1, \\"a\\": 2"}')).toBeNull();
  });

  it('refuses a number that would be stored as another one, and only that', () => {
    for (const text of ['0', '-0', '1.0', '1.50', '15e-1', '1E3', '9007199254740991', '1e21', '1.7976931348623157e308', '0.1', '123456789012345680000', '5e-324']) {
      expect([text, storeNumberExact(text), problemOf(`{"n": ${text}}`)]).toEqual([text, true, null]);
    }
    for (const text of ['9007199254740993', '12345678901234567890', '1e400', '1e-400', '0.12345678901234567890', '-9007199254740993']) {
      expect([text, storeNumberExact(text), problemOf(`{"ok": 1,\n"n": [${text}]}`)?.problem]).toEqual([text, false, expect.stringContaining('Line 2: This number')]);
    }
    expect(problemOf('{"n": "12345678901234567890"}')).toBeNull();
  });

  it('says where text stops being JSON, as JSON.parse would refuse it', () => {
    const cases: [string, string][] = [
      ['{"a": 1\n  "b": 2}', 'line 2, column 3. Expected a comma or }'], ['{"a": 1,}', 'name in double quotes'], ['{a: 1}', 'name in double quotes'],
      ['{"a" 1}', 'Expected a colon'], ['{"a": [1, ]}', 'Expected a value'], ['{"a": [1', 'ends too soon'], ['{"a": tru}', 'Expected a value'],
      ['{"a": 01}', 'comma or }'], ['{"a": 1.}', 'comma or }'], ['{"a": +1}', 'Expected a value'], ['{"a": "x', 'no closing quote'], ['{"a": "x\ny"}', 'over a line'],
      ['{"a": "\\x"}', 'backslash'], ['{"a": "\\u12"}', 'backslash'], ['{} {}', 'Nothing can follow'], ['', 'ends too soon'], ['  ', 'ends too soon'], ["{'a': 1}", 'name in double quotes'],
      ['{"a": 1} // no', 'Nothing can follow'], ['{"a": NaN}', 'Expected a value'], ['{"a": truex}', 'comma or }'],
    ];
    for (const [text, reason] of cases) {
      expect(() => JSON.parse(text)).toThrow();
      expect([text, problemOf(text)?.problem]).toEqual([text, expect.stringContaining(reason)]);
    }
    for (const text of ['[1]', '"x"', 'null', '3']) expect(problemOf(text)?.problem).toContain('in a named field, such as {');
    expect(problemOf(' [1, 2]')).toMatchObject({ problem: 'A record is a JSON object. Put the list in a named field, such as { "items": [1, 2] }.' });
    expect(problemOf('42')?.problem).toContain('{ "value": 42 }');
    expect(problemOf(JSON.stringify('x'.repeat(900)))?.problem.length).toBeLessThan(120);
  });

  it('refuses deeper than the store holds, and never by running out of room', () => {
    const nested = (deep: number) => `{"a": ${'['.repeat(deep)}${']'.repeat(deep)}}`;
    expect(problemOf(nested(STORE_DEPTH_MAX))).toBeNull();
    expect(problemOf(nested(STORE_DEPTH_MAX + 1))?.problem).toContain('nest up to');
    expect(problemOf('{"a":'.repeat(200_000))?.problem).toContain('nest up to');
  });
});

describe('a draft over a record', () => {
  const before = { keep: 1, both: { a: 1, b: 1 }, gone: 'x', mine: [1] };

  it('sends only the top-level fields that changed, whole, and the names taken off', () => {
    const draft = { keep: 1, both: { a: 2, b: 1 }, mine: [1], fresh: null };
    expect(storeFieldChanges(before, draft)).toEqual([{ name: 'both', kind: 'changed' }, { name: 'gone', kind: 'removed' }, { name: 'fresh', kind: 'added' }]);
    expect(storeDraftWrite(before, draft)).toEqual({ fields: { both: { a: 2, b: 1 }, fresh: null }, remove: ['gone'] });
    expect(storeDraftWrite(before, { mine: [1], gone: 'x', both: { a: 1, b: 1 }, keep: 1 })).toEqual({ fields: {}, remove: [] });
    expect(storeDraftWrite({}, fieldsOf('{"__proto__": 1, "toString": 2}'))).toEqual({ fields: fieldsOf('{"__proto__": 1, "toString": 2}'), remove: [] });
  });

  it('overlaps only where both changed a field, to different things', () => {
    const latest = { keep: 2, both: { a: 1, b: 2 }, mine: [1], theirs: true };
    const draft = { keep: 1, both: { a: 2, b: 1 }, mine: [2] };
    expect(storeDraftOverlaps(before, latest, draft)).toEqual(['both']);
    expect(rebaseStoreDraft(before, latest, draft, 'mine')).toEqual({ keep: 2, both: { a: 2, b: 1 }, mine: [2], theirs: true });
    expect(rebaseStoreDraft(before, latest, draft, 'latest')).toEqual({ keep: 2, both: { a: 1, b: 2 }, mine: [2], theirs: true });
    // Removed in one, changed in the other, both ways round.
    expect(storeDraftOverlaps(before, { ...before, gone: 'y' }, { ...draft, keep: 1 })).toEqual(['gone']);
    expect(rebaseStoreDraft(before, { ...before, gone: 'y' }, draft, 'latest')).toMatchObject({ gone: 'y', mine: [2] });
    const { both: _both, ...without } = before;
    expect(rebaseStoreDraft(before, without, draft, 'latest')).toEqual({ keep: 1, mine: [2] });
    expect(rebaseStoreDraft(before, without, draft, 'mine')).toEqual({ keep: 1, mine: [2], both: { a: 2, b: 1 } });
  });
});

describe('one edit in the tree', () => {
  it('changes that place only, and keeps the order of keys', () => {
    const value = fieldsOf('{"b": [1, 2, 3], "a": {"x": {"y": null}, "w": 1}, "__proto__": {"k": 1}}');
    const edited = (...args: [path: (string | number)[], edit: Parameters<typeof editStoreValue>[2]]) => JSON.stringify(editStoreValue(value, ...args));
    expect(edited(['a', 'x', 'y'], { set: [7] })).toBe('{"b":[1,2,3],"a":{"x":{"y":[7]},"w":1},"__proto__":{"k":1}}');
    expect(edited(['__proto__', 'k'], { set: 2 })).toBe('{"b":[1,2,3],"a":{"x":{"y":null},"w":1},"__proto__":{"k":2}}');
    expect(edited(['a', 'x'], { rename: 'z' })).toBe('{"b":[1,2,3],"a":{"z":{"y":null},"w":1},"__proto__":{"k":1}}');
    expect(edited(['b', 1], 'remove')).toBe('{"b":[1,3],"a":{"x":{"y":null},"w":1},"__proto__":{"k":1}}');
    expect(edited(['a', 'w'], 'remove')).toBe('{"b":[1,2,3],"a":{"x":{"y":null}},"__proto__":{"k":1}}');
    expect(edited(['b', 3], { insert: null })).toBe('{"b":[1,2,3,null],"a":{"x":{"y":null},"w":1},"__proto__":{"k":1}}');
    expect(edited(['a', ''], { insert: null })).toBe('{"b":[1,2,3],"a":{"x":{"y":null},"w":1,"":null},"__proto__":{"k":1}}');
    expect(value).toEqual(fieldsOf('{"b": [1, 2, 3], "a": {"x": {"y": null}, "w": 1}, "__proto__": {"k": 1}}'));
  });
});
