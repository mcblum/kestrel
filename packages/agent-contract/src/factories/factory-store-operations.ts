import { z } from 'zod';
import { STORE_BATCH_MAX, STORE_FIELDS_MAX, STORE_PAGE_BYTES_MAX, STORE_PAGE_MAX, STORE_VALUE_WORDS, type StoreValue } from './factory-store.ts';
import { Refused } from '../core/refused.ts';

// Open here (a recursive schema is not one every provider takes in a tool); the store checks each value and says why.
const value = z.unknown() as unknown as z.ZodType<StoreValue>;
// Kept as given: a record schema makes the object again and leaves out a field named `__proto__`. The shape is said for the tools.
const fields = z.unknown().refine((given) => typeof given === 'object' && given !== null && !Array.isArray(given), 'Give an object of fields.')
  .meta({ type: 'object', propertyNames: { type: 'string' }, additionalProperties: {} }) as unknown as z.ZodType<Record<string, StoreValue>>;
const remove = z.array(z.string());
/** The changedAt the writer read, or null for a record that must not be there yet. */
const expect = z.number().nullable().optional();
const target = { factory: z.string().optional() };

export const storeListArgs = {
  ...target,
  collection: z.string().optional(),
  filter: z.union([
    z.object({ field: z.string(), equals: value }).strict().refine((filter) => filter.equals !== undefined, 'Give equals or set.'),
    z.object({ field: z.string(), set: z.boolean() }).strict(),
  ]).optional().describe('One field of the record: equals a value (any JSON, objects whatever the order of their keys), or set: true or false. A field holding null is set.'),
  changedSince: z.number().nonnegative().optional(),
  sort: z.string().optional(),
  descending: z.boolean().optional(),
  offset: z.number().optional(),
  limit: z.number().optional().describe(`Up to ${STORE_PAGE_MAX}. A page also ends at ${STORE_PAGE_BYTES_MAX / 1024} KB. When there is more, the answer has next: pass it as offset.`),
  fields: z.array(z.string()).max(STORE_FIELDS_MAX).optional()
    .describe('Only these fields of each record. An empty list gives only ids and changedAt.'),
  count: z.boolean().optional().describe('Only how many records match, with no records.'),
};

export const storeGetArgs = { ...target, collection: z.string(), id: z.string() };
export const storePutArgs = { ...storeGetArgs, fields: fields.optional(), remove: remove.optional(), expect };
/** One record of a batch write. Checked per record by the store (`storeBatchRecord`), so one bad record refuses only itself. */
export const storeBatchRecord = z.object({ id: z.string(), fields: fields.optional(), remove: remove.optional(), expect }).strict();
// The batch's envelope is checked here and each record by the store, which names a bad one with the reason.
const batchRecords = z.array(z.unknown().describe('{ id, fields?, remove?, expect? }')).min(1).max(STORE_BATCH_MAX);
export const storePutManyArgs = { ...target, collection: z.string(), records: batchRecords };
/** What the agents' `store_put` takes: one record by id and fields, or many as records. */
export const storePutToolArgs = {
  ...target,
  collection: z.string(),
  id: z.string().optional().describe('One record: its id. Leave out when giving records.'),
  fields: fields.optional().describe(`One record: the fields to set, each value ${STORE_VALUE_WORDS}. A value replaces the field's whole value.`),
  remove: remove.optional().describe('One record: names of fields to take off it. Setting a field to null keeps it, holding null.'),
  expect: expect.describe('One record: its last changedAt, to refuse a concurrent write, or null to refuse an id that already has a record.'),
  records: batchRecords.optional()
    .describe(`Many records at once, up to ${STORE_BATCH_MAX}, each { id, fields?, remove?, expect? }, written in one transaction; any refused are named with the reason and the rest are written.`),
};
export const storeDeleteArgs = { ...target, collection: z.string(), id: z.string().optional() };

export const storeOperation = z.discriminatedUnion('op', [
  z.object({ op: z.literal('list'), ...storeListArgs }).strict(),
  z.object({ op: z.literal('get'), ...storeGetArgs }).strict(),
  z.object({ op: z.literal('put'), ...storePutArgs }).strict(),
  z.object({ op: z.literal('put-many'), ...storePutManyArgs }).strict(),
  z.object({ op: z.literal('delete'), ...storeDeleteArgs }).strict(),
]);

export type StoreOperation = z.infer<typeof storeOperation>;

/** What is wrong with one record of a batch, worded for whoever wrote it; null when it is a record. */
export function batchRecordProblem(raw: unknown): string | null {
  const parsed = storeBatchRecord.safeParse(raw);
  if (parsed.success) return null;
  const issue = parsed.error.issues[0];
  const where = issue?.path.length ? issue.path.join('.') : 'record';
  return `Not a record: ${where}: ${issue?.message ?? 'invalid'}. Give {"id": "...", "fields": {...}} with an optional "remove" (a list of field names) and "expect" (the changedAt read, or null for a new record); a field's value is ${STORE_VALUE_WORDS}.`;
}

const storePutToolObject = z.object(storePutToolArgs);
type PutToolArgs = z.infer<typeof storePutToolObject>;

/** `store_put`'s arguments as the one operation they name: records for many, else id and fields for one. */
export function storePutOperation(args: PutToolArgs): StoreOperation {
  const { records, id, fields, remove, expect, ...target } = args;
  if (records) {
    if (id !== undefined || fields !== undefined || remove !== undefined || expect !== undefined) throw new Refused('Give either records, or id with fields or remove for one record, not both.');
    return { op: 'put-many', ...target, records };
  }
  if (id === undefined || (fields === undefined && remove === undefined)) throw new Refused('Give id and fields (or remove) for one record, or records for many.');
  return { op: 'put', ...target, id, ...(fields ? { fields } : {}), ...(remove ? { remove } : {}), ...(expect === undefined ? {} : { expect }) };
}
export type StoreLocation = 'local' | 'waiting' | 'account';
export const STORE_WAITING = 'This computer has not read the factory store from the account yet. Try again after it finishes syncing.';
