import { STORE_NAME_PROBLEM, storeName } from './factory-store-names.ts';
import { textHasKey } from '../connect/setup-record.ts';

export const STORE_COLLECTIONS_MAX = 50;
export const STORE_COLLECTION_RECORDS_MAX = 10_000;
export const STORE_RECORDS_MAX = 100_000;
export const STORE_BYTES_MAX = 500_000_000;
export const STORE_FIELDS_MAX = 40;
/**
 * The most a record may be, as JSON (id, times and writer included). A hundred of them, sealed, stay well inside
 * Connect's 32 MB request and 64 MB read, and one is a small part of a batch write or a list page.
 */
export const STORE_RECORD_BYTES_MAX = 64 * 1024;
/** How many lists and objects a field's value may nest one inside another. */
export const STORE_DEPTH_MAX = 32;
export const STORE_PAGE_MAX = 200;
/** The most a list page's records may be, as JSON: past it the page ends early and says where the next begins. */
export const STORE_PAGE_BYTES_MAX = 256 * 1024;
/** Records one write may carry (`put-many`): all checked, the valid ones written in one transaction. */
export const STORE_BATCH_MAX = 500;
/** The most a batch's JSON may be, from a script's standard input or over a socket. */
export const STORE_BATCH_BYTES_MAX = 4 * 1024 * 1024;
export { STORE_NAME_MAX, storeName } from './factory-store-names.ts';
/** Removed fields remembered per record, the newest kept: an older write of one forgotten could come back. */
export const STORE_REMOVED_MAX = 200;

/** Any JSON. Null is a value like any other; a field is taken off a record by removing it. */
export type StoreValue = string | number | boolean | null | readonly StoreValue[] | { readonly [key: string]: StoreValue };
/** What a field's value may be, worded once for every tool, usage line and refusal. */
export const STORE_VALUE_WORDS = 'any JSON: text, a number, true, false, null, a list or an object, nested as you like';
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

const tooDeep = `A field value can nest lists and objects up to ${STORE_DEPTH_MAX} deep. Flatten it or split it into fields.`;

/** What is wrong with a value, whatever its size: not JSON, or nested too deep. `text` sees every string and object key in it. */
export function storeValueProblem(value: unknown, text: (words: string) => string | null = () => null, depth = 0): string | null {
  if (typeof value === 'string') return text(value);
  if (value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return null;
  if (typeof value !== 'object') return `A field value can be ${STORE_VALUE_WORDS}. Numbers must be finite.`;
  if (depth >= STORE_DEPTH_MAX) return tooDeep;
  for (const [key, inner] of Array.isArray(value) ? value.map((item) => [null, item] as const) : Object.entries(value)) {
    const problem = (key === null ? null : text(key)) ?? storeValueProblem(inner, text, depth + 1);
    if (problem) return problem;
  }
  return null;
}

/** A value as JSON with every object's keys in one order, so two values are the same whatever order theirs came in. */
export const canonicalStoreJson = (value: unknown): string => JSON.stringify(value, (_key, inner: unknown) =>
  inner && typeof inner === 'object' && !Array.isArray(inner)
    ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    : inner);

/** A value as the text a prompt or a followup shows: a list of plain values joined, null empty, anything nested as JSON. */
export function storeValueText(value: StoreValue | undefined, separator: string): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'object') return String(value);
  return Array.isArray(value) && value.every((item) => item === null || typeof item !== 'object') ? value.join(separator) : JSON.stringify(value);
}

export { STORE_NAME_PROBLEM };
const STORE_KEY_PROBLEM = 'This looks like a key. Remove it and keep secrets in Kestrel Vault.';
const FIELD_NAME_PROBLEM = 'Use short, plain field names with letters, digits, hyphens or underscores.';
const keyProblem = (words: string): string | null => (textHasKey(words) ? STORE_KEY_PROBLEM : null);
export const STORE_EXPECT_PROBLEM = 'This record changed since you read it. Read it again before writing.';
export const storeExistsProblem = (collection: string, id: string): string => `There is already a record "${id}" in "${collection}". Choose a different ID.`;

/** Checks the resulting live record, including fields left alone by a put. */
export function storeRecordProblem(collection: string, record: StoreRecord): string | null {
  if (!storeName(collection) || !storeName(record.id)) return STORE_NAME_PROBLEM;
  if ([collection, record.id, record.writer].some(textHasKey)) return STORE_KEY_PROBLEM;
  const fields = Object.entries(record.fields);
  if (fields.length > STORE_FIELDS_MAX) return `A record can have up to ${STORE_FIELDS_MAX} fields.`;
  for (const [name, value] of fields) {
    if (!storeName(name)) return FIELD_NAME_PROBLEM;
    if (textHasKey(name)) return STORE_KEY_PROBLEM;
    const problem = storeValueProblem(value, keyProblem);
    if (problem) return problem;
  }
  return storeRecordBytes(record) > STORE_RECORD_BYTES_MAX ? `A record can have up to ${STORE_RECORD_BYTES_MAX / 1024} KB as JSON. Shorten its fields or split it into records.` : null;
}

/** What is wrong with what one write asks: the fields to set and the names of the fields to remove. */
export function storeChangeProblem(fields: Readonly<Record<string, StoreValue>> | undefined, remove: readonly string[] | undefined): string | null {
  if (!fields && !remove?.length) return 'Give fields to set, or remove with the names of the fields to take off.';
  if (!remove) return null;
  if (remove.length > STORE_FIELDS_MAX) return `One write can remove up to ${STORE_FIELDS_MAX} fields.`;
  if (!remove.every(storeName)) return FIELD_NAME_PROBLEM;
  // A removal is kept and synced under the name, whether the record has such a field or not.
  if (remove.some(textHasKey)) return STORE_KEY_PROBLEM;
  const both = remove.find((name) => fields && Object.hasOwn(fields, name));
  return both === undefined ? null : `This write both sets and removes "${both}". Do one or the other.`;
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

/** Said of a synced record this version cannot read, wherever the store answers. */
export const STORE_UPDATE_NEEDED = 'This record was written by a newer version of Kestrel and cannot be read here. Update Kestrel on this computer.';
/** Said where a name for a new collection is asked for while some records' collections are not known here. */
export const STORE_NAMES_UNKNOWN = 'Some records in this store cannot be read here, so Kestrel cannot tell whether this collection name is free. Update Kestrel on this computer.';
export const storeUnreadableNotice = (count: number): string => count === 1
  ? 'One record in this factory store was written by a newer version of Kestrel and cannot be read here. Update Kestrel on this computer.'
  : `${count} records in this factory store were written by a newer version of Kestrel and cannot be read here. Update Kestrel on this computer.`;
