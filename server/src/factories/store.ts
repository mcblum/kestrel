import { STORE_WAITING, batchRecordProblem, type StoreLocation, type StoreOperation } from '@kestrel/agent-contract/shared/factory-store-operations';
import { sameFields } from '@kestrel/agent-contract/shared/arrangement';
import { mergeStoreItems, storeItemDeleted, storeItemRecord, storeItemStamp, storeItemWritten, type StoreAddress, type StoreCursor, type StoreFeedItem, type StoreItem, type StoredStoreItem } from '../shared/factory-store-replica.ts';
import type { Persistence } from '../persistence/types.ts';
import { Refused } from '@kestrel/agent-contract/refused';
import {
  STORE_BATCH_MAX, STORE_EXPECT_PROBLEM, STORE_NAME_PROBLEM, STORE_PAGE_MAX, storeBudgetProblem, storeName, storeRecordProblem,
  type StoreCountQuery, type StoreQuery, type StoreRecord, type StoreValue,
} from '@kestrel/agent-contract/shared/factory-store';

/** One record of a write: its id, the fields to set, and optionally the changedAt it was read at. */
export interface StorePut {
  id: string;
  fields: Readonly<Record<string, StoreValue>>;
  expect?: number;
}

export interface StoreBatchResult {
  written: { id: string; changedAt: number }[];
  refused: { id: string; reason: string }[];
}

function requireName(name: string): void {
  if (!storeName(name)) throw new Refused(STORE_NAME_PROBLEM);
}

