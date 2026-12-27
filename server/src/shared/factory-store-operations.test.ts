import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { batchRecordProblem, storeListArgs, storeOperation, storePutOperation, storePutToolArgs } from '@kestrel/agent-contract/factories';

describe("store_put's arguments", () => {
  test('records make one batch write', () => {
    const records = [{ id: 'A', fields: { seen: true } }, { id: 'B', fields: { seen: false }, expect: 3 }];
    expect(storePutOperation({ collection: 'tickets', records })).toEqual({ op: 'put-many', collection: 'tickets', records });
  });

  test('id and fields make one record, as before', () => {
    expect(storePutOperation({ factory: 'Ops', collection: 'tickets', id: 'A', fields: { seen: true }, expect: 4 }))
      .toEqual({ op: 'put', factory: 'Ops', collection: 'tickets', id: 'A', fields: { seen: true }, expect: 4 });
  });

  test('fields can be removed, with or without setting others, by one record or in a batch', () => {
    expect(storePutOperation({ collection: 'tickets', id: 'A', remove: ['old'] })).toEqual({ op: 'put', collection: 'tickets', id: 'A', remove: ['old'] });
    expect(storePutOperation({ collection: 'tickets', id: 'A', fields: { plan: { steps: [null] } }, remove: ['old'] }))
      .toEqual({ op: 'put', collection: 'tickets', id: 'A', fields: { plan: { steps: [null] } }, remove: ['old'] });
    expect(() => storePutOperation({ collection: 'tickets', remove: ['old'], records: [{ id: 'B', fields: {} }] })).toThrow('not both');
    expect(batchRecordProblem({ id: 'A', remove: ['old'] })).toBeNull();
    expect(batchRecordProblem({ id: 'A', remove: 'old' })).toContain('remove');
  });

  test('a filter takes any JSON, and needs equals or set', () => {
    const list = (filter: unknown) => storeOperation.safeParse({ op: 'list', collection: 'tickets', filter }).success;
    expect([{ field: 'a', equals: null }, { field: 'a', equals: { b: [1] } }, { field: 'a', set: false }].map(list)).toEqual([true, true, true]);
    expect(list({ field: 'a' })).toBe(false);
  });

  test('the tools take a plain schema every provider can read, with no references', () => {
    const schema = JSON.stringify(z.toJSONSchema(z.object({ ...storePutToolArgs, filter: storeListArgs.filter })));
    expect(schema).not.toContain('$ref');
    expect(schema).toContain('any JSON');
  });

  test('one record’s fields are taken as given, whatever their names, and said to be an object', () => {
    const fields = JSON.parse('{"__proto__":123,"a":{"__proto__":{"b":1}}}') as Record<string, never>;
    const text = JSON.stringify(fields);
    const operation = storeOperation.parse({ op: 'put', collection: 'tickets', id: 'A', fields });
    expect(JSON.stringify((operation as { fields: unknown }).fields)).toBe(text);
    const tool = storePutOperation(z.object(storePutToolArgs).parse({ collection: 'tickets', id: 'A', fields }));
    expect(JSON.stringify((tool as { fields: unknown }).fields)).toBe(text);
    for (const wrong of [[1], 'x', null, 3]) expect(storeOperation.safeParse({ op: 'put', collection: 'tickets', id: 'A', fields: wrong }).success).toBe(false);
    const { properties, required } = z.toJSONSchema(z.object(storePutToolArgs), { io: 'input' }) as { properties: Record<string, object>; required: string[] };
    expect(properties.fields).toMatchObject({ type: 'object', propertyNames: { type: 'string' }, additionalProperties: {} });
    expect(required).toEqual(['collection']);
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
