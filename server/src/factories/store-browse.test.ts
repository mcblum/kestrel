// What a factory's Data page reads (factories/store-browse.ts, store-routes.ts): the whole collection searched, filtered,
// sorted, counted and exported on either provider, and the same over the real server.
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { STORE_UPDATE_NEEDED, type StoreLocation, type StoreRecord, type StoreValue } from '@kestrel/agent-contract/factories';
import { STORE_UNSYNCED, type StoreBrowseQuery, type StoreFullRecord, type StorePageView } from '@kestrel/factories';
import { createKestrelServer } from '../http.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import { sqlitePersistence } from '../persistence/sqlite.ts';
import type { Persistence } from '../persistence/types.ts';
import { SessionRuntime } from '../runtime.ts';
import { newLaunchToken } from '../security.ts';
import { FakeAgents } from '../test-agent.ts';
import { turnFactoriesOn } from '../test-factories.ts';
import { Workspace } from '../workspace.ts';
import { sortInTurns, StoreBrowser } from './store-browse.ts';
import { FactoryStore } from './store.ts';

const F = 'factory-1';
const any: StoreBrowseQuery = { search: '', path: '', is: '', sort: '', descending: true };
const textOf = async (pieces: AsyncGenerator<string>) => {
  let text = '';
  for await (const piece of pieces) text += piece;
  return text;
};

let open: Persistence[] = [];
afterEach(async () => {
  for (const db of open) await db.close();
  open = [];
});

