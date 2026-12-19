import { describe, expect, test } from 'vitest';
import { storeOperation, storePutOperation } from '@kestrel/agent-contract/shared/factory-store-operations';

describe("store_put's arguments", () => {
  test('records make one batch write', () => {
    const records = [{ id: 'A', fields: { seen: true } }, { id: 'B', fields: { seen: false }, expect: 3 }];
    expect(storePutOperation({ collection: 'tickets', records })).toEqual({ op: 'put-many', collection: 'tickets', records });
  });

  test('id and fields make one record, as before', () => {
    expect(storePutOperation({ factory: 'Ops', collection: 'tickets', id: 'A', fields: { seen: true }, expect: 4 }))
      .toEqual({ op: 'put', factory: 'Ops', collection: 'tickets', id: 'A', fields: { seen: true }, expect: 4 });
  });

  test('both, or neither, is refused with what to give', () => {
    expect(() => storePutOperation({ collection: 'tickets', id: 'A', fields: {}, records: [{ id: 'B', fields: {} }] })).toThrow('not both');
    expect(() => storePutOperation({ collection: 'tickets', id: 'A' })).toThrow('Give id and fields');
  });

  test('a batch is bounded at 500 records, and a list may name only the fields it wants', () => {
    const many = Array.from({ length: 501 }, (_, i) => ({ id: `R-${i}`, fields: {} }));
    expect(storeOperation.safeParse({ op: 'put-many', collection: 'tickets', records: many }).success).toBe(false);
    expect(storeOperation.safeParse({ op: 'put-many', collection: 'tickets', records: many.slice(0, 500) }).success).toBe(true);
    expect(storeOperation.safeParse({ op: 'list', collection: 'tickets', fields: ['title'], count: false }).success).toBe(true);
  });
});
