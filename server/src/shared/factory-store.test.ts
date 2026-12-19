import { describe, expect, it } from 'vitest';
import {
  STORE_BYTES_MAX, STORE_COLLECTION_RECORDS_MAX, STORE_COLLECTIONS_MAX, STORE_RECORDS_MAX,
  storeBudgetProblem, storeRecordBytes, storeRecordProblem, type StoreRecord, type StoreUsage,
} from '@kestrel/agent-contract/shared/factory-store';

const record: StoreRecord = { id: 'ABC-123', fields: { seen: false, tags: ['pending'], score: 3 }, madeAt: 1, changedAt: 2, writer: 'User' };
const empty: StoreUsage = { collections: 0, collectionRecords: 0, records: 0, bytes: 0 };

describe('factory store limits', () => {
  it('accepts flat fields and refuses names, nested data, key shapes and oversized values', () => {
    expect(storeRecordProblem('tickets', record)).toBeNull();
    expect(storeRecordProblem('tickets/other', record)).toMatch(/plain names/);
    expect(storeRecordProblem('tickets', { ...record, fields: { score: Infinity } })).toMatch(/finite number/);
    expect(storeRecordProblem('tickets', { ...record, fields: { text: '-----BEGIN ' + 'PRIVATE KEY-----' } })).toMatch(/Kestrel Vault/);
    expect(storeRecordProblem('tickets', { ...record, fields: { text: 'x'.repeat(2001) } })).toMatch(/characters/);
    expect(storeRecordProblem('tickets', { ...record, fields: { a: '界'.repeat(1500), b: '界'.repeat(1500) } })).toMatch(/8 KB/);
    expect(storeRecordProblem('tickets', { ...record, fields: Object.fromEntries(Array.from({ length: 41 }, (_, i) => [`x${i}`, i])) })).toMatch(/40 fields/);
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
