import { textHasKey } from '@kestrel/agent-contract/shared/setup-record';
import { asFields, mergeFields, type Fields } from '@kestrel/agent-contract/shared/arrangement';
import { storeName, storeRecordProblem, type StoreRecord, type StoreValue } from '@kestrel/agent-contract/shared/factory-store';

export interface StoreAddress {
  factory: string;
  collection: string;
  id: string;
}

export interface StoreItem extends StoreAddress {
  fields: Fields;
}

export type StoreFeedItem = { remoteId: string; item: StoreItem | null };

export interface StoredStoreItem extends StoreItem {
  remoteId?: string;
  seenAtScan?: number;
  pending: boolean;
  reason: string | null;
}

const WRITE = 'write';
const CREATED = 'created';
const DELETED = 'deleted';
const VALUE = 'field:';

export function storeItemRecord(item: StoreItem): StoreRecord | null {
  const { fields } = item;
  const write = fields[WRITE];
  const deleted = fields[DELETED]?.[0] ?? 0;
  if (!write || write[0] <= deleted || typeof write[1] !== 'string') return null;
  const made = fields[CREATED];
  return {
    id: item.id,
    fields: Object.fromEntries(Object.entries(fields).flatMap(([name, [at, value]]) =>
      name.startsWith(VALUE) && at > deleted ? [[name.slice(VALUE.length), value as StoreValue]] : [])),
    madeAt: made && made[0] > deleted && typeof made[1] === 'number' ? made[1] : write[0],
    changedAt: write[0],
    writer: write[1],
  };
}

/** Delete masks older writes. A later recreation retains the delete stamp so delayed fields stay deleted. */
export function mergeStoreItems(left: StoreItem, right: StoreItem): StoreItem {
  const fields = mergeFields([left.fields, right.fields]);
  const deleted = fields[DELETED]?.[0] ?? 0;
  return { factory: left.factory, collection: left.collection, id: left.id, fields: Object.fromEntries(
    Object.entries(fields).filter(([name, stamp]) => name === DELETED || stamp[0] > deleted),
  ) };
}

export function storeItemWritten(address: StoreAddress, previous: Fields, next: StoreRecord, changed: Readonly<Record<string, StoreValue>>): StoreItem {
  const at = next.changedAt;
  const fields: Fields = {
    ...previous,
    [WRITE]: [at, next.writer],
    [CREATED]: [at, next.madeAt],
    ...Object.fromEntries(Object.entries(changed).map(([name, value]) => [VALUE + name, [at, value]])),
  };
  return { ...address, fields };
}

export function storeItemDeleted(address: StoreAddress, at: number): StoreItem {
  return { ...address, fields: { [DELETED]: [at, true] } };
}

export function storeItemStamp(fields: Fields): number {
  return Math.max(fields[WRITE]?.[0] ?? 0, fields[DELETED]?.[0] ?? 0);
}

/** A peer's sealed body still has to meet the store's field and key rules. */
export function asStoreItem(raw: unknown): StoreItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const { factory, collection, id, fields: stamped } = raw as Partial<StoreItem>;
  if (typeof factory !== 'string' || typeof collection !== 'string' || typeof id !== 'string' ||
      !storeName(collection) || !storeName(id) || !stamped) return null;
  if (typeof stamped !== 'object' || textHasKey(collection) || textHasKey(id)) return null;
  if (Object.keys(stamped).some((name) => name !== WRITE && name !== CREATED && name !== DELETED &&
      (!name.startsWith(VALUE) || !storeName(name.slice(VALUE.length))))) return null;
  const fields = asFields(stamped);
  if (fields[DELETED] && fields[DELETED][1] !== true) return null;
  if (fields[CREATED] && (typeof fields[CREATED][1] !== 'number' || !Number.isSafeInteger(fields[CREATED][1]))) return null;
  const stamp = storeItemStamp(fields);
  if (Object.values(fields).some(([at]) => at > stamp)) return null;
  if (Object.keys(fields).length === 0 || Object.keys(fields).length !== Object.keys(stamped).length) return null;
  const item = { factory, collection, id, fields };
  const record = storeItemRecord(item);
  if (record) return storeRecordProblem(collection, record) ? null : item;
  return Object.keys(fields).length === 1 && fields[DELETED]?.[1] === true ? item : null;
}


export interface StoreCursor {
  seq: number;
  ready: boolean;
  readAt?: number;
  restoredAt?: number;
  scan?: number;
}