describe.each([['memory', memoryPersistence], ['sqlite', () => sqlitePersistence(':memory:')]] as const)('the Data page’s reads (%s)', (_name, make) => {
  function world(location: StoreLocation = 'account') {
    const db = make();
    open.push(db);
    let at = 1_000;
    const store = new FactoryStore(db, () => ++at);
    const state = { location };
    let scans = 0;
    const counted = new Proxy(db, { get: (target, name) => (name === 'storeScan' ? (...args: Parameters<Persistence['storeScan']>) => (scans++, target.storeScan(...args)) : (target as never)[name]) });
    return { db, store, state, browser: new StoreBrowser(counted, store, async () => state.location), scans: () => scans };
  }
  const synced = async (store: FactoryStore, collection: string, id: string) => {
    const item = await store.item({ factory: F, collection, id });
    await store.delivered(item!, `remote-${id}`, null);
  };

  it('scans a collection in id order, ending a batch by records or by bytes, one at least', async () => {
    const { db, store } = world();
    for (const id of ['b', 'a', 'c', 'B']) await store.put(F, 'things', id, { text: 'x'.repeat(1_000) }, 'User');
    await store.put(F, 'other', 'z', { a: 1 }, 'User');
    const ids = async (after: string, limit: { records: number; bytes: number }) => (await db.storeScan(F, 'things', after, limit)).map((r) => r.id);
    expect(await ids('', { records: 10, bytes: 1e6 })).toEqual(['B', 'a', 'b', 'c']);
    expect(await ids('B', { records: 2, bytes: 1e6 })).toEqual(['a', 'b']);
    expect(await ids('', { records: 10, bytes: 2_500 })).toEqual(['B', 'a']);
    expect(await ids('b', { records: 10, bytes: 1 })).toEqual(['c']);
    expect(await ids('c', { records: 10, bytes: 1e6 })).toEqual([]);
  });

  it('searches, filters, sorts and counts over every record, past what is shown', async () => {
    const { store, browser } = world('local');
    for (let start = 0; start < 1_200; start += 400) {
      await store.putMany(F, 'checks', Array.from({ length: 400 }, (_, i) => ({ id: `check-${String(start + i).padStart(4, '0')}`, fields: { n: start + i, nested: { host: (start + i) % 3 ? 'one' : 'two' }, ...((start + i) % 5 ? {} : { note: null }) } })), 'User');
    }
    const page = (q: Partial<StoreBrowseQuery>, limit = 20) => browser.page(F, 'checks', { ...any, ...q }, limit);
    const first = await page({});
    expect(first).toMatchObject({ location: 'local', total: 1_200, matched: 1_200, documents: true, columns: [], unsynced: 0, paths: ['/n', '/nested', '/nested/host', '/note'] });
    expect(first.rows.map((r) => r.id)).toEqual(Array.from({ length: 20 }, (_, i) => `check-${1199 - i}`));
    expect(first.rows[0]).toMatchObject({ preview: { kind: 'object', entries: [{ key: 'n' }, { key: 'nested', value: { text: '{…}' } }] } });
    expect(await page({ search: 'CHECK-0007' })).toMatchObject({ matched: 1, total: 1_200, rows: [{ id: 'check-0007' }] });
    const two = await page({ path: '/nested/host', is: '"two"', sort: '/n', descending: false }, 3);
    expect(two).toMatchObject({ matched: 400, values: ['"one"', '"two"'], rows: [{ id: 'check-0000', preview: { kind: 'value', text: '"two"' } }, { id: 'check-0003' }, { id: 'check-0006' }] });
    expect(await page({ path: '/note', is: 'unset' })).toMatchObject({ matched: 960 });
    expect(await page({ path: '/note', is: 'null' })).toMatchObject({ matched: 240 });
    expect((await browser.matching(F, 'checks', { ...any, path: '/nested/host', is: '"two"' })).ids).toHaveLength(400);
  });

  it('reads the records again only when the collection changed, whoever changed it', async () => {
    const { store, browser, scans } = world();
    await store.put(F, 'a', 'one', { x: 1 }, 'User');
    await store.put(F, 'b', 'one', { x: 1 }, 'User');
    const count = async () => (await browser.page(F, 'a', any, 20)).matched;
    expect([await count(), await count()]).toEqual([1, 1]);
    const once = scans();
    await browser.page(F, 'a', any, 5_000);
    await store.put(F, 'b', 'two', { x: 1 }, 'User');
    await count();
    expect(scans()).toBe(once);
    await store.put(F, 'a', 'two', { x: 1 }, 'User');
    expect(await count()).toBe(2);
    // Taken from another computer, and gone again there.
    const other = new FactoryStore(memoryPersistence(), () => 9_000);
    await other.put(F, 'a', 'three', { x: 1 }, 'User');
    const item = (await other.item({ factory: F, collection: 'a', id: 'three' }))!;
    await store.takeIn(F, [{ remoteId: 'r3', item: { factory: F, collection: 'a', id: 'three', fields: item.fields } }]);
    expect(await count()).toBe(3);
    await store.takeIn(F, [{ remoteId: 'r3', item: null }]);
    expect(await count()).toBe(2);
    await store.delete(F, 'a');
    expect(await browser.page(F, 'a', any, 20)).toMatchObject({ total: 0, matched: 0, rows: [] });
  });

  it('sorts large values whole without holding them all', async () => {
    const { db, store } = world();
    // Nine runs of values alike for their first 600 letters.
    const browser = new StoreBrowser(db, store, async () => 'account', 50_000);
    const start = 'the same words '.repeat(40);
    const numbers = new Map(Array.from({ length: 450 }, (_, i) => [`r-${String((i * 7) % 450).padStart(3, '0')}`, (i * 31) % 440]));
    const values = [...numbers].map(([id, n]) => ({ id, fields: { text: `${start}${n}${' x'.repeat(200)}` } }));
    for (let at = 0; at < 450; at += 50) await store.putMany(F, 'large', values.slice(at, at + 50), 'User');
    let reads = 0;
    const read = db.storeRecord.bind(db);
    db.storeRecord = (...args) => (reads++, read(...args));
    for (const descending of [false, true]) {
      const expected = [...numbers].sort(([a, x], [b, y]) => (descending ? y - x : x - y) || (a < b ? -1 : 1)).map(([id]) => id);
      reads = 0;
      expect((await browser.matching(F, 'large', { ...any, sort: '/text', descending })).ids).toEqual(expected);
      expect(reads).toBe(450);
    }
    reads = 0;
    await browser.matching(F, 'large', any);
    expect(reads).toBe(0);
  });

  it('sorts as sort does, equal ones in their order, and lets others have a turn', async () => {
    const items = Array.from({ length: 3_000 }, (_, at) => ({ by: (at * 7_919) % 97, at }));
    let turns = 0;
    const timer = setInterval(() => turns++, 0);
    const compare = (a: { by: number }, b: { by: number }) => { for (const until = performance.now() + 0.01; performance.now() < until;); return a.by - b.by; };
    expect(await sortInTurns(items, compare)).toEqual([...items].sort((a, b) => a.by - b.by));
    clearInterval(timer);
    expect(turns).toBeGreaterThan(3);
    expect(await sortInTurns([], compare)).toEqual([]);
  });

  it('never keeps an answer a write overtook, and tries again after a failure', async () => {
    const { db, store } = world();
    await store.put(F, 'a', 'b1', { x: 1 }, 'User');
    let during: (() => Promise<unknown>) | null = async () => store.put(F, 'a', 'a0', { x: 1 }, 'User');
    const slow = new Proxy(db, { get: (target, name) => (name === 'storeScan' ? async (...args: Parameters<Persistence['storeScan']>) => {
      const records = await target.storeScan(...args);
      const act = during;
      during = null;
      await act?.();
      return records;
    } : (target as never)[name]) });
    const browser = new StoreBrowser(slow, store, async () => 'account');
    expect((await browser.page(F, 'a', any, 20)).matched).toBe(1);
    expect((await browser.page(F, 'a', any, 20)).matched).toBe(2);
    await store.put(F, 'a', 'c1', { x: 1 }, 'User');
    during = async () => { throw new Error('disk'); };
    await expect(browser.page(F, 'a', any, 20)).rejects.toThrow('disk');
    expect((await browser.page(F, 'a', any, 20)).matched).toBe(3);
  });

  it('says what has not synced and why, only in a store the account shares', async () => {
    const { store, browser, state } = world();
    for (const id of ['one', 'two', 'three']) await store.put(F, 'a', id, { x: 1 }, 'User');
    await synced(store, 'a', 'one');
    await store.delivered((await store.item({ factory: F, collection: 'a', id: 'two' }))!, '', 'The account is full.');
    const page = await browser.page(F, 'a', { ...any, path: STORE_UNSYNCED }, 20);
    expect(page).toMatchObject({ unsynced: 2, matched: 2, rows: [{ id: 'three', notSynced: expect.stringContaining('Waiting') }, { id: 'two', notSynced: 'The account is full.' }] });
    expect((await browser.record(F, 'a', 'two')).record).toMatchObject({ writer: 'User', sync: { state: 'not-synced', reason: 'The account is full.' } });
    expect((await browser.record(F, 'a', 'one')).record?.sync).toEqual({ state: 'synced' });
    state.location = 'local';
    expect(await browser.page(F, 'a', any, 20)).toMatchObject({ unsynced: 0 });
    expect((await browser.record(F, 'a', 'two')).record?.sync).toEqual({ state: 'local' });
  });

  it('exports every record whole, or the picked ones, and refuses rather than leave one out', async () => {
    const { store, browser } = world();
    const fields: Record<string, StoreValue> = { text: 'line\nbreak "quoted"', deep: { list: [1, null, { a: [] }] } };
    await store.putMany(F, 'a', Array.from({ length: 500 }, (_, i) => ({ id: `r-${i}`, fields: { ...fields, i } })), 'Run 1');
    await store.putMany(F, 'a', Array.from({ length: 101 }, (_, i) => ({ id: `s-${i}`, fields: { ...fields, i } })), 'Run 2');
    await synced(store, 'a', 'r-0');
    const all = JSON.parse(await textOf(await browser.export(F, 'a', {}))) as StoreFullRecord[];
    expect(all).toHaveLength(601);
    expect(new Set(all.map((r) => r.id)).size).toBe(601);
    expect(all.find((r) => r.id === 'r-0')).toEqual({ ...(await store.get(F, 'a', 'r-0') as StoreRecord), sync: { state: 'synced' } });
    expect(all.find((r) => r.id === 's-3')?.sync).toMatchObject({ state: 'not-synced' });
    const picked = await textOf(await browser.export(F, 'a', { ids: ['s-3', 'r-9'] }));
    expect((JSON.parse(picked) as StoreFullRecord[]).map((r) => r.id)).toEqual(['s-3', 'r-9']);
    expect(picked.startsWith('[\n  {\n    "id": "s-3"')).toBe(true);
    await store.delete(F, 'a', 's-3');
    expect(await browser.gone(F, 'a', ['s-3', 'r-9'])).toEqual({ gone: ['s-3'] });
    await expect(browser.export(F, 'a', { ids: ['s-3', 'r-9'] })).rejects.toThrow('no longer in this collection');
    const under = await browser.export(F, 'a', { ids: ['r-8', 'r-9'] });
    await under.next();
    await store.delete(F, 'a', 'r-9');
    await expect(textOf(under)).rejects.toThrow('deleted during the export');
    expect(await textOf(await browser.export(F, 'none', {}))).toBe('[]\n');
  });

  it('fails an export of all when a record not yet read is deleted, and leaves one added since out', async () => {
    const { store, browser } = world('local');
    const fill = (prefix: string, count: number) => store.putMany(F, 'a', Array.from({ length: count }, (_, i) => ({ id: `${prefix}-${String(i).padStart(3, '0')}`, fields: { i } })), 'User');
    await fill('r', 500);
    await fill('s', 101);
    const started = async () => {
      const pieces = await browser.export(F, 'a', {});
      let text = '';
      while (!text.includes('r-000')) text += (await pieces.next()).value ?? '';
      return async () => text + await textOf(pieces);
    };
    const cut = await started();
    await store.delete(F, 'a', 's-100');
    await expect(cut()).rejects.toThrow('deleted during the export');
    const whole = await started();
    await store.delete(F, 'a', 'r-000');
    await store.put(F, 'a', 'z-new', { i: 0 }, 'User');
    const ids = (JSON.parse(await whole()) as StoreFullRecord[]).map((r) => r.id);
    expect(ids).toHaveLength(600);
    expect(ids).toContain('r-000');
    expect(ids).not.toContain('z-new');
  });

  it.each([['all', undefined], ['picked ones', ['r-000', 's-100']]] as const)('fails an export of %s when a record is deleted once it began, or its id is used again', async (_what, ids) => {
    const { store, browser } = world('local');
    await store.putMany(F, 'a', Array.from({ length: 500 }, (_, i) => ({ id: `r-${String(i).padStart(3, '0')}`, fields: { i } })), 'User');
    const last = () => store.put(F, 'a', 's-100', { i: 1 }, 'User');
    await last();
    const unopened = await browser.export(F, 'a', { ids });
    await store.delete(F, 'a', 's-100');
    await expect(textOf(unopened)).rejects.toThrow('deleted during the export');
    await last();
    const opened = await browser.export(F, 'a', { ids });
    expect((await opened.next()).value).toBe('[');
    await store.delete(F, 'a', 's-100');
    await expect(textOf(opened)).rejects.toThrow('deleted during the export');
    await last();
    const reused = await browser.export(F, 'a', { ids });
    await reused.next();
    expect((await reused.next()).value).toContain('r-000');
    await store.delete(F, 'a', 's-100');
    await last();
    await expect(textOf(reused)).rejects.toThrow('deleted during the export');
    // One changed on the way is the same record, as it is when it is read.
    const changed = await browser.export(F, 'a', { ids });
    await changed.next();
    await store.put(F, 'a', 's-100', { i: 2 }, 'User');
    expect((JSON.parse('[' + await textOf(changed)) as StoreFullRecord[]).at(-1)).toMatchObject({ id: 's-100', fields: { i: 2 } });
  });

  it('keeps showing its own copy of a record a newer Kestrel changed, marked not synced', async () => {
    const { store, browser } = world();
    await store.put(F, 'a', 'one', { x: 'older' }, 'User');
    await synced(store, 'a', 'one');
    expect(await browser.page(F, 'a', any, 20)).toMatchObject({ unsynced: 0 });
    await store.takeIn(F, [{ remoteId: 'remote-one', item: 'unreadable' }]);
    const sync = { state: 'not-synced', reason: STORE_UPDATE_NEEDED };
    expect(await browser.page(F, 'a', { ...any, search: 'older' }, 20)).toMatchObject({ total: 1, matched: 1, unsynced: 1, rows: [{ id: 'one', notSynced: STORE_UPDATE_NEEDED }] });
    expect(JSON.parse(await textOf(await browser.export(F, 'a', { partial: true })))).toMatchObject([{ id: 'one', fields: { x: 'older' }, sync }]);
  });

  it('knows nothing before the first account read, and says when some records cannot be read here', async () => {
    const { store, browser, state } = world('waiting');
    await store.put(F, 'a', 'one', { x: 1 }, 'User');
    expect(await browser.collections(F)).toEqual({ location: 'waiting', collections: [] });
    expect(await browser.record(F, 'a', 'one')).toEqual({ location: 'waiting', record: null });
    await expect(browser.page(F, 'a', any, 20)).rejects.toThrow('has not read the factory store');
    await expect(browser.export(F, 'a', {})).rejects.toThrow('has not read the factory store');
    state.location = 'account';
    await store.takeIn(F, [{ remoteId: 'r9', item: 'unreadable' }]);
    const notice = expect.stringContaining('newer version of Kestrel');
    expect(await browser.collections(F)).toMatchObject({ collections: [{ name: 'a', count: 1 }], notice });
    expect(await browser.page(F, 'a', any, 20)).toMatchObject({ notice });
    expect(await browser.record(F, 'a', 'gone')).toMatchObject({ record: null, notice });
    await expect(browser.export(F, 'a', {})).rejects.toThrow('would not be complete');
    expect(JSON.parse(await textOf(await browser.export(F, 'a', { partial: true })))).toHaveLength(1);
  });
});

