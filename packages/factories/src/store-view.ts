// A factory store's records as its Data page reads them (docs/designs/factories.md, section 15, "The Data page"): what a
// record's paths are, which records a search and a filter match, how they sort, and the short form a table row shows.
// Pure rules over any JSON: nothing here knows a collection, a field or a shape. The server runs them over the whole
// collection a batch at a time (server factories/store-browse.ts); the page draws what they made.
import { canonicalStoreJson, STORE_COLLECTION_RECORDS_MAX, STORE_RECORDS_MAX, type StoreCollection, type StoreLocation, type StoreRecord, type StoreValue } from '@kestrel/agent-contract/factories';

/** What the Data page may ask of a collection. Paths are JSON Pointers into a record's fields (`/target/version`). */
export interface StoreBrowseQuery {
  /** Text looked for in the id, the names of fields at any depth, and the values. */
  search: string;
  /** The path filtered on, `STORE_UNSYNCED` for the records not synced, or '' for no filter. */
  path: string;
  /** '' for any value, `set`, `unset`, or the value itself as `canonicalStoreJson` writes it. */
  is: string;
  /** A path, or '' for when the record last changed. */
  sort: string;
  descending: boolean;
}

/**
 * The most letters each part of a query has once in an address: all four, in any script, stay well inside the 16 KB a
 * server takes of a request's head.
 */
const QUERY_PART_MAX = 3_000;
/** Whether a search, a path or a value is short enough to ask with. */
export const storeQueryFits = (text: string): boolean => text.length * 9 <= QUERY_PART_MAX || (text.length <= QUERY_PART_MAX && new URLSearchParams([['', text]]).toString().length <= QUERY_PART_MAX);

export const STORE_UNSYNCED = ':unsynced';
/** The most paths, and the most values of one path, a filter lists. */
export const STORE_CHOICES_MAX = 500;
/** A value longer than this as JSON is not offered as a filter choice: search finds it. */
const CHOICE_CHARS = 200;
/** Paths looked at before the shallowest `STORE_CHOICES_MAX` of them are kept. */
const PATHS_SEEN_MAX = 5_000;
/** Text of one value in a table row. */
const TEXT_CHARS = 200;
const PREVIEW_ENTRIES = 24;
/** A column holding a longer text than this gets more of the table's width. */
const LONG_CHARS = 24;
/** The most fields a page of a flat collection carries; the table shows those that fit. */
const COLUMNS_MAX = 12;
/** What one row's preview may show of nested lists and objects, in letters, and of one text in them. */
const NESTED_CHARS = 500;
const NESTED_TEXT_CHARS = 60;
const NESTED_DEPTH = 3;

const holder = (value: StoreValue | undefined): value is readonly StoreValue[] | { readonly [key: string]: StoreValue } => typeof value === 'object' && value !== null;
/** A list's or object's entries, in order; none for a plain value. */
export const storeEntries = (value: StoreValue | undefined): [string, StoreValue][] => (holder(value) ? Object.entries(value) : []);

/** The path of `key` inside `parent`, with `/` and `~` in a key escaped, so two keys never share a path. */
export const storeChildPath = (parent: string, key: string): string => `${parent}/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`;

/** The value at a path, or undefined where the record has none. */
export function storeValueAt(value: StoreValue | undefined, path: string): StoreValue | undefined {
  let at = value;
  for (const part of path.split('/').slice(1)) {
    const key = part.replaceAll('~1', '/').replaceAll('~0', '~');
    if (!holder(at) || !Object.prototype.propertyIsEnumerable.call(at, key)) return undefined;
    at = (at as Readonly<Record<string, StoreValue>>)[key];
  }
  return at;
}

/** Whether `words` (lower case) is in the record's id, a name at any depth, or a value. */
export function storeRecordHas(record: Pick<StoreRecord, 'id' | 'fields'>, words: string): boolean {
  const has = (value: StoreValue): boolean => (holder(value)
    ? Object.entries(value).some(([key, inner]) => (!Array.isArray(value) && key.toLowerCase().includes(words)) || has(inner))
    : String(value).toLowerCase().includes(words));
  return record.id.toLowerCase().includes(words) || has(record.fields);
}

