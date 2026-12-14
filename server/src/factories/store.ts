import { STORE_WAITING, type StoreLocation, type StoreOperation } from '../shared/factory-store-operations.ts';
import { sameFields } from '../shared/arrangement.ts';
import { mergeStoreItems, storeItemDeleted, storeItemRecord, storeItemStamp, storeItemWritten, type StoreAddress, type StoreCursor, type StoreFeedItem, type StoreItem, type StoredStoreItem } from '../shared/factory-store-replica.ts';
import type { Persistence } from '../persistence/types.ts';
import { Refused } from '../refused.ts';
import {
  STORE_EXPECT_PROBLEM, STORE_NAME_PROBLEM, STORE_PAGE_MAX, storeBudgetProblem, storeName, storeRecordProblem,
  type StoreQuery, type StoreRecord, type StoreValue,
} from '../shared/factory-store.ts';

function requireName(name: string): void {
  if (!storeName(name)) throw new Refused(STORE_NAME_PROBLEM);
}

/** Local operations. The caller resolves a factory and its access before using these. */
export class FactoryStore {
  private readonly listeners = new Set<() => void>();

  onWrite(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private wrote(): void {
    for (const listener of this.listeners) listener();
  }

  constructor(private readonly db: Persistence, private readonly now = Date.now) {}

  collections(factory: string) {
    return this.db.storeCollections(factory);
  }

  collected(factory: string) {
    return this.db.storeCollected(factory);
  }

  async list(factory: string, collection: string, query: Partial<StoreQuery> = {}) {
    requireName(collection);
    if (query.sort !== undefined) requireName(query.sort);
    if (query.filter) requireName(query.filter.field);
    const limit = query.limit ?? STORE_PAGE_MAX;
    const offset = query.offset ?? 0;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > STORE_PAGE_MAX || !Number.isSafeInteger(offset) || offset < 0) {
      throw new Refused(`Use a nonnegative page offset and a page size from 1 to ${STORE_PAGE_MAX}.`);
    }
    return this.db.storeRecords(factory, collection, { ...query, limit, offset });
  }

  async get(factory: string, collection: string, id: string) {
    requireName(collection);
    requireName(id);
    return this.db.storeRecord(factory, collection, id);
  }

  async put(factory: string, collection: string, id: string, fields: Readonly<Record<string, StoreValue>>, writer: string, expect?: number, onCreate?: Readonly<Record<string, StoreValue>>) {
    requireName(collection);
    requireName(id);
    const record = await this.db.transaction(async (tx) => {
      const previous = await tx.storeRecord(factory, collection, id);
      if (expect !== undefined && previous?.changedAt !== expect) throw new Refused(STORE_EXPECT_PROBLEM);
      const item = await tx.storeItem(factory, collection, id);
      const changedAt = Math.max(this.now(), (previous?.changedAt ?? 0) + 1, storeItemStamp(item?.fields ?? {}) + 1);
      const next: StoreRecord = {
        id, fields: { ...(previous?.fields ?? onCreate), ...fields }, madeAt: previous?.madeAt ?? changedAt, changedAt, writer,
      };
      const problem = storeRecordProblem(collection, next) ?? storeBudgetProblem(await tx.storeUsage(factory, collection), previous, next);
      if (problem) throw new Refused(problem);
      await tx.putStoreRecord(factory, collection, next);
      const address = { factory, collection, id };
      const baseline = item?.fields ?? (previous ? storeItemWritten(address, {}, previous, previous.fields).fields : {});
      await tx.putStoreItem({ ...storeItemWritten(address, baseline, next, previous ? fields : next.fields), remoteId: item?.remoteId, seenAtScan: item?.seenAtScan, pending: true, reason: item?.reason ?? null });
      return next;
    });
    this.wrote();
    return record;
  }

  async delete(factory: string, collection: string, id?: string) {
    requireName(collection);
    if (id !== undefined) requireName(id);
    const count = await this.db.transaction(async (tx) => {
      const remove = async (record: StoreRecord) => {
        const at = Math.max(this.now(), record.changedAt + 1);
        await tx.putStoreItem({ ...storeItemDeleted({ factory, collection, id: record.id }, at), pending: true, reason: null });
      };
      if (id !== undefined) {
        const record = await tx.storeRecord(factory, collection, id);
        if (record) await remove(record);
      } else {
        for (let offset = 0; ; offset += STORE_PAGE_MAX) {
          const records = await tx.storeRecords(factory, collection, { limit: STORE_PAGE_MAX, offset });
          for (const record of records) await remove(record);
          if (records.length < STORE_PAGE_MAX) break;
        }
      }
      return tx.deleteStoreRecords(factory, collection, id);
    });
    if (count > 0) this.wrote();
    return count;
  }

