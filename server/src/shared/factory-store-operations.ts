import { z } from 'zod';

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
};

export const storeGetArgs = { ...target, collection: z.string(), id: z.string() };
export const storePutArgs = { ...storeGetArgs, fields: z.record(z.string(), value), expect: z.number().optional() };
export const storeDeleteArgs = { ...target, collection: z.string(), id: z.string().optional() };

export const storeOperation = z.discriminatedUnion('op', [
  z.object({ op: z.literal('list'), ...storeListArgs }).strict(),
  z.object({ op: z.literal('get'), ...storeGetArgs }).strict(),
  z.object({ op: z.literal('put'), ...storePutArgs }).strict(),
  z.object({ op: z.literal('delete'), ...storeDeleteArgs }).strict(),
]);

export type StoreOperation = z.infer<typeof storeOperation>;
export type StoreLocation = 'local' | 'waiting' | 'account';
export const STORE_WAITING = 'This computer has not read the factory store from the account yet. Try again after it finishes syncing.';