/** Local operations. The caller resolves a factory and its access before using these. */
const UNSETTLED_SETTING = 'factory-store-unsettled';
/** One factory's writes not yet settled: the ids sent under each epoch. */
export type UnsettledWrites = { epoch?: number; ids: string[] }[];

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

  async count(factory: string, collection: string, query: StoreCountQuery = {}): Promise<number> {
    requireName(collection);
    if (query.filter) requireName(query.filter.field);
    return this.db.storeCount(factory, collection, { filter: query.filter, changedSince: query.changedSince });
  }

  async get(factory: string, collection: string, id: string) {
    requireName(collection);
    requireName(id);
    return this.db.storeRecord(factory, collection, id);
  }

  async put(factory: string, collection: string, id: string, fields: Readonly<Record<string, StoreValue>>, writer: string, expect?: number, onCreate?: Readonly<Record<string, StoreValue>>) {
    requireName(collection);
    requireName(id);
    const record = await this.db.transaction((tx) => this.putIn(tx, factory, collection, { id, fields, expect }, writer, onCreate));
    this.wrote();
    return record;
  }

  /**
   * Many records in one transaction: each is checked as `put` checks one, against the collection as the batch has left
   * it; a refused one is named with its reason and the rest are written.
   */
  async putMany(factory: string, collection: string, records: readonly unknown[], writer: string): Promise<StoreBatchResult> {
    requireName(collection);
    if (records.length < 1 || records.length > STORE_BATCH_MAX) throw new Refused(`Give from 1 to ${STORE_BATCH_MAX} records in one write.`);
    const result = await this.db.transaction(async (tx) => {
      const written: { id: string; changedAt: number }[] = [];
      const refused: { id: string; reason: string }[] = [];
      for (const [at, raw] of records.entries()) {
        const problem = batchRecordProblem(raw);
        const given = (raw as { id?: unknown } | null)?.id;
        if (problem) {
          refused.push({ id: typeof given === 'string' ? given : `(record ${at + 1})`, reason: problem });
          continue;
        }
        const record = raw as StorePut;
        try {
          requireName(record.id);
          const next = await this.putIn(tx, factory, collection, record, writer);
          written.push({ id: next.id, changedAt: next.changedAt });
        } catch (error) {
          if (!(error instanceof Refused)) throw error;
          refused.push({ id: record.id, reason: error.message });
        }
      }
      return { written, refused };
    });
    if (result.written.length) this.wrote();
    return result;
  }

  /** One record's write inside the caller's transaction. Every check comes before anything is written. */
  private async putIn(tx: Persistence, factory: string, collection: string, { id, fields, expect }: StorePut, writer: string, onCreate?: Readonly<Record<string, StoreValue>>): Promise<StoreRecord> {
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
    if (input.op === 'put-many') return { location, ...await this.putMany(factory, collection, input.records, writer) };
    if (input.op === 'list' && input.count) return { location, count: await this.count(factory, collection, input) };
    if (input.op === 'list') {
      // A page is read by agents and scripts alike: each record is its id, changedAt and the fields asked for, and only
      // the records not yet synced are named, once, rather than a sync state on every record.
      const records = await this.list(factory, collection, input);
      const notSynced = location === 'account' ? await this.notSynced(factory, collection, records.map(({ id }) => id)) : [];
      const pick = input.fields ? new Set(input.fields) : null;
      return {
        location,
        records: records.map(({ id, changedAt, fields }) => ({
          id, changedAt, fields: pick ? Object.fromEntries(Object.entries(fields).filter(([name]) => pick.has(name))) : fields,
        })),
        ...(notSynced.length ? { notSynced } : {}),
      };
    }
    const record = input.op === 'put'
      ? await this.put(factory, collection, input.id, input.fields, writer, input.expect)
      : await this.get(factory, collection, input.id);
    if (!record) return { location, record: null };
    const [pending] = location === 'account' ? await this.notSynced(factory, collection, [record.id]) : [];
    const sync = location === 'local' ? { state: 'local' } : pending ? { state: 'not-synced', reason: pending.reason } : { state: 'synced' };
    return { location, record: { ...record, sync } };
  }

  private async notSynced(factory: string, collection: string, ids: readonly string[]): Promise<{ id: string; reason: string }[]> {
    const pending = await this.db.storePendingStatus(factory, collection, ids);
    return pending.map(({ id, reason }) => ({ id, reason: reason ?? 'Waiting to sync with Kestrel Connect.' }));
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

  /**
   * Per factory, the ids of records sent to Kestrel Connect under an epoch not yet confirmed current after the write
   * (factory-store-sync.ts): kept here, through a restart, until the next marker read settles them.
   */
  async unsettledWrites(): Promise<Record<string, UnsettledWrites>> {
    const setting = await this.db.getSetting(UNSETTLED_SETTING);
    return setting ? JSON.parse(setting) as Record<string, UnsettledWrites> : {};
  }

  /** Adds ids sent under `epoch`; ids under another epoch are kept until settled, never dropped. */
  async noteUnsettled(factory: string, epoch: number | undefined, ids: readonly string[]): Promise<void> {
    if (!ids.length) return;
    await this.db.transaction(async (tx) => {
      const all = JSON.parse(await tx.getSetting(UNSETTLED_SETTING) ?? '{}') as Record<string, UnsettledWrites>;
      const loose = all[factory] ?? [];
      const at = loose.findIndex((entry) => entry.epoch === epoch);
      const next = at < 0 ? [...loose, { epoch, ids: [...ids] }] : loose.map((entry, i) => i === at ? { epoch, ids: [...new Set([...entry.ids, ...ids])] } : entry);
      await tx.putSetting(UNSETTLED_SETTING, JSON.stringify({ ...all, [factory]: next }));
    });
  }

  /** Forgets a factory's unsettled ids, those under `epoch` only when given. */
  async clearUnsettled(factory: string, epoch?: { epoch: number | undefined }): Promise<void> {
    await this.db.transaction(async (tx) => {
      const all = JSON.parse(await tx.getSetting(UNSETTLED_SETTING) ?? '{}') as Record<string, UnsettledWrites>;
      if (!all[factory]) return;
      const left = epoch ? all[factory]!.filter((entry) => entry.epoch !== epoch.epoch) : [];
      const { [factory]: _gone, ...rest } = all;
      const next = left.length ? { ...rest, [factory]: left } : rest;
      if (Object.keys(next).length) await tx.putSetting(UNSETTLED_SETTING, JSON.stringify(next));
      else await tx.deleteSetting(UNSETTLED_SETTING);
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