describe('the Data page over the server', () => {
  it('reaches every record of a collection two computers filled past what one may create', async () => {
    const workspace = new Workspace(memoryPersistence());
    const agents = () => new FakeAgents().adapter();
    const runtime = new SessionRuntime(workspace, { claude: agents(), codex: agents(), opencode: agents() }, realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-data-'))), { titleWait: () => Promise.resolve() });
    await turnFactoriesOn(runtime);
    const { id: factory } = await runtime.factories.create({ name: 'Ops', purpose: 'Anything', projects: [] });
    const store = workspace.factoryStore;
    await store.put(factory, 'checks', 'r-0', { ok: true }, 'User');
    const first = (await store.item({ factory, collection: 'checks', id: 'r-0' }))!;
    await store.takeIn(factory, Array.from({ length: 10_000 }, (_, i) => ({ remoteId: `remote-${i + 1}`, item: { factory, collection: 'checks', id: `r-${i + 1}`, fields: first.fields } })));
    const token = newLaunchToken();
    const server = createKestrelServer(workspace, { port: 0, token, allowedOrigins: [] }, runtime);
    await server.listen();
    const ask = async (path: string, body?: unknown) =>
      (await fetch(`http://127.0.0.1:${server.port()}/api/factories/${factory}/data/checks${path}`, { headers: { Authorization: `Bearer ${token}` }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) })).json();
    try {
      expect(((await ask('?limit=10020')) as StorePageView).rows).toHaveLength(10_001);
      const { ids } = await ask('/matching') as { ids: string[] };
      expect(ids).toHaveLength(10_001);
      expect(await ask('/export')).toHaveLength(10_001);
      expect(await ask('/export', { ids })).toHaveLength(10_001);
      const { records } = await ask('/revisions', { ids }) as { records: [string, string][] };
      expect(await ask('/delete', { records })).toMatchObject({ deleted: 10_001 });
    } finally {
      await server.close();
      await runtime.shutdown();
    }
  }, 30_000);

  it('answers its routes with the token only, breaks off a failed export, and tells windows of a change', async () => {
    const db = memoryPersistence();
    const workspace = new Workspace(db);
    const agents = () => new FakeAgents().adapter();
    const runtime = new SessionRuntime(workspace, { claude: agents(), codex: agents(), opencode: agents() }, realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-data-'))), { titleWait: () => Promise.resolve() });
    await turnFactoriesOn(runtime);
    const { id: factory } = await runtime.factories.create({ name: 'Ops', purpose: 'Anything', projects: [] });
    const token = newLaunchToken();
    const server = createKestrelServer(workspace, { port: 0, token, allowedOrigins: [] }, runtime);
    await server.listen();
    const at = `http://127.0.0.1:${server.port()}/api/factories/${factory}/data`;
    const ask = (path: string, body?: unknown) => fetch(at + path, { headers: { Authorization: `Bearer ${token}` }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
    const ws = new WebSocket(`ws://127.0.0.1:${server.port()}/ws`, ['kestrel', token] as never, { headers: { Authorization: `Bearer ${token}` } });
    const marks: Record<string, string>[] = [];
    ws.on('message', (data) => {
      const message = JSON.parse(String(data)) as { type: string; view: Record<string, string> };
      if (message.type === 'factory-stores') marks.push(message.view);
    });
    try {
      await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject));
      expect((await fetch(at)).status).toBe(401);
      expect(await (await ask('')).json()).toEqual({ location: 'local', collections: [] });
      const long = '0_5_0-beta_23-darwin-arm64-codex-0_181_0-alpha_30';
      await workspace.factoryStore.put(factory, 'checks', long, { ok: true, 'who-ran': 'me' }, 'User');
      await workspace.factoryStore.put(factory, 'checks', 'other', { ok: false }, 'User');
      expect(await (await ask('')).json()).toMatchObject({ collections: [{ name: 'checks', count: 2 }] });
      const page = await (await ask(`/checks?limit=20&search=ME&path=${encodeURIComponent('/ok')}&is=true`)).json() as StorePageView;
      expect(page).toMatchObject({ total: 2, matched: 1, columns: ['/ok', '/who-ran'], rows: [{ id: long, cells: ['true', 'me'] }] });
      expect((await ask('/checks')).status).toBe(409);
      expect((await ask('/checks?limit=100001')).status).toBe(409);
      expect(await (await ask(`/checks/records/${long}`)).json()).toMatchObject({ record: { id: long, writer: 'User', sync: { state: 'local' } } });
      expect(await (await ask('/checks/matching')).json()).toEqual({ ids: [long, 'other'] });
      expect(await (await ask('/checks/export')).json()).toHaveLength(2);
      expect(await (await ask('/checks/export', { ids: ['other'] })).json()).toMatchObject([{ id: 'other' }]);
      expect((await ask('/checks/export', { ids: ['nope'] })).status).toBe(409);
      expect((await ask('/checks/export', { ids: [] })).status).toBe(409);
      expect((await fetch(at.replace(factory, 'nest'), { headers: { Authorization: `Bearer ${token}` } })).status).toBe(409);
      await workspace.background.quiesce();
      await vi.waitFor(() => expect(marks.at(-1)?.[factory]).toBeTruthy());

      // The database fails on the second batch: the answer breaks, so no part of it can be saved as the whole.
      const scan = db.storeScan;
      let calls = 0;
      db.storeScan = (...args) => (calls++ ? Promise.reject(new Error('disk')) : scan(...args));
      const broken = await ask('/checks/export');
      await expect(broken.blob()).rejects.toThrow();
    } finally {
      ws.terminate();
      await server.close();
      await runtime.shutdown();
    }
  });
});
