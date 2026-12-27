import { createHash } from 'node:crypto';
import { STORE_WAITING, batchRecordProblem, storeUnreadableNotice, type StoreLocation, type StoreOperation } from '@kestrel/agent-contract/factories';
import { sameFields } from '@kestrel/agent-contract/sidebar';
import { mergeStoreItems, storeItemDeleted, storeItemRecord, storeItemStamp, storeItemWritten, type StoreAddress, type StoreCursor, type StoreFeedItem, type StoreItem, type StoredStoreItem } from '../shared/factory-store-replica.ts';
import type { StoreDeleteAnswer, StoreRead } from '@kestrel/factories';
import type { Persistence } from '../persistence/types.ts';
import { Refused } from '@kestrel/agent-contract/core';
import {
  STORE_BATCH_BYTES_MAX, STORE_BATCH_MAX, STORE_EXPECT_PROBLEM, STORE_NAMES_UNKNOWN, STORE_NAME_PROBLEM, STORE_PAGE_BYTES_MAX, STORE_PAGE_MAX, STORE_UPDATE_NEEDED,
  canonicalStoreJson, storeBudgetProblem, storeExistsProblem, storeChangeProblem, storeName, storeRecordProblem, storeValueProblem,
  type StoreCountQuery, type StoreQuery, type StoreRecord, type StoreValue,
} from '@kestrel/agent-contract/factories';

/** One record of a write: its id, the fields to set, the names of those to remove, and optionally the changedAt it was read at, or null when it must not be there yet. */
export interface StorePut {
  id: string;
  fields?: Readonly<Record<string, StoreValue>>;
  remove?: readonly string[];
  expect?: number | null;
}

/** A record's revision: of everything in it, so a field that a sync merged under a later write counts too (StoreRead). */
export const storeRevision = (record: StoreRecord): string => createHash('sha256').update(canonicalStoreJson(record)).digest('base64url').slice(0, 22);
export const storeRead = (record: StoreRecord): StoreRead => ({ ...record, revision: storeRevision(record) });

/** A write as the Data page asks for it: `read` is the revision it was made over, or null for a record that must not be there yet. */
export type StoreEdit = Omit<StorePut, 'expect'> & { read: string | null; /** Only when the collection is not there yet: this makes it. */ newCollection?: boolean };

/** A write that expected another revision of its record, or none: `record` is what the store has now, null when it is gone. */
export class StoreConflict extends Refused {
  readonly record: StoreRecord | null;
  constructor(message: string, record: StoreRecord | null) {
    super(message);
    this.record = record;
  }
}

/** A write that was to make its collection, which is there: `record` is what that holds under the id. */
export class StoreCollectionExists extends Refused {
  readonly record: StoreRecord | null;
  constructor(collection: string, record: StoreRecord | null) {
    super(`There is already a collection "${collection}". Choose another name.`);
    this.record = record;
  }
}

export interface StoreBatchResult {
  written: { id: string; changedAt: number }[];
  refused: { id: string; reason: string }[];
}

function requireFilter({ filter }: StoreCountQuery): void {
  if (!filter) return;
  requireName(filter.field);
  const problem = 'equals' in filter ? storeValueProblem(filter.equals) : null;
  if (problem) throw new Refused(problem);
}

function requireName(name: string): void {
  if (!storeName(name)) throw new Refused(STORE_NAME_PROBLEM);
}

/** Local operations. The caller resolves a factory and its access before using these. */
const UNSETTLED_SETTING = 'factory-store-unsettled';
const unreadableSetting = (factory: string) => `factory-store-unreadable:${factory}`;
/** One factory's writes not yet settled: the ids sent under each epoch. */
export type UnsettledWrites = { epoch?: number; ids: string[] }[];

export class FactoryStore {
  private readonly listeners = new Set<() => void>();