/** Whether a record is one the query asks for; `unsynced` says whether it is still to sync. */
export function storeRecordMatches(record: StoreRecord, unsynced: boolean, query: Pick<StoreBrowseQuery, 'search' | 'path' | 'is'>): boolean {
  const words = query.search.trim().toLowerCase();
  if (words && !storeRecordHas(record, words)) return false;
  if (query.path === STORE_UNSYNCED) return unsynced;
  if (!query.path || !query.is) return true;
  const value = storeValueAt(record.fields, query.path);
  if (query.is === 'set' || query.is === 'unset') return (value !== undefined) === (query.is === 'set');
  return value !== undefined && canonicalStoreJson(value) === query.is;
}

/** `text` is whole: what two values share at their start says nothing of their order. */
type SortKey = { rank: number; number: number; text: string };
const NO_VALUE = 4;

/** What a record sorts by: false, true and null, then numbers, then everything else by its text. */
export function storeSortKey(record: StoreRecord, sort: string): SortKey {
  if (!sort) return { rank: 1, number: record.changedAt, text: '' };
  const value = storeValueAt(record.fields, sort);
  if (value === undefined) return { rank: NO_VALUE, number: 0, text: '' };
  if (typeof value === 'number') return { rank: 1, number: value, text: '' };
  if (value === null || typeof value === 'boolean') return { rank: 0, number: value === null ? 0 : value ? 2 : 1, text: '' };
  return { rank: 2, number: 0, text: typeof value === 'string' ? value : JSON.stringify(value) };
}

const collator = new Intl.Collator('en', { numeric: true });

/** As the collator orders them whole. A long start they share is passed over, back to a space: never inside a number or a letter with its accent. */
function compareTexts(a: string, b: string): number {
  if (a === b) return 0;
  let at = 0;
  while (at < a.length && a.charCodeAt(at) === b.charCodeAt(at)) at++;
  const from = Math.max(0, a.lastIndexOf(' ', at - 1));
  return collator.compare(a.slice(from), b.slice(from));
}

