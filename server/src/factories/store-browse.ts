// What a factory's Data page reads of the store (docs/designs/factories.md, section 15, "The Data page"). A search, a
// filter, a sort and a count are over the whole collection, so this computer goes through all of it, a bounded batch at a
// time with a break between, and the page is sent only the rows it draws. What a pass found is kept until the collection
// changes (`FactoryStore.revision`), so Show more and coming back read no record again. Nothing here writes.
import { STORE_WAITING, storeUnreadableNotice, type StoreLocation, type StoreRecord } from '@kestrel/agent-contract/factories';
import { Refused } from '@kestrel/agent-contract/core';
import {
  compareStoreKeys, storeChoicesOf, storeFactsOf, storeFocus, storeRecordMatches, storeRow, storeSortKey, STORE_UNSYNCED,
  type StoreBrowseQuery, type StoreCollectionsView, type StoreFacts, type StoreFullRecord, type StorePageView, type StoreRecordView, type StoreRow,
} from '@kestrel/factories';
import { storeName, STORE_NAME_PROBLEM } from '@kestrel/agent-contract/factories';
import type { Persistence } from '../persistence/types.ts';
import { storeRead, storeRevision, type FactoryStore } from './store.ts';

/** One read of the database: small enough that nothing else waits on it for long. */
const BATCH = { records: 500, bytes: 1024 * 1024 };
/** Answers kept, over every factory: each is ids and a few counts, never records. */
const KEPT = 12;

/** The page asked for something this computer cannot vouch for as whole, and did not say it knows. */
const incomplete = (notice: string) => new Refused(`This export would not be complete. ${notice}`);

interface Found {
  facts: StoreFacts;
  /** The matching records' ids, sorted. */
  ids: string[];
  values: string[];
  moreValues: boolean;
}

const breathe = () => new Promise<void>((resolve) => setImmediate(resolve));
/** How long a sort goes on before anything else gets its turn. */
const SORT_MS = 20;
const SORT_RUN = 128;
/** How much of the values sorted by is in memory at once, in letters. A collection can hold hundreds of megabytes of them. */
const SORT_CHARS = 8 * 1024 * 1024;

/** Awaited in a long loop, it gives way once the loop has gone on for `SORT_MS`. */
function turns(): () => Promise<void> {
  let since = performance.now();
  return async () => {
    if (performance.now() - since < SORT_MS) return;
    await breathe();
    since = performance.now();
  };
}

type Match = { id: string } & ReturnType<typeof storeSortKey>;

/** Sorted as `sort` would, in turns: thousands of long texts that begin alike take a while to compare. */
export async function sortInTurns<T>(items: T[], compare: (a: T, b: T) => number): Promise<T[]> {
  const turn = turns();
  let runs: T[][] = [];
  for (let at = 0; at < items.length; at += SORT_RUN) {
    runs.push(items.slice(at, at + SORT_RUN).sort(compare));
    await turn();
  }
  while (runs.length > 1) {
    const merged: T[][] = [];
    for (let at = 0; at < runs.length; at += 2) {
      const [a, b = []] = [runs[at]!, runs[at + 1]];
      const next: T[] = [];
      for (let i = 0, j = 0; i < a.length || j < b.length;) {
        next.push(j >= b.length || (i < a.length && compare(a[i]!, b[j]!) <= 0) ? a[i++]! : b[j++]!);
        if (next.length % SORT_RUN === 0) await turn();
      }
      merged.push(next);
    }
    runs = merged;
  }
  return runs[0] ?? [];
}

const DELETED_MEANWHILE = 'A record was deleted during the export. Export again.';