  async operate(factory: string, input: StoreOperation, writer: string, location: StoreLocation): Promise<unknown> {
    if (location === 'waiting') throw new Refused(STORE_WAITING);
    if (input.op === 'list' && input.collection === undefined) {
      return { location, collections: await this.collections(factory) };
    }
    const collection = input.collection!;
    if (input.op === 'delete') return { location, deleted: await this.delete(factory, collection, input.id) };
    const records = input.op === 'list'
      ? await this.list(factory, collection, input)
      : [input.op === 'put'
        ? await this.put(factory, collection, input.id, input.fields, writer, input.expect)
        : await this.get(factory, collection, input.id)].filter((record): record is StoreRecord => record !== null);
    const pending = location === 'account' ? await this.db.storePendingStatus(factory, collection, records.map(({ id }) => id)) : [];
    const reasons = new Map(pending.map(({ id, reason }) => [id, reason]));
    const data = records.map((record) => ({
      ...record,
      sync: location === 'local' ? { state: 'local' }
        : reasons.has(record.id) ? { state: 'not-synced', reason: reasons.get(record.id) ?? 'Waiting to sync with Kestrel Connect.' }
          : { state: 'synced' },
    }));
    return input.op === 'list' ? { location, records: data } : { location, record: data[0] ?? null };
  }

  item({ factory, collection, id }: StoreAddress) {
    return this.db.storeItem(factory, collection, id);
  }

  pending(factory: string, limit: number, after?: StoreAddress) {
    return this.db.pendingStoreItems(factory, limit, after);
  }

  /** A write that lands during upload still owes its newer fields. */
  async delivered(item: StoreItem, remoteId: string, reason: string | null): Promise<void> {
    await this.db.transaction(async (tx) => {
      const latest = await tx.storeItem(item.factory, item.collection, item.id);
      if (!latest || !latest.pending) return;
      const matches = sameFields(item.fields, latest.fields);
      await tx.putStoreItem({ ...latest, remoteId: reason ? latest.remoteId : remoteId, pending: !matches || reason !== null, reason });
    });
  }

  async cursor(list: string): Promise<StoreCursor> {
    const setting = await this.db.getSetting(`factory-store-cursor:${list}`);
    return setting ? JSON.parse(setting) as StoreCursor : { seq: 0, ready: false };
  }

  async restoreSharing(factory: string, list: string, at: number, owner: boolean): Promise<StoreCursor> {
    const cursor = { seq: 0, ready: false, restoredAt: at };
    await this.db.transaction(async (tx) => {
      if (owner) await tx.queueLiveStoreItems(factory);
      await tx.putSetting(`factory-store-cursor:${list}`, JSON.stringify(cursor));
    });
    return cursor;
  }

  /** The cursor is checkpointed in the transaction that applies its batch. */
  async takeIn(factoryId: string, items: readonly StoreFeedItem[], checkpoint?: { list: string; cursor: StoreCursor; doneScan?: number }): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      let conflicts = false;
      for (const { remoteId, item: incoming } of items) {
        if (!incoming) {
          const local = await tx.storeItemByRemoteId(factoryId, remoteId);
          if (local?.pending) {
            await tx.putStoreItem({ ...local, remoteId: undefined });
          } else if (local) {
            await tx.deleteStoreItem(factoryId, local.collection, local.id);
            await tx.deleteStoreRecords(factoryId, local.collection, local.id);
          }
          continue;
        }
        const { factory, collection, id } = incoming;
        const local = await tx.storeItem(factory, collection, id);
        const merged = local ? mergeStoreItems(local, incoming) : incoming;
        const record = storeItemRecord(merged);
        const pending = !sameFields(incoming.fields, merged.fields);
        const seenAtScan = checkpoint?.doneScan ?? checkpoint?.cursor.scan ?? local?.seenAtScan;
        const invalidMerge = local && record && storeRecordProblem(collection, record);
        if (invalidMerge) {
          conflicts = true;
          await tx.putStoreItem({ ...local, remoteId, seenAtScan, pending: true, reason: `The changes on two computers exceed a record limit. ${invalidMerge}` });
          continue;
        }
        const next: StoredStoreItem = { ...merged, remoteId, seenAtScan, pending, reason: pending ? local?.reason ?? null : null };
        await tx.putStoreItem(next);
        if (record) await tx.putStoreRecord(factory, collection, record);
        else await tx.deleteStoreRecords(factory, collection, id);
      }
      if (checkpoint) {
        if (checkpoint.doneScan !== undefined) await tx.pruneStoreReplica(factoryId, checkpoint.doneScan);
        await tx.putSetting(`factory-store-cursor:${checkpoint.list}`, JSON.stringify(checkpoint.cursor));
      }
      return conflicts;
    });
  }
}
