import { STORE_NAME_PROBLEM, storeName } from './factory-store-names.ts';
import { textHasKey } from '../connect/setup-record.ts';

export const STORE_COLLECTIONS_MAX = 50;
export const STORE_COLLECTION_RECORDS_MAX = 10_000;
export const STORE_RECORDS_MAX = 100_000;
export const STORE_BYTES_MAX = 500_000_000;
export const STORE_FIELDS_MAX = 40;
export const STORE_VALUE_MAX = 2_000;
export const STORE_RECORD_BYTES_MAX = 8 * 1024;
export const STORE_PAGE_MAX = 200;
/** Records one write may carry (`put-many`): all checked, the valid ones written in one transaction. */
export const STORE_BATCH_MAX = 500;
/** The most a batch's JSON may be, from a script's standard input or over a socket. */
export const STORE_BATCH_BYTES_MAX = 4 * 1024 * 1024;
export { STORE_NAME_MAX, storeName } from './factory-store-names.ts';
export const STORE_LIST_MAX = 40;

export type StoreValue = string | number | boolean | readonly string[];
export interface StoreRecord {
  id: string;
  fields: Readonly<Record<string, StoreValue>>;
  madeAt: number;
  changedAt: number;
  writer: string;
}

export interface StoreUsage {
  collections: number;
  collectionRecords: number;
  records: number;
  bytes: number;
}

export const storeRecordBytes = (record: StoreRecord): number => Buffer.byteLength(JSON.stringify(record));

function valueProblem(value: unknown): string | null {
  if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return null;
  const strings: unknown[] = typeof value === 'string' ? [value] : Array.isArray(value) ? value : [];
  if ((typeof value !== 'string' && !Array.isArray(value)) || strings.some((item) => typeof item !== 'string')) {
    return 'A field value must be text, a finite number, true or false, or a list of text.';
  }
  const words = strings as string[];
  if (words.length > STORE_LIST_MAX || words.reduce((length, word) => length + [...word].length, 0) > STORE_VALUE_MAX) {
    return `A value can have up to ${STORE_VALUE_MAX} characters, with up to ${STORE_LIST_MAX} entries in a list.`;
  }
  return words.some(textHasKey) ? STORE_KEY_PROBLEM : null;
}

export { STORE_NAME_PROBLEM };
const STORE_KEY_PROBLEM = 'This looks like a key. Remove it and keep secrets in Kestrel Vault.';
export const STORE_EXPECT_PROBLEM = 'This record changed since you read it. Read it again before writing.';

/** Checks the resulting live record, including fields left alone by a put. */
export function storeRecordProblem(collection: string, record: StoreRecord): string | null {
  if (!storeName(collection) || !storeName(record.id)) return STORE_NAME_PROBLEM;
  if ([collection, record.id, record.writer].some(textHasKey)) return STORE_KEY_PROBLEM;
  const fields = Object.entries(record.fields);
  if (fields.length > STORE_FIELDS_MAX) return `A record can have up to ${STORE_FIELDS_MAX} fields.`;
  for (const [name, value] of fields) {
    if (!storeName(name)) return 'Use short, plain field names with letters, digits, hyphens or underscores.';
    if (textHasKey(name)) return STORE_KEY_PROBLEM;
    const problem = valueProblem(value);
    if (problem) return problem;
  }
  return storeRecordBytes(record) > STORE_RECORD_BYTES_MAX ? 'A record can have up to 8 KB. Shorten its fields or split it into records.' : null;
}

/** The caller reads usage and checks it in the transaction that takes the write. */
export function storeBudgetProblem(usage: StoreUsage, previous: StoreRecord | null, next: StoreRecord): string | null {
  if (!previous) {
    if (!usage.collectionRecords && usage.collections >= STORE_COLLECTIONS_MAX) {
      return `This factory already has ${STORE_COLLECTIONS_MAX} collections. Delete an unused collection first.`;
    }
    if (usage.collectionRecords >= STORE_COLLECTION_RECORDS_MAX) {
      return `This collection already has ${STORE_COLLECTION_RECORDS_MAX} records. Delete records you no longer need from this collection first.`;
    }
    if (usage.records >= STORE_RECORDS_MAX) {
      return `This factory already has ${STORE_RECORDS_MAX} records. Delete records you no longer need from its store first.`;
    }
  }
  const before = previous ? storeRecordBytes(previous) : 0;
  const after = storeRecordBytes(next);
  return after > before && usage.bytes + after - before > STORE_BYTES_MAX
    ? `This factory has reached its ${STORE_BYTES_MAX / 1_000_000} MB store budget. Delete records you no longer need from its store first.`
    : null;
}

export type StoreFilter =
  | { field: string; equals: StoreValue }
  | { field: string; set: boolean };

export interface StoreQuery {
  filter?: StoreFilter;
  changedSince?: number;
  sort?: string;
  descending?: boolean;
  offset: number;
  limit: number;
}

/** What a count matches on: the list's filter and changedSince, nothing about order or pages. */
export type StoreCountQuery = Pick<StoreQuery, 'filter' | 'changedSince'>;

export interface StoreCollection {
  name: string;
  count: number;
  changedAt: number;
}

export interface StoreCollectedSummary {
  input: string;
  collection: string;
  count: number;
  lastAt: number;
}