/** Records without the value stay last in both directions, and equal ones keep one order, by id. */
export function compareStoreKeys(a: SortKey & { id: string }, b: SortKey & { id: string }, descending: boolean): number {
  const missing = Number(a.rank === NO_VALUE) - Number(b.rank === NO_VALUE);
  if (missing) return missing;
  const order = a.rank - b.rank || a.number - b.number || compareTexts(a.text, b.text);
  return (descending ? -order : order) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** What a collection as a whole holds, gathered over every record of it. */
export interface StoreFacts {
  total: number;
  unsynced: number;
  /** Some record holds a list or an object: rows then show JSON, not columns. */
  documents: boolean;
  /** The paths a filter and sort offer, in the order they were met, and whether there are more than that. */
  paths: string[];
  morePaths: boolean;
  /** The columns of a collection of plain values: what is filtered or sorted by first, then its fields as met; and those of them holding a long text. */
  columns: string[];
  long: string[];
  /** The longest id's length. */
  idChars: number;
}

/** Gathers `StoreFacts` a record at a time, for a page asked for with this query. */
export function storeFactsOf(query: Pick<StoreBrowseQuery, 'path' | 'sort'>): { add(record: StoreRecord, unsynced: boolean): void; facts(): StoreFacts } {
  const paths = new Set<string>();
  /** Top-level paths as met, no more of them than a filter lists. */
  const fields = new Set<string>();
  const inUse = new Set<string>();
  const long = new Set<string>();
  let total = 0;
  let unsyncedCount = 0;
  let documents = false;
  let more = false;
  let idChars = 0;
  const visit = (value: StoreValue, parent: string) => {
    for (const [key, inner] of storeEntries(value)) {
      const path = storeChildPath(parent, key);
      if (paths.size < PATHS_SEEN_MAX) paths.add(path);
      else if (!paths.has(path)) more = true;
      visit(inner, path);
    }
  };
  return {
    add(record, unsynced) {
      total++;
      idChars = Math.max(idChars, record.id.length);
      if (unsynced) unsyncedCount++;
      for (const [key, value] of Object.entries(record.fields)) {
        const path = storeChildPath('', key);
        if (fields.size < STORE_CHOICES_MAX) fields.add(path);
        else if (!fields.has(path)) more = true;
        if (path === query.path || path === query.sort) inUse.add(path);
        if (holder(value)) documents = true;
        else if (typeof value === 'string' && value.length > LONG_CHARS && (fields.has(path) || inUse.has(path))) long.add(path);
      }
      visit(record.fields, '');
    },
    facts() {
      const met = [...new Set([...paths, ...fields])];
      // One too long to ask with is not offered.
      let kept = met.filter(storeQueryFits);
      if (kept.length < met.length) more = true;
      if (kept.length > STORE_CHOICES_MAX) {
        const depth = (path: string) => path.split('/').length;
        const shallow = new Set([...kept].sort((a, b) => depth(a) - depth(b)).slice(0, STORE_CHOICES_MAX));
        kept = kept.filter((path) => shallow.has(path));
        more = true;
      }
      const columns = documents ? [] : [...new Set([...[query.path, query.sort].filter((path) => inUse.has(path)), ...fields])].slice(0, COLUMNS_MAX);
      return { total, unsynced: unsyncedCount, documents, paths: kept, morePaths: more, columns, long: columns.filter((path) => long.has(path)), idChars };
    },
  };
}

/** Gathers the distinct values of one path, as the filter offers them. */
export function storeChoicesOf(path: string): { add(record: StoreRecord): void; choices(): { values: string[]; more: boolean } } {
  const values = new Set<string>();
  let longer = false;
  return {
    add(record) {
      const value = storeValueAt(record.fields, path);
      if (value === undefined) return;
      const json = canonicalStoreJson(value);
      if (json.length > CHOICE_CHARS) longer = true;
      else values.add(json);
    },
    choices() {
      const sorted = [...values].sort(collator.compare);
      return { values: sorted.slice(0, STORE_CHOICES_MAX), more: longer || sorted.length > STORE_CHOICES_MAX };
    },
  };
}

/** The path a row's JSON preview shows of each document: the one filtered on, else the one sorted by, else the whole. */
export const storeFocus = (documents: boolean, query: Pick<StoreBrowseQuery, 'path' | 'sort'>): string =>
  !documents ? '' : query.path && query.path !== STORE_UNSYNCED ? query.path : query.sort;

const cut = (text: string, chars = TEXT_CHARS): string => (text.length > chars ? `${text.slice(0, chars)}…` : text);

/** One value in a column, as text. */
export const storeCellText = (value: StoreValue): string => (value === '' ? '""' : cut(typeof value === 'string' ? value : JSON.stringify(value)));

/** `inside`: what a list or an object holds, for a preview with the room to show it; `text` stands for it otherwise. */
export type StorePreviewText = { text: string; string: boolean; inside?: StorePreviewEntries };
export type StorePreviewEntries = { kind: 'array' | 'object'; entries: { key: string; value: StorePreviewText }[]; more: boolean };
/** A document in one line or two: its own entries, what is nested in them left out, long texts and long lists cut. */
export type StorePreview =
  | ({ kind: 'value' } & StorePreviewText)
  | StorePreviewEntries;

const plainText = (value: StoreValue, chars = TEXT_CHARS): StorePreviewText => (holder(value)
  ? { text: Array.isArray(value) ? (value.length ? '[…]' : '[]') : (Object.keys(value).length ? '{…}' : '{}'), string: false }
  : { text: typeof value === 'string' ? JSON.stringify(cut(value, chars)) : String(value), string: typeof value === 'string' });

export function storePreview(value: StoreValue): StorePreview {
  if (!holder(value)) return { kind: 'value', ...plainText(value) };
  // Spent from the start of the record on, as it is read.
  let left = NESTED_CHARS;
  const previewText = (inner: StoreValue, depth: number): StorePreviewText => {
    const plain = plainText(inner, depth ? NESTED_TEXT_CHARS : TEXT_CHARS);
    if (!holder(inner) || depth >= NESTED_DEPTH) return plain;
    const held = Object.entries(inner);
    if (!held.length || left <= 0) return plain;
    const shown: StorePreviewEntries['entries'] = [];
    for (const [key, each] of held) {
      if (left <= 0) break;
      const name = cut(key, NESTED_TEXT_CHARS);
      left -= name.length + 6;
      const text = previewText(each, depth + 1);
      left -= text.text.length;
      shown.push({ key: name, value: text });
    }
    return { ...plain, inside: { kind: Array.isArray(inner) ? 'array' : 'object', entries: shown, more: shown.length < held.length } };
  };
  const entries = Object.entries(value);
  return {
    kind: Array.isArray(value) ? 'array' : 'object',
    entries: entries.slice(0, PREVIEW_ENTRIES).map(([key, inner]) => ({ key: cut(key), value: previewText(inner, 0) })),
    more: entries.length > PREVIEW_ENTRIES,
  };
}

/** One row of the table: enough to draw it, however large its record is. */
export interface StoreRow {
  id: string;
  changedAt: number;
  /** Differs whenever the record does (StoreRead). */
  revision: string;
  /** Why it has not synced; absent when it has, or when the store is this computer's alone. */
  notSynced?: string;
  /** One per column, null where the record has no such field. */
  cells?: (string | null)[];
  /** Absent where the record has nothing at the path shown. */
  preview?: StorePreview;
}

export function storeRow(record: StoreRecord, revision: string, notSynced: string | undefined, shape: { documents: boolean; columns: readonly string[]; focus: string }): StoreRow {
  const row: StoreRow = { revision, id: record.id, changedAt: record.changedAt, ...(notSynced === undefined ? {} : { notSynced }) };
  if (!shape.documents) {
    return { ...row, cells: shape.columns.map((path) => {
      const value = storeValueAt(record.fields, path);
      return value === undefined ? null : storeCellText(value);
    }) };
  }
  const value = storeValueAt(record.fields, shape.focus);
  return value === undefined ? row : { ...row, preview: storePreview(value) };
}

/**
 * As many records as one request may name: an export of picked ones, a deletion. Twice what one computer lets a collection
 * grow to, because computers that had not synced can each have added to it.
 */
export const STORE_PICKED_MAX = 2 * STORE_COLLECTION_RECORDS_MAX;

/** How many rows to ask for with `drawn` of them drawn: `more` ahead, and never more than a whole factory may hold. */
export const storeRowsAsked = (drawn: number, more: number): number => Math.min(drawn + more, STORE_RECORDS_MAX);

/** Where the store stands on this computer. `waiting`: the account has not been read here yet, so nothing is known. */
export interface StoreCollectionsView {
  location: StoreLocation;
  collections: StoreCollection[];
  /** Records of the factory this version cannot read, in words: what is listed, counted or exported is then not all of it. */
  notice?: string;
  /** Some of those records' collections are not known either, so no name can be said to be free. */
  namesUnknown?: true;
}

export interface StorePageView extends StoreFacts {
  location: StoreLocation;
  /** How many records of the whole collection match. */
  matched: number;
  /** The filtered path's values, and whether some are not listed. */
  values: string[];
  moreValues: boolean;
  rows: StoreRow[];
  notice?: string;
}

export type StoreSync = { state: 'local' } | { state: 'synced' } | { state: 'not-synced'; reason: string };
export type StoreFullRecord = StoreRecord & { sync: StoreSync };
/**
 * What a record is on this computer, all of it. `changedAt` is when it was last written, and does not move when a change
 * made earlier on another computer arrives after that and takes a field of its own: an edit and a deletion go by this.
 */
export type StoreRead = StoreRecord & { revision: string };
export interface StoreRecordView {
  location: StoreLocation;
  record: (StoreFullRecord & StoreRead) | null;
  notice?: string;
}

/** What a write from the Data page came to: stored, or refused because the record is not as it was read, with what it is now (null: deleted). */
export type StoreWriteAnswer = { saved: StoreRead } | { changed: StoreRead | null } | StoreCollectionTaken;
/** The write was to make a collection that is already there; `exists` is what it holds under the record's id, if anything. */
export type StoreCollectionTaken = { exists: StoreRead | null };

/** What deleting records came to. Only `deleted` were; the others are named by why they were left as they are. */
export interface StoreDeleteAnswer {
  deleted: number;
  /** No longer there. */
  gone: string[];
  /** Changed after they were read, and kept. */
  changed: string[];
  /** Written by a newer Kestrel, which this one cannot read whole. */
  unreadable: string[];
}
