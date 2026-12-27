// What a factory's Data page asks the server (server factories/store-routes.ts): the collections, a page of one, one
// record, and an export. Searching, filtering and sorting are the server's, over the whole collection; nothing here
// holds more than the rows drawn. Each answer is asked for again when the server says the factory's store changed.
import { useEffect, useRef, useState } from 'react';
import { ready, type Sourced } from '@kestrel/agent-contract/core';
import type { StoreBrowseQuery, StoreCollectionsView, StoreDeleteAnswer, StoreFields, StorePageView, StoreRecordView, StoreWriteAnswer } from '@kestrel/factories';
import { download } from '../../artifacts/library.ts';
import { askLatest, failure, fetchResource, useResource } from '../../data/resources.ts';
import { call, fetchFile, useApp } from '../../store.ts';

const storePath = (factory: string, ...parts: readonly string[]) => ['/api/factories', encodeURIComponent(factory), 'data', ...parts.map(encodeURIComponent)].join('/');

/** Differs whenever the factory's store may read otherwise: it changed, or this computer's place in the account did. */
export const useStoreMark = (factory: string): string => useApp((s) => `${s.factoryStores[factory] ?? ''}:${s.connect?.link.state ?? ''}`);

const asCollections = (raw: unknown): Sourced<StoreCollectionsView> => ready(raw as StoreCollectionsView);
const asPage = (raw: unknown): Sourced<StorePageView> => ready(raw as StorePageView);
const asRecord = (raw: unknown): Sourced<StoreRecordView> => ready(raw as StoreRecordView);

export const useCollections = (factory: string) => useResource(storePath(factory), asCollections, useStoreMark(factory), undefined, true);

function queryString(query: StoreBrowseQuery, limit?: number): string {
  const params = new URLSearchParams();
  for (const name of ['search', 'path', 'is', 'sort'] as const) if (query[name]) params.set(name, query[name]);
  if (query.descending) params.set('descending', '1');
  if (limit !== undefined) params.set('limit', String(limit));
  return `?${params}`;
}

/**
 * The first `limit` rows a query finds. While another question is on its way the last answer stays, marked `stale`, so
 * typing in the search never empties the page, nor does a question that failed take its search and filters away. `asked` false: nothing is asked (a record is open over the list).
 */
export function useStorePage(factory: string, collection: string, query: StoreBrowseQuery, limit: number, asked: boolean) {
  const path = asked ? storePath(factory, collection) + queryString(query, limit) : null;
  const { value, refresh } = useResource(path, asPage, useStoreMark(factory), undefined, true);
  const last = useRef<StorePageView | null>(null);
  useEffect(() => { if (value.state === 'ready') last.current = value.value; }, [value]);
  const page = value.state === 'ready' ? value.value : last.current;
  return { page, stale: value.state === 'loading' && page !== null, failed: value.state === 'unavailable' ? value.reason : null, refresh };
}

export const useStoreRecord = (factory: string, collection: string, id: string) =>
  useResource(storePath(factory, collection, 'records', id), asRecord, useStoreMark(factory), undefined, true);

/**
 * One record for its opened row, asked for again only when that row changed (`version`). Held by the row, not in the
 * app store: more rows can be open at once than the store keeps answers.
 */
export function useOpenRecord(factory: string, collection: string, id: string, version: string): Sourced<StoreRecordView> | null {
  const [held, setHeld] = useState<Sourced<StoreRecordView> | null>(null);
  useEffect(() => {
    let current = true;
    call<StoreRecordView>(storePath(factory, collection, 'records', id)).then(
      (view) => { if (current) setHeld(ready(view)); },
      (error: unknown) => { if (current) setHeld(failure(error)); },
    );
    return () => { current = false; };
  }, [factory, collection, id, version]);
  return held;
}

const post = <T>(path: string, body: unknown, method = 'POST') => call<T>(path, { method, body: JSON.stringify(body) });

/** Whether a request failed on its way or in the store, so what became of it is not known, rather than being refused. */
export const unreached = (error: unknown): boolean => ((error as { status?: number }).status ?? 500) >= 500;

/** Writes these fields of a record and no others; `expect` is the revision they were read at, or null to make it. */
export const writeRecord = (factory: string, collection: string, id: string, { remove, ...change }: { fields: StoreFields; remove: string[]; expect: string | null; /** Only while the collection is not there. */ newCollection?: true }): Promise<StoreWriteAnswer> =>
  post<StoreWriteAnswer>(storePath(factory, collection, 'records', id), { ...change, ...(remove.length ? { remove } : {}) }, 'PUT');

let rereads = 0;
/**
 * Reads a record again from now on, so its page shows what was just stored rather than what was held. In one line with the
 * page's own reads and never sharing one already on its way, whose answer may be older than the reason to ask.
 */
export const rereadRecord = (factory: string, collection: string, id: string): Promise<void> => {
  const path = storePath(factory, collection, 'records', id);
  return askLatest(path, `reread:${++rereads}`, () => fetchResource(path, asRecord, true), true);
};

/** The same of the collections: a record just made may have made its own. */
export const rereadCollections = (factory: string): Promise<void> => {
  const path = storePath(factory);
  return askLatest(path, `reread:${++rereads}`, () => fetchResource(path, asCollections, true), true);
};

export type Revision = [id: string, revision: string];
/** The revision of each of these, of those still there. */
export const revisionsOf = async (factory: string, collection: string, ids: readonly string[]): Promise<Revision[]> =>
  (await post<{ records: Revision[] }>(storePath(factory, collection, 'revisions'), { ids })).records;

/** Deletes exactly these records, each only as it was read. */
export const deleteRecords = (factory: string, collection: string, records: readonly Revision[]): Promise<StoreDeleteAnswer> =>
  post<StoreDeleteAnswer>(storePath(factory, collection, 'delete'), { records });

/** The ids of every record a query finds, drawn or not. */
export const matchingIds = async (factory: string, collection: string, query: StoreBrowseQuery): Promise<string[]> =>
  (await call<{ ids: string[] }>(storePath(factory, collection, 'matching') + queryString(query))).ids;

/** Of these records, the ones no longer in the collection. */
export const goneIds = async (factory: string, collection: string, ids: readonly string[]): Promise<string[]> =>
  (await call<{ gone: string[] }>(storePath(factory, collection, 'gone'), { method: 'POST', body: JSON.stringify({ ids }) })).gone;

/**
 * Saves whole records as a JSON file: the picked ones, or all of the collection. Nothing is saved until every byte
 * arrived: a read that ends early fails. `partial` says the user was told some records cannot be read here, and the
 * file's name says so too.
 */
export async function exportRecords(factory: string, collection: string, options: { ids?: readonly string[]; partial?: boolean }): Promise<void> {
  const at = storePath(factory, collection, 'export');
  const asked = options.ids ? fetchFile(at, { ids: options.ids }) : fetchFile(options.partial ? `${at}?partial=1` : at);
  const blob = await asked.catch((error: unknown) => {
    // The browser's own error, never the server's reason: the connection ended before the file did.
    throw error instanceof TypeError ? new Error('The export was cut short, so nothing was saved. Try again.') : error;
  });
  download(blob, `${collection}${options.ids ? '-selected' : options.partial ? '-incomplete' : ''}.json`);
}
