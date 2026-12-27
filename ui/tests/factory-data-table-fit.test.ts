// How a factory's Data table shares out a wide page (ui/src/factories/data/tableFit.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tableFit, WIDE_PX } from '../src/factories/data/tableFit.ts';

const FIELDS = Array.from({ length: 12 }, (_, i) => `/field${i}`);
const shape = (given: Partial<Parameters<typeof tableFit>[1]> = {}) => ({ columns: FIELDS, long: [], unsynced: 0, idChars: 10, ...given });
const used = (width: number, given = shape()) => {
  const { id, fields } = tableFit(width, given);
  return 34 + 88 + (given.unsynced ? 104 : 0) + id! + fields!.reduce((sum, each) => sum + each, 0);
};

test('Below the wide layout the first four fields are given, and their widths are left to the stylesheet', () => {
  assert.deepEqual(tableFit(WIDE_PX - 1, shape()), { columns: FIELDS.slice(0, 4) });
});

test('More fields show as the page widens, always the first ones, and never more than fit', () => {
  let before = 4;
  for (let width = WIDE_PX; width <= 2_400; width += 20) {
    for (const given of [shape(), shape({ unsynced: 1, long: ['/field2'], idChars: 46 })]) {
      const { columns } = tableFit(width, given);
      assert.deepEqual(columns, FIELDS.slice(0, columns.length));
      assert.ok(used(width, given) <= width, `${width}: ${used(width, given)}`);
    }
    const { columns } = tableFit(width, shape());
    assert.ok(columns.length >= before, `${width} shows no fewer than a narrower page`);
    before = columns.length;
  }
  assert.equal(before, 12);
});

test('A long text gets twice the width of a short value, and a field after one that does not fit waits its turn', () => {
  const { columns, fields } = tableFit(1_400, shape({ columns: FIELDS.slice(0, 5), long: ['/field4'] }));
  assert.equal(columns.length, 5);
  assert.ok(Math.abs(fields![4]! - 2 * fields![0]!) <= 2);
  const tight = tableFit(1_020, shape({ columns: FIELDS.slice(0, 7), long: ['/field5'] }));
  assert.deepEqual(tight.columns, FIELDS.slice(0, 5));
});

test('An id has its line when that leaves the most of the page to the record, and wraps in a quarter of it otherwise', () => {
  assert.ok(tableFit(1_400, shape({ idChars: 46 })).id! >= 46 * 7.6);
  assert.equal(tableFit(960, shape({ idChars: 46 })).id, 240);
  assert.equal(tableFit(2_000, shape({ idChars: 512 })).id, 500);
});
