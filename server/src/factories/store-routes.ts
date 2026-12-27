// A factory's Data page over HTTP (factories/store-browse.ts), and its push: every window is told which factories' stores
// changed, never what is in them, and asks again for the page it shows.
//
//   GET    /api/factories/:id/data                        where the store stands here, and its collections with their counts
//   GET    /api/factories/:id/data/:collection            ?search&path&is&sort&descending&limit: the first `limit` rows that
//                                                         match, and what the whole collection holds
//   GET    /api/factories/:id/data/:collection/matching   the same query: the ids of every record that matches
//   GET    /api/factories/:id/data/:collection/records/:record   one record whole
//   GET    /api/factories/:id/data/:collection/export     the collection as a JSON array of whole records; `partial=1` when
//                                                         the caller knows some cannot be read here
//   POST   /api/factories/:id/data/:collection/export     { ids }: those records
//   POST   /api/factories/:id/data/:collection/gone       { ids } → { gone }: which of them are no longer there
//
// and what a person changes there (factories/store-edit.ts):
//
//   PUT    /api/factories/:id/data/:collection/records/:record   { fields?, remove?, expect, newCollection? }: those fields and no others;
//                                                         `expect` is the revision read, or null to make the record; `newCollection`
//                                                         only while the collection is not there
//   POST   /api/factories/:id/data/:collection/revisions  { ids } → { records: [id, revision][] } of those still there
//   POST   /api/factories/:id/data/:collection/delete     { records: [id, revision][] }: exactly those, as they were read
import type { WebSocketServer } from 'ws';
import { Refused } from '@kestrel/agent-contract/core';
import { batchRecordProblem, STORE_RECORDS_MAX } from '@kestrel/agent-contract/factories';
import { STORE_PICKED_MAX, storeQueryFits, type StoreBrowseQuery } from '@kestrel/factories';
import { attachView } from '../agent-book/routes.ts';
import type { Background } from '../background/registry.ts';
import { Runner } from '../background/runner.ts';
import type { FactoryStore, StoreEdit } from './store.ts';
import type { StoreBrowser } from './store-browse.ts';
import type { StoreEditor } from './store-edit.ts';

/** `STORE_PICKED_MAX` of the longest ids, each with its revision, as JSON; a record past its own limit is still told so in the store's words. */
export const STORE_DATA_BODY_BYTES = 4 * 1024 * 1024;
/** Windows are told of a burst of writes once: a workflow writing one record after another must not redraw a page for each. */
const TELL_MS = 500;

type Answer = { status: number; body: unknown } | { pieces: AsyncGenerator<string> };

const queryOf = (params: URLSearchParams): StoreBrowseQuery => {
  const text = (name: string) => {
    const value = params.get(name) ?? '';
    if (!storeQueryFits(value)) throw new Refused('That search or filter is too long.');
    return value;
  };
  return { search: text('search'), path: text('path'), is: text('is'), sort: text('sort'), descending: params.get('descending') === '1' };
};

const limitOf = (params: URLSearchParams): number => {
  const limit = Number(params.get('limit'));
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > STORE_RECORDS_MAX) throw new Refused(`Ask for from 1 to ${STORE_RECORDS_MAX} records.`);
  return limit;
};

const fewEnough = (picked: readonly unknown[]): void => {
  if (picked.length > STORE_PICKED_MAX) throw new Refused(`Select up to ${STORE_PICKED_MAX.toLocaleString('en-US')} records at a time. Filter the list to work through it in parts.`);
};

const idsOf = (body: Record<string, unknown>): string[] => {
  const { ids } = body;
  if (!Array.isArray(ids) || !ids.length || !ids.every((id) => typeof id === 'string')) throw new Refused('Name the records by their ids.');
  fewEnough(ids);
  return ids as string[];
};

const changeOf = (id: string, { fields, remove, expect, newCollection }: Record<string, unknown>): StoreEdit => {
  const change = { id, ...(fields === undefined ? {} : { fields }), ...(remove === undefined ? {} : { remove }) };
  const problem = expect !== null && typeof expect !== 'string' ? 'Say which revision of the record was read, or null to make it.' : newCollection === true && expect !== null ? 'A new collection starts with a new record.' : batchRecordProblem(change);
  if (problem) throw new Refused(problem);
  return { ...change, read: expect, ...(newCollection === true ? { newCollection } : {}) } as StoreEdit;
};

const revisionsOf = ({ records }: Record<string, unknown>): [string, string][] => {
  const known = (each: unknown) => Array.isArray(each) && each.length === 2 && each.every((part) => typeof part === 'string');
  if (!Array.isArray(records) || !records.length || !records.every(known)) throw new Refused('Name the records by their ids and the revision of each that was read.');
  fewEnough(records);
  return records as [string, string][];
};

export async function storeDataRoute(parts: readonly string[], method: string, params: URLSearchParams, body: () => Promise<Record<string, unknown>>, { browser, editor }: { browser: StoreBrowser; editor: StoreEditor }, named: (factory: string) => Promise<string>): Promise<Answer | null> {
  if (parts[1] !== 'factories' || parts[3] !== 'data' || !parts[2] || parts.length > 7) return null;
  const [collection, what, id] = parts.slice(4);
  const ok = (answer: unknown): Answer => ({ status: 200, body: answer });
  const factory = await named(parts[2]);
  if (method === 'GET') {
    if (!collection) return ok(await browser.collections(factory));
    if (!what) return ok(await browser.page(factory, collection, queryOf(params), limitOf(params)));
    if (what === 'records' && id) return ok(await browser.record(factory, collection, id));
    if (what === 'matching' && !id) return ok(await browser.matching(factory, collection, queryOf(params)));
    if (what === 'export' && !id) return { pieces: await browser.export(factory, collection, { partial: params.get('partial') === '1' }) };
  }
  if (method === 'PUT' && collection && what === 'records' && id) return ok(await editor.write(factory, collection, changeOf(id, await body())));
  if (method === 'POST' && collection && !id) {
    if (what === 'revisions') return ok(await editor.revisions(factory, collection, idsOf(await body())));
    if (what === 'delete') return ok(await editor.remove(factory, collection, revisionsOf(await body())));
    if (what === 'export') return { pieces: await browser.export(factory, collection, { ids: idsOf(await body()) }) };
    if (what === 'gone') return ok(await browser.gone(factory, collection, idsOf(await body())));
  }
  return null;
}

/** Tells every window which factories' stores changed since Kestrel started, each with a mark that never repeats. */
export function attachStores(sockets: WebSocketServer, store: FactoryStore, registry: Background | null): () => void {
  const started = Date.now();
  const marks: Record<string, string> = {};
  let count = 0;
  let tell: () => void = () => undefined;
  const runner = new Runner({ registry, name: 'factory-store-push', failure: 'could not say a factory store changed', pass: async () => tell() });
  const stopView = attachView(sockets, { type: 'factory-stores', what: 'which factory stores changed', view: async () => marks, onChange: (listener) => {
    tell = listener;
    return () => { tell = () => undefined; };
  } });
  const stopStore = store.onChange((factory) => {
    marks[factory] = `${started}.${++count}`;
    runner.later(TELL_MS, undefined);
  });
  return () => {
    stopStore();
    stopView();
    void runner.close();
  };
}
