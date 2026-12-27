import { textHasKey } from '@kestrel/agent-contract/connect';
import { mergeFields, type Fields, type Stamped } from '@kestrel/agent-contract/sidebar';
import { STORE_REMOVED_MAX, storeName, storeRecordProblem, storeValueProblem, type StoreRecord, type StoreValue } from '@kestrel/agent-contract/factories';

export interface StoreAddress {
  factory: string;
  collection: string;
  id: string;
}

export interface StoreItem extends StoreAddress {
  fields: Fields;
}

/** One change of the account's store: the record as it is now, null when it is gone, or one this version cannot read. */
export type StoreFeedItem = { remoteId: string; item: StoreItem | null | 'unreadable' };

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
/** A field taken off the record, stamped with when. A key of its own: null is a value a field can hold. */
const REMOVED = 'removed:';

export function storeItemRecord(item: StoreItem): StoreRecord | null {
  const { fields } = item;
  const write = fields[WRITE];
  const deleted = fields[DELETED]?.[0] ?? 0;
  if (!write || write[0] <= deleted || typeof write[1] !== 'string') return null;
  const made = fields[CREATED];
  return {
    id: item.id,
    fields: Object.fromEntries(Object.entries(fields).flatMap(([name, [at, value]]) =>
      name.startsWith(VALUE) && at > deleted && at > (fields[REMOVED + name.slice(VALUE.length)]?.[0] ?? 0) ? [[name.slice(VALUE.length), value as StoreValue]] : [])),
    madeAt: made && made[0] > deleted && typeof made[1] === 'number' ? made[1] : write[0],
    changedAt: write[0],
    writer: write[1],
  };
}

/**
 * The fields that still say something: none older than the record's delete, and per name either its value or its
 * removal, whichever is later (a removal wins a tie). Only the newest removals are kept.
 */
function settled(fields: Fields): Fields {
  const deleted = fields[DELETED]?.[0] ?? 0;
  const live = Object.entries(fields).filter(([name, [at]]) => {
    if (name === DELETED) return true;
    if (at <= deleted) return false;
    if (name.startsWith(VALUE)) return at > (fields[REMOVED + name.slice(VALUE.length)]?.[0] ?? 0);
    if (name.startsWith(REMOVED)) return at >= (fields[VALUE + name.slice(REMOVED.length)]?.[0] ?? 0);
    return true;
  });
  const removed = live.filter(([name]) => name.startsWith(REMOVED));
  if (removed.length <= STORE_REMOVED_MAX) return Object.fromEntries(live);
  const forgotten = new Set(removed.sort(([a, [x]], [b, [y]]) => y - x || (a < b ? -1 : 1)).slice(STORE_REMOVED_MAX).map(([name]) => name));
  return Object.fromEntries(live.filter(([name]) => !forgotten.has(name)));
}

/** Delete masks older writes. A later recreation retains the delete stamp so delayed fields stay deleted. */
export function mergeStoreItems(left: StoreItem, right: StoreItem): StoreItem {
  return { factory: left.factory, collection: left.collection, id: left.id, fields: settled(mergeFields([left.fields, right.fields])) };
}

export function storeItemWritten(address: StoreAddress, previous: Fields, next: StoreRecord, changed: Readonly<Record<string, StoreValue>>, removed: readonly string[] = []): StoreItem {
  const at = next.changedAt;
  return { ...address, fields: settled({
    ...previous,
    [WRITE]: [at, next.writer],
    [CREATED]: [at, next.madeAt],
    ...Object.fromEntries(Object.entries(changed).map(([name, value]) => [VALUE + name, [at, value] as const])),
    ...Object.fromEntries(removed.map((name) => [REMOVED + name, [at, true] as const])),
  }) };
}

export function storeItemDeleted(address: StoreAddress, at: number): StoreItem {
  return { ...address, fields: { [DELETED]: [at, true] } };
}

export function storeItemStamp(fields: Fields): number {
  return Math.max(fields[WRITE]?.[0] ?? 0, fields[DELETED]?.[0] ?? 0);
}

const isStamped = (raw: unknown): raw is Stamped =>
  Array.isArray(raw) && raw.length === 2 && typeof raw[0] === 'number' && Number.isFinite(raw[0]) && raw[0] >= 0 && storeValueProblem(raw[1]) === null;

/**
 * A peer's sealed body, which still has to meet the store's field and key rules; null when this version cannot read all
 * of it. Nothing is ever dropped from it: a record taken in part would be written back without the rest.
 */
export function asStoreItem(raw: unknown): StoreItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const { factory, collection, id, fields } = raw as Partial<StoreItem>;
  if (typeof factory !== 'string' || typeof collection !== 'string' || typeof id !== 'string' ||
      !storeName(collection) || !storeName(id) || textHasKey(collection) || textHasKey(id)) return null;
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return null;
  const names = Object.keys(fields);
  if (!names.length || !names.every((name) => name === WRITE || name === CREATED || name === DELETED ||
      [VALUE, REMOVED].some((prefix) => name.startsWith(prefix) && storeName(name.slice(prefix.length))))) return null;
  if (names.some((name) => name.startsWith(REMOVED) && textHasKey(name.slice(REMOVED.length)))) return null;
  if (!Object.values(fields).every(isStamped)) return null;
  if (names.some((name) => (name === DELETED || name.startsWith(REMOVED)) && fields[name]![1] !== true)) return null;
  if (fields[CREATED] && (typeof fields[CREATED][1] !== 'number' || !Number.isSafeInteger(fields[CREATED][1]))) return null;
  const stamp = storeItemStamp(fields);
  if (Object.values(fields).some(([at]) => at > stamp)) return null;
  const item = { factory, collection, id, fields };
  const record = storeItemRecord(item);
  if (record) return storeRecordProblem(collection, record) ? null : item;
  return names.length === 1 && fields[DELETED] ? item : null;
}

export interface StoreCursor {
  seq: number;
  ready: boolean;
  readAt?: number;
  restoredAt?: number;
  scan?: number;
}
