import { describe, expect, it } from 'vitest';
import {
  STORE_BYTES_MAX, STORE_COLLECTION_RECORDS_MAX, STORE_COLLECTIONS_MAX, STORE_RECORDS_MAX,
  STORE_DEPTH_MAX, STORE_RECORD_BYTES_MAX, canonicalStoreJson, storeBudgetProblem, storeChangeProblem, storeRecordBytes, storeValueText, storeRecordProblem, type StoreRecord, type StoreUsage, type StoreValue,
} from '@kestrel/agent-contract/factories';

const record: StoreRecord = { id: 'ABC-123', fields: { seen: false, tags: ['pending'], score: 3 }, madeAt: 1, changedAt: 2, writer: 'User' };
const empty: StoreUsage = { collections: 0, collectionRecords: 0, records: 0, bytes: 0 };

describe('factory store limits', () => {
  it('accepts any JSON in a field and refuses bad names, what is not JSON, and oversized records', () => {
    expect(storeRecordProblem('tickets', record)).toBeNull();
    expect(storeRecordProblem('tickets/other', record)).toMatch(/plain names/);
    expect(storeRecordProblem('tickets', { ...record, fields: { score: Infinity } })).toMatch(/finite/);
    expect(storeRecordProblem('tickets', { ...record, fields: { text: '-----BEGIN ' + 'PRIVATE KEY-----' } })).toMatch(/Kestrel Vault/);
    expect(storeRecordProblem('tickets', { ...record, fields: { plan: { steps: [{ n: 1, done: null }, ['a', false]], 'any key at all': {} }, none: null, long: 'x'.repeat(20_000), many: Array.from({ length: 500 }, (_, i) => i) } })).toBeNull();
    expect(storeRecordProblem('tickets', { ...record, fields: { plan: { at: undefined } as never } })).toMatch(/any JSON/);
    expect(storeRecordProblem('tickets', { ...record, fields: Object.fromEntries(Array.from({ length: 41 }, (_, i) => [`x${i}`, i])) })).toMatch(/40 fields/);
  });

  it('bounds a record by its JSON in bytes, whatever its characters take', () => {
    const room = STORE_RECORD_BYTES_MAX - storeRecordBytes({ ...record, fields: { text: '' } });
    expect(storeRecordProblem('tickets', { ...record, fields: { text: 'x'.repeat(room) } })).toBeNull();
    expect(storeRecordProblem('tickets', { ...record, fields: { text: 'x'.repeat(room + 1) } })).toMatch(/64 KB/);
    expect(storeRecordProblem('tickets', { ...record, fields: { text: '界'.repeat(room / 3 + 1) } })).toMatch(/64 KB/);
    expect(storeRecordProblem('tickets', { ...record, fields: { text: '\u0001'.repeat(room / 6 + 1) } })).toMatch(/64 KB/);
  });

  it('refuses nesting past the limit with the limit, and accepts the limit', () => {
    const nested = (depth: number): StoreValue => depth === 0 ? 'x' : depth % 2 ? [nested(depth - 1)] : { in: nested(depth - 1) };
    expect(storeRecordProblem('tickets', { ...record, fields: { deep: nested(STORE_DEPTH_MAX) } })).toBeNull();
    expect(storeRecordProblem('tickets', { ...record, fields: { deep: nested(STORE_DEPTH_MAX + 1) } })).toMatch(/up to 32 deep/);
    expect(storeRecordProblem('tickets', { ...record, fields: { deep: nested(2_000) } })).toMatch(/up to 32 deep/);
  });

  it('refuses a key shape in any nested string or object key', () => {
    const secret = 'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123456789';
    for (const value of [secret, [secret], [{ a: [secret] }], { a: { [secret]: 1 } }, { [secret]: null }]) {
      expect(storeRecordProblem('tickets', { ...record, fields: { value } })).toMatch(/Kestrel Vault/);
    }
  });

  it('refuses a write that asks for nothing, removes a bad name, or sets and removes one field', () => {
    expect(storeChangeProblem({}, undefined)).toBeNull();
    expect(storeChangeProblem(undefined, ['a'])).toBeNull();
    expect(storeChangeProblem({ a: 1 }, ['b'])).toBeNull();
    expect(storeChangeProblem(undefined, undefined)).toMatch(/Give fields to set, or remove/);
    expect(storeChangeProblem(undefined, [])).toMatch(/Give fields to set, or remove/);
    expect(storeChangeProblem({ a: null }, ['b', 'a'])).toMatch(/both sets and removes "a"/);
    expect(storeChangeProblem(undefined, ['a b'])).toMatch(/field names/);
    expect(storeChangeProblem(undefined, Array.from({ length: 41 }, (_, i) => `x${i}`))).toMatch(/up to 40/);
  });

  it('writes a value one way whatever its key order, and as text for a prompt', () => {
    expect(canonicalStoreJson({ b: [{ d: 1, c: 2 }], a: null })).toBe(canonicalStoreJson({ a: null, b: [{ c: 2, d: 1 }] }));
    expect(canonicalStoreJson([1, 2])).not.toBe(canonicalStoreJson([2, 1]));
    expect(['x', 3, false, null, ['a', 'b'], ['a', { b: 1 }], { a: 1 }].map((value) => storeValueText(value, ', '))).toEqual(['x', '3', 'false', '', 'a, b', '["a",{"b":1}]', '{"a":1}']);
  });

  it('checks collection and factory record limits when creating a record', () => {
    expect(storeBudgetProblem({ ...empty, collections: STORE_COLLECTIONS_MAX }, null, record)).toMatch(/Delete an unused collection/);
    expect(storeBudgetProblem({ ...empty, collectionRecords: STORE_COLLECTION_RECORDS_MAX }, null, record)).toMatch(/from this collection/);
    const full = { ...empty, collectionRecords: 1, records: STORE_RECORDS_MAX };
    expect(storeBudgetProblem(full, null, record)).toMatch(/from its store/);
    expect(storeBudgetProblem(full, record, record)).toBeNull();
  });

  it('checks the factory bytes after replacing the previous payload', () => {
    const bytes = storeRecordBytes(record);
    expect(storeBudgetProblem({ ...empty, bytes: STORE_BYTES_MAX - bytes }, null, record)).toBeNull();
    expect(storeBudgetProblem({ ...empty, bytes: STORE_BYTES_MAX - bytes + 1 }, null, record)).toMatch(/500 MB.*Delete/);
    expect(storeBudgetProblem({ ...empty, bytes: STORE_BYTES_MAX }, record, record)).toBeNull();
    const longer = { ...record, fields: { ...record.fields, title: 'new' } };
    expect(storeBudgetProblem({ ...empty, bytes: STORE_BYTES_MAX }, record, longer)).toMatch(/500 MB/);
    expect(storeBudgetProblem({ ...empty, bytes: STORE_BYTES_MAX }, longer, record)).toBeNull();
  });
});