  onWrite(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private wrote(factory: string, collection: string): void {
    for (const listener of this.listeners) listener();
    this.changed(factory, [collection]);
  }

  private readonly changeListeners = new Set<(factory: string) => void>();
  /** A number per factory (`f`) and collection (`f/c`), taken from one count, so none ever repeats while Kestrel runs. */
  private readonly revisions = new Map<string, number>();
  private revisionCount = 0;

  /** Anything a reader of the store sees changed, here or by sync: records, what is still to sync, or how much was read. */
  onChange(listener: (factory: string) => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  /** Moves whenever the collection may have changed: what was made of its records holds only while this does. */
  revision(factory: string, collection: string): number {
    return Math.max(this.revisions.get(factory) ?? 0, this.revisions.get(`${factory}/${collection}`) ?? 0);
  }

  /** `collections` null: any of them may have changed. Called once the change is stored. */
  private changed(factory: string, collections: readonly string[] | null): void {
    const at = ++this.revisionCount;
    if (collections) for (const collection of collections) this.revisions.set(`${factory}/${collection}`, at);
    else this.revisions.set(factory, at);
    for (const listener of this.changeListeners) listener(factory);
  }

  /** The held id a record travels under, or null while this computer cannot say (not connected). The sync gives it. */
  remoteIdOf: ((address: StoreAddress) => string | null) | null = null;

  constructor(private readonly db: Persistence, private readonly now = Date.now) {}

  collections(factory: string) {
    return this.db.storeCollections(factory);
  }

  collected(factory: string) {
    return this.db.storeCollected(factory);
  }

  async list(factory: string, collection: string, query: Partial<StoreQuery> = {}) {
    return (await this.listed(factory, collection, query)).slice(0, query.limit ?? STORE_PAGE_MAX);
  }

  /** A page of records, and one more when there is one after it. */
  private async listed(factory: string, collection: string, query: Partial<StoreQuery>): Promise<StoreRecord[]> {
    requireName(collection);
    if (query.sort !== undefined) requireName(query.sort);
    requireFilter(query);
    const limit = query.limit ?? STORE_PAGE_MAX;
    const offset = query.offset ?? 0;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > STORE_PAGE_MAX || !Number.isSafeInteger(offset) || offset < 0) {
      throw new Refused(`Use a nonnegative page offset and a page size from 1 to ${STORE_PAGE_MAX}.`);
    }
    return this.db.storeRecords(factory, collection, { ...query, limit: limit + 1, offset });
  }

  async count(factory: string, collection: string, query: StoreCountQuery = {}): Promise<number> {
    requireName(collection);
    requireFilter(query);
    return this.db.storeCount(factory, collection, { filter: query.filter, changedSince: query.changedSince });
  }

  async get(factory: string, collection: string, id: string) {
    requireName(collection);
    requireName(id);
    return this.db.storeRecord(factory, collection, id);
  }

  async put(factory: string, collection: string, id: string, fields: Readonly<Record<string, StoreValue>> | undefined, writer: string, expect?: number | null, onCreate?: Readonly<Record<string, StoreValue>>, remove?: readonly string[]) {
    requireName(collection);
    requireName(id);
    const record = await this.db.transaction((tx) => this.putIn(tx, factory, collection, { id, fields, remove, expect }, writer, onCreate));
    this.wrote(factory, collection);
    return record;
  }

  /**
   * Many records in one transaction: each is checked as `put` checks one, against the collection as the batch has left
   * it; a refused one is named with its reason and the rest are written.
   */
  async putMany(factory: string, collection: string, records: readonly unknown[], writer: string): Promise<StoreBatchResult> {
    requireName(collection);
    if (records.length < 1 || records.length > STORE_BATCH_MAX) throw new Refused(`Give from 1 to ${STORE_BATCH_MAX} records in one write.`);
    if (Buffer.byteLength(JSON.stringify(records)) > STORE_BATCH_BYTES_MAX) {
      throw new Refused(`One write can carry up to ${STORE_BATCH_BYTES_MAX / (1024 * 1024)} MB of records. Send them in smaller batches.`);
    }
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
    if (result.written.length) this.wrote(factory, collection);
    return result;
  }

  /** One record's write inside the caller's transaction. Every check comes before anything is written. */
  private async putIn(tx: Persistence, factory: string, collection: string, { id, fields, remove, expect, read }: StorePut & Partial<StoreEdit>, writer: string, onCreate?: Readonly<Record<string, StoreValue>>): Promise<StoreRecord> {
    const change = storeChangeProblem(fields, remove);
    if (change) throw new Refused(change);
    const previous = await tx.storeRecord(factory, collection, id);
    const moved = read !== undefined ? (previous && storeRevision(previous)) !== read : expect !== undefined && (previous?.changedAt ?? null) !== expect;
    if (moved) throw new StoreConflict((read ?? expect ?? null) === null ? storeExistsProblem(collection, id) : STORE_EXPECT_PROBLEM, previous);
    if (!previous && !fields) throw new Refused(`There is no record "${id}" in "${collection}" to remove fields from.`);
    const item = await tx.storeItem(factory, collection, id);
    const changedAt = Math.max(this.now(), (previous?.changedAt ?? 0) + 1, storeItemStamp(item?.fields ?? {}) + 1);
    const gone = new Set(remove);
    const next: StoreRecord = {
      id, fields: Object.fromEntries(Object.entries({ ...(previous?.fields ?? onCreate), ...fields }).filter(([name]) => !gone.has(name))), madeAt: previous?.madeAt ?? changedAt, changedAt, writer,
    };
    const problem = storeRecordProblem(collection, next) ?? storeBudgetProblem(await tx.storeUsage(factory, collection), previous, next);
    if (problem) throw new Refused(problem);
    await tx.putStoreRecord(factory, collection, next);
    const address = { factory, collection, id };
    const baseline = item?.fields ?? (previous ? storeItemWritten(address, {}, previous, previous.fields).fields : {});
    await tx.putStoreItem({ ...storeItemWritten(address, baseline, next, previous ? fields ?? {} : next.fields, [...gone]), remoteId: item?.remoteId, seenAtScan: item?.seenAtScan, pending: true, reason: item?.reason ?? null });
    return next;
  }

  /**
   * A person's edit from the Data page. As `put`, and never over a record the account holds in a form this version
   * cannot read (`account`: the store is the account's), which every other writer leaves to the sync to keep apart.
   */
  async edit(factory: string, collection: string, change: StoreEdit, writer: string, account: boolean): Promise<StoreRecord> {
    requireName(collection);
    requireName(change.id);
    const record = await this.db.transaction(async (tx) => {
      if (change.read === null) await this.requireCollection(tx, { factory, collection, id: change.id }, change.newCollection === true, account);
      if (account) await this.requireReadable(tx, { factory, collection, id: change.id });
      return this.putIn(tx, factory, collection, change, writer);
    });
    this.wrote(factory, collection);
    return record;
  }

  /** A new record's collection: not there yet when `fresh`, and never made by it, asked to or not, where its name may be taken. */
  private async requireCollection(tx: Persistence, { factory, collection, id }: StoreAddress, fresh: boolean, account: boolean): Promise<void> {
    if ((await tx.storeUsage(factory, collection)).collectionRecords) {
      if (fresh) throw new StoreCollectionExists(collection, await tx.storeRecord(factory, collection, id));
      return;
    }
    if (account && await this.namesUnknown(factory, collection, tx)) throw new Refused(STORE_NAMES_UNKNOWN);
  }

  /** Whether the account holds records never read here, whose collections are not known, or one of `collection` that this version cannot read. */
  async namesUnknown(factory: string, collection?: string, db: Persistence = this.db): Promise<boolean> {
    for (const remote of JSON.parse(await db.getSetting(unreadableSetting(factory)) ?? '[]') as string[]) {
      const local = await db.storeItemByRemoteId(factory, remote);
      if (!local || local.collection === collection) return true;
    }
    return false;
  }

  private async requireReadable(tx: Persistence, address: StoreAddress): Promise<void> {
    const item = await tx.storeItem(address.factory, address.collection, address.id);
    if (item?.reason === STORE_UPDATE_NEEDED) throw new Refused(STORE_UPDATE_NEEDED);
    if (item && storeItemRecord(item)) return;
    // Nothing of it here: it may still be one of those the account holds that were never read.
    const unreadable = JSON.parse(await tx.getSetting(unreadableSetting(address.factory)) ?? '[]') as string[];
    if (!unreadable.length) return;
    const remote = item?.remoteId ?? this.remoteIdOf?.(address) ?? null;
    if (remote === null) throw new Refused(`${storeUnreadableNotice(unreadable.length)} While it is not connected to your account, Kestrel cannot tell whether this ID is one of them. Connect it and try again.`);
    if (unreadable.includes(remote)) throw new Refused(STORE_UPDATE_NEEDED);
  }

  /**
   * Deletes exactly these records, each as it was read (its revision), in one transaction. One that changed since, is
   * already gone, or cannot be read whole here is left as it is and named.
   */
  async deleteRead(factory: string, collection: string, records: readonly (readonly [id: string, revision: string])[], account: boolean): Promise<StoreDeleteAnswer> {
    requireName(collection);
    const wanted = new Map(records);
    for (const id of wanted.keys()) requireName(id);
    const answer = await this.db.transaction(async (tx) => {
      const left: StoreDeleteAnswer = { deleted: 0, gone: [], changed: [], unreadable: [] };
      for (const [id, revision] of wanted) {
        const record = await tx.storeRecord(factory, collection, id);
        if (!record) left.gone.push(id);
        else if (storeRevision(record) !== revision) left.changed.push(id);
        else if (account && (await tx.storeItem(factory, collection, id))?.reason === STORE_UPDATE_NEEDED) left.unreadable.push(id);
        else {
          await this.markDeleted(tx, factory, collection, record);
          left.deleted += await tx.deleteStoreRecords(factory, collection, id);
        }
      }
      return left;
    });
    if (answer.deleted) this.wrote(factory, collection);
    return answer;
  }

  private async markDeleted(tx: Persistence, factory: string, collection: string, record: StoreRecord): Promise<void> {
    const at = Math.max(this.now(), record.changedAt + 1);
    await tx.putStoreItem({ ...storeItemDeleted({ factory, collection, id: record.id }, at), pending: true, reason: null });
  }

  async delete(factory: string, collection: string, id?: string) {
    requireName(collection);
    if (id !== undefined) requireName(id);
    const count = await this.db.transaction(async (tx) => {
      if (id !== undefined) {
        const record = await tx.storeRecord(factory, collection, id);
        if (record) await this.markDeleted(tx, factory, collection, record);
      } else {
        for (let offset = 0; ; offset += STORE_PAGE_MAX) {
          const records = await tx.storeRecords(factory, collection, { limit: STORE_PAGE_MAX, offset });
          for (const record of records) await this.markDeleted(tx, factory, collection, record);
          if (records.length < STORE_PAGE_MAX) break;
        }
      }
      return tx.deleteStoreRecords(factory, collection, id);
    });
    if (count > 0) this.wrote(factory, collection);
    return count;
  }

  async operate(factory: string, input: StoreOperation, writer: string, location: StoreLocation): Promise<unknown> {
    if (location === 'waiting') throw new Refused(STORE_WAITING);
    const unreadable = location === 'account' ? (await this.unreadable(factory)).length : 0;
    // Said with every answer that could be missing something, so what is not here is not taken for what does not exist.
    const notice = unreadable ? { notice: storeUnreadableNotice(unreadable) } : {};
    if (input.op === 'list' && input.collection === undefined) {
      return { location, collections: await this.collections(factory), ...notice };
    }
    const collection = input.collection!;
    if (input.op === 'delete') return { location, deleted: await this.delete(factory, collection, input.id) };
    if (input.op === 'put-many') return { location, ...await this.putMany(factory, collection, input.records, writer) };
    if (input.op === 'list' && input.count) return { location, count: await this.count(factory, collection, input), ...notice };
    if (input.op === 'list') {
      // A page is read by agents and scripts alike: each record is its id, changedAt and the fields asked for, and only
      // the records not yet synced are named, once, rather than a sync state on every record.
      const found = await this.listed(factory, collection, input);
      const pick = input.fields ? new Set(input.fields) : null;
      const records: { id: string; changedAt: number; fields: StoreRecord['fields'] }[] = [];
      let bytes = 0;
      for (const { id, changedAt, fields } of found.slice(0, input.limit ?? STORE_PAGE_MAX)) {
        const row = { id, changedAt, fields: pick ? Object.fromEntries(Object.entries(fields).filter(([name]) => pick.has(name))) : fields };
        bytes += Buffer.byteLength(JSON.stringify(row)) + 1;
        if (records.length && bytes > STORE_PAGE_BYTES_MAX) break;
        records.push(row);
      }
      const notSynced = location === 'account' ? await this.notSynced(factory, collection, records.map(({ id }) => id)) : [];
      return {
        location,
        records,
        ...(records.length < found.length ? { next: (input.offset ?? 0) + records.length } : {}),
        ...(notSynced.length ? { notSynced } : {}),
        ...notice,
      };
    }
    const record = input.op === 'put'
      ? await this.put(factory, collection, input.id, input.fields, writer, input.expect, undefined, input.remove)
      : await this.get(factory, collection, input.id);
    if (!record) return { location, record: null, ...notice };
    const [pending] = location === 'account' ? await this.notSynced(factory, collection, [record.id]) : [];
    const sync = location === 'local' ? { state: 'local' } : pending ? { state: 'not-synced', reason: pending.reason } : { state: 'synced' };
    return { location, record: { ...record, sync } };
  }

  async notSynced(factory: string, collection: string, ids: readonly string[]): Promise<{ id: string; reason: string }[]> {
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
    this.changed(item.factory, [item.collection]);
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

  /** The held ids of a factory's records this version cannot read, kept through a restart so an updated Kestrel reads them again. */
  async unreadable(factory: string): Promise<string[]> {
    return JSON.parse(await this.db.getSetting(unreadableSetting(factory)) ?? '[]') as string[];
  }

  /** Forgets unreadable records the service no longer holds. */
  async forgetUnreadable(factory: string, ids: readonly string[]): Promise<void> {
    if (!ids.length) return;
    await this.db.transaction((tx) => this.noteUnreadable(tx, factory, [], ids));
    this.changed(factory, []);
  }

  private async noteUnreadable(tx: Persistence, factory: string, found: readonly string[], cleared: readonly string[]): Promise<void> {
    const setting = await tx.getSetting(unreadableSetting(factory));
    if (!setting && !found.length) return;
    const ids = new Set(JSON.parse(setting ?? '[]') as string[]);
    for (const id of cleared) ids.delete(id);
    for (const id of found) ids.add(id);
    if (ids.size) await tx.putSetting(unreadableSetting(factory), JSON.stringify([...ids]));
    else if (setting) await tx.deleteSetting(unreadableSetting(factory));
  }

  async cursor(list: string): Promise<StoreCursor> {
    const setting = await this.db.getSetting(`factory-store-cursor:${list}`);
    return setting ? JSON.parse(setting) as StoreCursor : { seq: 0, ready: false };
  }

  async restoreSharing(factory: string, list: string, at: number, owner: boolean): Promise<StoreCursor> {
    const cursor = { seq: 0, ready: false, restoredAt: at };
    await this.db.transaction(async (tx) => {
      if (owner) await tx.queueLiveStoreItems(factory);
      // The records come back under new held ids.
      await tx.deleteSetting(unreadableSetting(factory));
      await tx.putSetting(`factory-store-cursor:${list}`, JSON.stringify(cursor));
    });
    this.changed(factory, null);
    return cursor;
  }

  /** The cursor is checkpointed in the transaction that applies its batch. */
  async takeIn(factoryId: string, items: readonly StoreFeedItem[], checkpoint?: { list: string; cursor: StoreCursor; doneScan?: number }): Promise<boolean> {
    const conflicts = await this.db.transaction(async (tx) => {
      let conflicts = false;
      for (const { remoteId, item: incoming } of items) {
        if (incoming === 'unreadable') {
          // What this computer has of it stays as it is, seen by the scan and marked with why it is behind.
          const local = await tx.storeItemByRemoteId(factoryId, remoteId);
          if (local) await tx.putStoreItem({ ...local, reason: STORE_UPDATE_NEEDED, seenAtScan: checkpoint?.doneScan ?? checkpoint?.cursor.scan ?? local.seenAtScan });
          continue;
        }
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
      const unreadable = items.filter(({ item }) => item === 'unreadable').map(({ remoteId }) => remoteId);
      await this.noteUnreadable(tx, factoryId, unreadable, items.map(({ remoteId }) => remoteId));
      if (checkpoint) {
        if (checkpoint.doneScan !== undefined) await tx.pruneStoreReplica(factoryId, checkpoint.doneScan);
        await tx.putSetting(`factory-store-cursor:${checkpoint.list}`, JSON.stringify(checkpoint.cursor));
      }
      return conflicts;
    });
    // A deletion names no collection, and the end of a whole scan can drop records of any.
    const named = items.map(({ item }) => (item && item !== 'unreadable' ? item.collection : null));
    const all = checkpoint?.doneScan !== undefined || named.includes(null);
    this.changed(factoryId, all ? null : [...new Set(named as string[])]);
    return conflicts;
  }
}