export class StoreBrowser {
  private readonly kept = new Map<string, { revision: number; found: Promise<Found> }>();
  /** Passes run one after another: several asked at once would hold the server's one thread between them. */
  private line: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly db: Pick<Persistence, 'storeScan' | 'storeMade' | 'storeRecord'>,
    private readonly store: FactoryStore,
    private readonly location: (factory: string) => Promise<StoreLocation>,
    private readonly sortChars = SORT_CHARS,
  ) {}

  async collections(factory: string): Promise<StoreCollectionsView> {
    const location = await this.location(factory);
    if (location === 'waiting') return { location, collections: [] };
    return { location, collections: await this.store.collections(factory), ...await this.notice(factory, location),
      ...(location === 'account' && await this.store.namesUnknown(factory) ? { namesUnknown: true } : {}) };
  }

  /** The first `limit` records that match, as rows, with what the whole collection holds. */
  async page(factory: string, collection: string, query: StoreBrowseQuery, limit: number): Promise<StorePageView> {
    const location = await this.readable(factory, collection);
    const { facts, ids, values, moreValues } = await this.find(factory, collection, query, location);
    const shape = { documents: facts.documents, columns: facts.columns, focus: storeFocus(facts.documents, query) };
    const shown = ids.slice(0, limit);
    const reasons = await this.reasons(factory, collection, shown, location);
    const rows: StoreRow[] = [];
    for (const id of shown) {
      // One deleted since the pass is left out; the change that did it has the page asked for again.
      const record = await this.db.storeRecord(factory, collection, id);
      if (record) rows.push(storeRow(record, storeRevision(record), reasons.get(id), shape));
    }
    return { ...facts, location, matched: ids.length, values, moreValues, rows, ...await this.notice(factory, location) };
  }

  /** The ids of every record that matches: what selecting all of them picks. */
  async matching(factory: string, collection: string, query: StoreBrowseQuery): Promise<{ ids: string[] }> {
    return { ids: (await this.find(factory, collection, query, await this.readable(factory, collection))).ids };
  }

  async record(factory: string, collection: string, id: string): Promise<StoreRecordView> {
    if (!storeName(id)) throw new Refused(STORE_NAME_PROBLEM);
    const location = await this.location(factory);
    if (location === 'waiting') return { location, record: null };
    if (!storeName(collection)) throw new Refused(STORE_NAME_PROBLEM);
    const record = await this.db.storeRecord(factory, collection, id);
    const full = record && { ...storeRead(record), ...this.full(record, location, await this.reasons(factory, collection, [id], location)) };
    return { location, record: full, ...await this.notice(factory, location) };
  }

  /** Of these ids, the ones the collection no longer has. */
  async gone(factory: string, collection: string, ids: readonly string[]): Promise<{ gone: string[] }> {
    await this.readable(factory, collection);
    const held = await this.made(factory, collection, ids);
    return { gone: ids.filter((id) => !held.has(id)) };
  }

  /** When each of these records was made, those the collection has. */
  private async made(factory: string, collection: string, ids: readonly string[]): Promise<Map<string, number>> {
    const held = new Map<string, number>();
    for (const id of ids) {
      const record = await this.db.storeRecord(factory, collection, id);
      if (record) held.set(id, record.madeAt);
    }
    return held;
  }

  /**
   * The collection, or the records picked from it, as a JSON array of whole records, in pieces. It refuses before its
   * first piece when it could not be complete (records this version cannot read, unless the caller says it knows;
   * picked records that are gone), and fails, never ends early, when one is deleted on the way, even if
   * another was made under its id. What it owes is settled before it returns: for all of the collection, every record held
   * then. Each is as it is when it is read; one added since is not in it.
   */
  async export(factory: string, collection: string, options: { ids?: readonly string[]; partial?: boolean }): Promise<AsyncGenerator<string>> {
    const location = await this.readable(factory, collection);
    const { ids } = options;
    let owed: Map<string, number>;
    if (ids) {
      owed = await this.made(factory, collection, ids);
      const gone = ids.filter((id) => !owed.has(id));
      if (gone.length) throw new Refused(`${gone.length === 1 ? 'One selected record is' : `${gone.length} selected records are`} no longer in this collection. Check the selection and export again.`);
    } else {
      const { notice } = await this.notice(factory, location);
      if (notice && !options.partial) throw incomplete(notice);
      owed = new Map((await this.db.storeMade(factory, collection)).map(({ id, madeAt }) => [id, madeAt]));
    }
    return this.pieces(factory, collection, location, ids ? this.picked(factory, collection, ids, owed) : this.held(factory, collection, owed));
  }

  private async *pieces(factory: string, collection: string, location: StoreLocation, batches: AsyncGenerator<StoreRecord[]>): AsyncGenerator<string> {
    let first = true;
    yield '[';
    for await (const records of batches) {
      const reasons = await this.reasons(factory, collection, records.map(({ id }) => id), location);
      const text = records.map((record) => JSON.stringify(this.full(record, location, reasons), null, 2).replaceAll('\n', '\n  '));
      yield `${first ? '' : ','}\n  ${text.join(',\n  ')}`;
      first = false;
    }
    yield first ? ']\n' : '\n]\n';
  }

  private async *batches(factory: string, collection: string): AsyncGenerator<StoreRecord[]> {
    for (let after = ''; ;) {
      const records = await this.db.storeScan(factory, collection, after, BATCH);
      if (!records.length) return;
      yield records;
      after = records.at(-1)!.id;
      await breathe();
    }
  }

  /** The records owed, by id and when each was made: a scan alone cannot tell a deleted one from the end. */
  private async *held(factory: string, collection: string, owed: ReadonlyMap<string, number>): AsyncGenerator<StoreRecord[]> {
    let read = 0;
    for await (const records of this.batches(factory, collection)) {
      const known = records.filter(({ id }) => owed.has(id));
      if (known.some(({ id, madeAt }) => owed.get(id) !== madeAt)) throw new Refused(DELETED_MEANWHILE);
      read += known.length;
      if (known.length) yield known;
    }
    if (read < owed.size) throw new Refused(DELETED_MEANWHILE);
  }

  private async *picked(factory: string, collection: string, ids: readonly string[], owed: ReadonlyMap<string, number>): AsyncGenerator<StoreRecord[]> {
    for (const id of ids) {
      const record = await this.db.storeRecord(factory, collection, id);
      if (!record || record.madeAt !== owed.get(id)) throw new Refused(DELETED_MEANWHILE);
      yield [record];
    }
  }

  private find(factory: string, collection: string, query: StoreBrowseQuery, location: StoreLocation): Promise<Found> {
    const key = JSON.stringify([factory, collection, location, query.search.trim(), query.path, query.is, query.sort, query.descending]);
    // Read before the pass: one that a write overtook is kept under a number already passed, and never used again.
    const revision = this.store.revision(factory, collection);
    const held = this.kept.get(key);
    this.kept.delete(key);
    if (held?.revision === revision) {
      this.kept.set(key, held);
      return held.found;
    }
    const found = this.line.then(() => this.pass(factory, collection, query, location));
    this.line = found.catch(() => undefined);
    const entry = { revision, found };
    this.kept.set(key, entry);
    found.catch(() => { if (this.kept.get(key) === entry) this.kept.delete(key); });
    while (this.kept.size > KEPT) this.kept.delete(this.kept.keys().next().value!);
    return found;
  }

  private async pass(factory: string, collection: string, query: StoreBrowseQuery, location: StoreLocation): Promise<Found> {
    const facts = storeFactsOf(query);
    const choices = query.path && query.path !== STORE_UNSYNCED ? storeChoicesOf(query.path) : null;
    const compare = (a: Match, b: Match) => compareStoreKeys(a, b, query.descending);
    /** The ids found, in sorted runs, and the matches of the run under way with the values they sort by. */
    const runs: string[][] = [];
    let matches: Match[] = [];
    let chars = 0;
    const endRun = async () => {
      runs.push((await sortInTurns(matches, compare)).map(({ id }) => id));
      matches = [];
      chars = 0;
    };
    for await (const records of this.batches(factory, collection)) {
      const reasons = await this.reasons(factory, collection, records.map(({ id }) => id), location);
      for (const record of records) {
        const unsynced = reasons.has(record.id);
        facts.add(record, unsynced);
        choices?.add(record);
        if (!storeRecordMatches(record, unsynced, query)) continue;
        const key = storeSortKey(record, query.sort);
        matches.push({ id: record.id, ...key });
        chars += key.text.length;
        if (chars > this.sortChars) await endRun();
      }
    }
    if (matches.length) await endRun();
    const ids = runs.length > 1 ? await this.merged(factory, collection, runs, query.sort, compare) : runs[0] ?? [];
    const { values, more } = choices?.choices() ?? { values: [], more: false };
    return { facts: facts.facts(), ids, values, moreValues: more };
  }

  /** Sorted runs as one, reading again only the value each run stands at: the store itself holds the rest. */
  private async merged(factory: string, collection: string, runs: readonly string[][], sort: string, compare: (a: Match, b: Match) => number): Promise<string[]> {
    const turn = turns();
    const heads: { match: Match; rest: Iterator<string> }[] = [];
    const enter = async (rest: Iterator<string>) => {
      for (let next = rest.next(); !next.done; next = rest.next()) {
        const record = await this.db.storeRecord(factory, collection, next.value);
        // Deleted since the pass: what this finds is already out of date, and is not used again.
        if (!record) continue;
        const match = { id: record.id, ...storeSortKey(record, sort) };
        let from = 0;
        for (let to = heads.length; from < to;) {
          const middle = (from + to) >> 1;
          if (compare(heads[middle]!.match, match) <= 0) from = middle + 1; else to = middle;
        }
        heads.splice(from, 0, { match, rest });
        return;
      }
    };
    for (const run of runs) await enter(run[Symbol.iterator]());
    const ids: string[] = [];
    while (heads.length) {
      const { match, rest } = heads.shift()!;
      ids.push(match.id);
      await enter(rest);
      await turn();
    }
    return ids;
  }

  private full(record: StoreRecord, location: StoreLocation, reasons: ReadonlyMap<string, string>): StoreFullRecord {
    const reason = reasons.get(record.id);
    const { id, fields, madeAt, changedAt, writer } = record;
    return { id, fields, madeAt, changedAt, writer, sync: location === 'local' ? { state: 'local' } : reason === undefined ? { state: 'synced' } : { state: 'not-synced', reason } };
  }

  /** Why each of these has not synced, for those that have not; none in a store that stays on this computer. */
  private async reasons(factory: string, collection: string, ids: readonly string[], location: StoreLocation): Promise<Map<string, string>> {
    return location === 'account' ? new Map((await this.store.notSynced(factory, collection, ids)).map(({ id, reason }) => [id, reason])) : new Map();
  }

  private async notice(factory: string, location: StoreLocation): Promise<{ notice?: string }> {
    const unreadable = location === 'account' ? (await this.store.unreadable(factory)).length : 0;
    return unreadable ? { notice: storeUnreadableNotice(unreadable) } : {};
  }

  private async readable(factory: string, collection: string): Promise<StoreLocation> {
    if (!storeName(collection)) throw new Refused(STORE_NAME_PROBLEM);
    const location = await this.location(factory);
    if (location === 'waiting') throw new Refused(STORE_WAITING);
    return location;
  }
}
