import { z } from 'zod';
import { STORE_BATCH_MAX, STORE_FIELDS_MAX } from './factory-store.ts';
import { Refused } from '../core/refused.ts';

const value = z.union([z.string(), z.number().finite(), z.boolean(), z.array(z.string())]);
const target = { factory: z.string().optional() };

export const storeListArgs = {
  ...target,
  collection: z.string().optional(),
  filter: z.union([
    z.object({ field: z.string(), equals: value }).strict(),
    z.object({ field: z.string(), set: z.boolean() }).strict(),
  ]).optional(),
  changedSince: z.number().nonnegative().optional(),
  sort: z.string().optional(),
  descending: z.boolean().optional(),
  offset: z.number().optional(),
  limit: z.number().optional(),
  fields: z.array(z.string()).max(STORE_FIELDS_MAX).optional()
    .describe('Only these fields of each record. An empty list gives only ids and changedAt.'),
  count: z.boolean().optional().describe('Only how many records match, with no records.'),
};

export const storeGetArgs = { ...target, collection: z.string(), id: z.string() };
export const storePutArgs = { ...storeGetArgs, fields: z.record(z.string(), value), expect: z.number().optional() };
/** One record of a batch write. Checked per record by the store (`storeBatchRecord`), so one bad record refuses only itself. */
export const storeBatchRecord = z.object({ id: z.string(), fields: z.record(z.string(), value), expect: z.number().optional() }).strict();
// The batch's envelope is checked here and each record by the store, which names a bad one with the reason.
const batchRecords = z.array(z.unknown().describe('{ id, fields, expect? }')).min(1).max(STORE_BATCH_MAX);
export const storePutManyArgs = { ...target, collection: z.string(), records: batchRecords };
/** What the agents' `store_put` takes: one record by id and fields, or many as records. */
export const storePutToolArgs = {
  ...target,
  collection: z.string(),
  id: z.string().optional().describe('One record: its id. Leave out when giving records.'),
  fields: z.record(z.string(), value).optional().describe('One record: the fields to set.'),
  expect: z.number().optional().describe('One record: its last changedAt, to refuse a concurrent write.'),
  records: batchRecords.optional()
    .describe(`Many records at once, up to ${STORE_BATCH_MAX}, each { id, fields, expect? }, written in one transaction; any refused are named with the reason and the rest are written.`),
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
  return `Not a record: ${where}: ${issue?.message ?? 'invalid'}. Give {"id": "...", "fields": {...}} with an optional "expect"; a field is a string, number, true or false, or a list of strings.`;
}

const storePutToolObject = z.object(storePutToolArgs);
type PutToolArgs = z.infer<typeof storePutToolObject>;

/** `store_put`'s arguments as the one operation they name: records for many, else id and fields for one. */
export function storePutOperation(args: PutToolArgs): StoreOperation {
  const { records, id, fields, expect, ...target } = args;
  if (records) {
    if (id !== undefined || fields !== undefined || expect !== undefined) throw new Refused('Give either records, or id and fields for one record, not both.');
    return { op: 'put-many', ...target, records };
  }
  if (id === undefined || fields === undefined) throw new Refused('Give id and fields for one record, or records for many.');
  return { op: 'put', ...target, id, fields, ...(expect === undefined ? {} : { expect }) };
}
export type StoreLocation = 'local' | 'waiting' | 'account';
export const STORE_WAITING = 'This computer has not read the factory store from the account yet. Try again after it finishes syncing.';
