// What a person changes on a factory's Data page (factories/store-edit.ts, store-routes.ts): only the fields they
// changed, never over another change or a record that is there, and exactly the records they confirmed deleted.
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { STORE_COLLECTIONS_MAX, STORE_NAMES_UNKNOWN, STORE_UPDATE_NEEDED, type StoreLocation, type StoreValue } from '@kestrel/agent-contract/factories';
import type { StoreRead, StoreWriteAnswer } from '@kestrel/factories';
import { createKestrelServer } from '../http.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import { sqlitePersistence } from '../persistence/sqlite.ts';
import type { Persistence } from '../persistence/types.ts';
import { SessionRuntime } from '../runtime.ts';
import { newLaunchToken } from '../security.ts';
import { FakeAgents } from '../test-agent.ts';
import { turnFactoriesOn } from '../test-factories.ts';
import { Workspace } from '../workspace.ts';
import { asStoreItem } from '../shared/factory-store-replica.ts';
import { StoreBrowser } from './store-browse.ts';
import { StoreEditor } from './store-edit.ts';
import { FactoryStore, storeRead, storeRevision } from './store.ts';

const F = 'factory-1';
let open: Persistence[] = [];
afterEach(async () => {
  for (const db of open) await db.close();
  open = [];
});

describe.each([['memory', memoryPersistence], ['sqlite', () => sqlitePersistence(':memory:')]] as const)('the Data page’s writes (%s)', (_name, make) => {
  function world(location: StoreLocation = 'account') {
    const db = make();
    open.push(db);
    let at = 1_000;
    const store = new FactoryStore(db, () => ++at);
    const state = { location };
    return { db, store, state, editor: new StoreEditor(db, store, async () => state.location), browser: new StoreBrowser(db, store, async () => state.location) };
  }
  const savedOf = (answer: StoreWriteAnswer): StoreRead => {
    if (!('saved' in answer)) throw new Error('It was not saved.');
    return answer.saved;
  };

  it('writes only the fields given, as a person, and leaves the rest and its order as they were', async () => {
    const { store, editor } = world();
    const made = await store.put(F, 'a', 'one', { z: { deep: [1, { y: 1, b: 2 }] }, keep: 0.1, old: null }, 'Run 1 stage check');
    const saved = savedOf(await editor.write(F, 'a', { id: 'one', read: storeRevision(made), fields: { z: { deep: [1, { y: 1, b: 3 }] }, fresh: '' }, remove: ['old'] }));
    expect(JSON.stringify(saved.fields)).toBe('{"z":{"deep":[1,{"y":1,"b":3}]},"keep":0.1,"fresh":""}');
    expect(saved).toMatchObject({ writer: 'User', madeAt: made.madeAt });
    // Only what changed is stamped as changed, so another computer's later write of `keep` still stands.
    const item = await store.item({ factory: F, collection: 'a', id: 'one' });
    expect(item!.fields['field:keep']![0]).toBe(made.changedAt);
    expect(item!.fields['field:z']![0]).toBe(saved.changedAt);
  });

  it('answers a write over another change with the record as it is, and one of a deleted record with none', async () => {
    const { store, editor } = world();
    const read = await store.put(F, 'a', 'one', { x: 1, y: 1 }, 'User');
    const theirs = await store.put(F, 'a', 'one', { x: 2 }, 'Session s');
    expect(await editor.write(F, 'a', { id: 'one', read: storeRevision(read), fields: { x: 3 } })).toEqual({ changed: storeRead(theirs) });
    expect(await store.get(F, 'a', 'one')).toEqual(theirs);
    // Saving over the newer change is guarded by it too.
    const newer = await store.put(F, 'a', 'one', { y: 2 }, 'Session s');
    expect(await editor.write(F, 'a', { id: 'one', read: storeRevision(theirs), fields: { x: 3 } })).toEqual({ changed: storeRead(newer) });
    expect(savedOf(await editor.write(F, 'a', { id: 'one', read: storeRevision(newer), fields: { x: 3 } })).fields).toEqual({ x: 3, y: 2 });
    await store.delete(F, 'a', 'one');
    expect(await editor.write(F, 'a', { id: 'one', read: storeRevision(newer), fields: { x: 3 } })).toEqual({ changed: null });
    expect(await store.get(F, 'a', 'one')).toBeNull();
    // Deleted and made again since: another record, not the one read.
    const again = await store.put(F, 'a', 'one', { x: 9 }, 'User');
    expect(await editor.write(F, 'a', { id: 'one', read: storeRevision(read), fields: { x: 3 } })).toEqual({ changed: storeRead(again) });
  });

  it('takes a change another computer made earlier, and sent later, for a change', async () => {
    // Two computers from one start: a is changed there first, b here after it, and only then does a's change arrive.
    const { store, editor } = world();
    const made = await store.put(F, 'a', 'one', { a: 1, b: 1 }, 'User');
    const address = { factory: F, collection: 'a', id: 'one' };
    const theirs = new FactoryStore(memoryPersistence(), () => made.changedAt + 1);
    const { fields } = (await store.item(address))!;
    await theirs.takeIn(F, [{ remoteId: 'r', item: { ...address, fields } }]);
    await theirs.put(F, 'a', 'one', { a: 2 }, 'User');
    await store.put(F, 'a', 'one', { b: 2 }, 'User');
    const read = await store.put(F, 'a', 'one', { b: 3 }, 'User');
    const { records } = await editor.revisions(F, 'a', ['one']);
    await store.takeIn(F, [{ remoteId: 'r', item: { ...address, fields: (await theirs.item(address))!.fields } }]);
    const now = (await store.get(F, 'a', 'one'))!;
    expect(now).toEqual({ ...read, fields: { a: 2, b: 3 } });
    expect(await editor.write(F, 'a', { id: 'one', read: storeRevision(read), fields: { a: 9 } })).toEqual({ changed: storeRead(now) });
    expect(await editor.remove(F, 'a', records)).toEqual({ deleted: 0, gone: [], changed: ['one'], unreadable: [] });
    expect(await store.get(F, 'a', 'one')).toEqual(now);
    expect(savedOf(await editor.write(F, 'a', { id: 'one', read: storeRevision(now), fields: { a: 9 } })).fields).toEqual({ a: 9, b: 3 });
  });

  it('neither keeps nor takes in a removal whose name looks like a key', async () => {
    const { store, editor } = world();
    const name = `ghp_${'a1B2'.repeat(9)}`;
    const address = { factory: F, collection: 'a', id: 'one' };
    const made = await store.put(F, 'a', 'one', { x: 1 }, 'User');
    const before = await store.item(address);
    await expect(editor.write(F, 'a', { id: 'one', read: storeRevision(made), remove: [name] })).rejects.toThrow('looks like a key');
    await expect(store.put(F, 'a', 'one', { x: 2 }, 'User', undefined, undefined, [name])).rejects.toThrow('looks like a key');
    expect(await store.putMany(F, 'a', [{ id: 'one', remove: [name] }], 'User')).toMatchObject({ written: [], refused: [{ id: 'one' }] });
    expect(await store.item(address)).toEqual(before);
    const at = made.changedAt;
    expect(asStoreItem({ ...address, fields: { ...before!.fields, 'removed:plain': [at, true] } })).not.toBeNull();
    expect(asStoreItem({ ...address, fields: { ...before!.fields, [`removed:${name}`]: [at, true] } })).toBeNull();
  });

  it('makes a record only where there is none, however many ask at once', async () => {
    const { store, editor } = world();
    const answers = await Promise.all(['first', 'second', 'third'].map((who) => editor.write(F, 'new-one', { id: 'one', read: null, fields: { who } })));
    expect(answers.filter((answer) => 'saved' in answer)).toHaveLength(1);
    const held = await store.get(F, 'new-one', 'one');
    expect(answers.filter((answer) => 'changed' in answer)).toEqual([{ changed: storeRead(held!) }, { changed: storeRead(held!) }]);
    await store.delete(F, 'new-one', 'one');
    expect(savedOf(await editor.write(F, 'new-one', { id: 'one', read: null, fields: {} })).fields).toEqual({});
    await expect(editor.write(F, 'a', { id: 'not a name', read: null, fields: {} })).rejects.toThrow('plain names');
    await expect(editor.write(F, 'a', { id: 'two', read: null, fields: { 'not a name': 1 } })).rejects.toThrow('field names');
    await expect(editor.write(F, 'a', { id: 'two', read: null, fields: { text: 'x'.repeat(65 * 1024) } })).rejects.toThrow('64 KB');
    await expect(editor.write(F, 'a', { id: 'two', read: null, fields: { text: `ghp_${'a1B2'.repeat(9)}` } })).rejects.toThrow('looks like a key');
    expect(await store.get(F, 'a', 'two')).toBeNull();
  });

  it('makes a collection with its first record, only where there is none, however many ask at once', async () => {
    const { store, editor } = world();
    const make = (collection: string, id: string, fields: Record<string, StoreValue> = { id }) => editor.write(F, collection, { id, read: null, newCollection: true, fields });
    const answers = await Promise.all(['a', 'b', 'c'].map((id) => make('settings', id)));
    expect(answers.filter((answer) => 'saved' in answer)).toHaveLength(1);
    expect(answers.filter((answer) => 'exists' in answer)).toEqual([{ exists: null }, { exists: null }]);
    expect(await store.collections(F)).toMatchObject([{ name: 'settings', count: 1 }]);
    const [held] = await store.list(F, 'settings');
    // With the record's id taken there too, it is told what holds it: a write whose answer was lost knows its own.
    expect(await make('settings', held!.id)).toEqual({ exists: storeRead(held!) });
    expect(savedOf(await editor.write(F, 'settings', { id: 'joined', read: null, fields: {} })).id).toBe('joined');
    // Gone with its last record, the name is free again.
    await store.delete(F, 'settings');
    expect(savedOf(await make('settings', 'again')).id).toBe('again');
  });

  it('holds a new collection to the store’s names and limits', async () => {
    const { store, editor } = world();
    const make = (collection: string) => editor.write(F, collection, { id: 'one', read: null, newCollection: true, fields: {} });
    await expect(make('not a name')).rejects.toThrow('plain names');
    await expect(make('x'.repeat(121))).rejects.toThrow('plain names');
    await expect(make(`ghp_${'a1B2'.repeat(9)}`)).rejects.toThrow('looks like a key');
    for (let i = 0; i < STORE_COLLECTIONS_MAX; i++) await store.put(F, `c-${i}`, 'one', {}, 'User');
    await expect(make('one-more')).rejects.toThrow(`already has ${STORE_COLLECTIONS_MAX} collections`);
    expect(await store.collections(F)).toHaveLength(STORE_COLLECTIONS_MAX);
  });

  it('never calls a name free while it cannot know every collection', async () => {
    const { store, state, editor, browser } = world();
    const make = (collection: string) => editor.write(F, collection, { id: 'one', read: null, newCollection: true, fields: {} });
    const synced = async (collection: string) => {
      await store.put(F, collection, 'one', {}, 'User');
      await store.delivered((await store.item({ factory: F, collection, id: 'one' }))!, `remote-${collection}`, null);
    };
    await synced('known');
    store.remoteIdOf = ({ collection }) => `remote-${collection}`;
    // One that cannot be read, of a collection that is known: only that name is in doubt, once nothing is left of it here.
    await store.takeIn(F, [{ remoteId: 'remote-known', item: 'unreadable' }]);
    expect((await browser.collections(F)).namesUnknown).toBeUndefined();
    expect(await make('known')).toMatchObject({ exists: { id: 'one' } });
    expect(savedOf(await make('free')).id).toBe('one');
    await store.delete(F, 'known', 'one');
    await expect(make('known')).rejects.toThrow(STORE_NAMES_UNKNOWN);
    // One never read here can be of any collection.
    await store.takeIn(F, [{ remoteId: 'remote-never-read', item: 'unreadable' }]);
    expect(await browser.collections(F)).toMatchObject({ namesUnknown: true });
    await expect(make('any')).rejects.toThrow(STORE_NAMES_UNKNOWN);
    expect(await make('free')).toMatchObject({ exists: { id: 'one' } });
    state.location = 'waiting';
    await expect(make('any')).rejects.toThrow('has not read the factory store');
    expect((await store.collections(F)).map(({ name }) => name)).toEqual(['free']);
    state.location = 'local';
    expect(savedOf(await make('any')).id).toBe('one');
  });

  it('makes no collection by way of a new record either, while its name may be taken', async () => {
    const { store, editor } = world();
    const add = (collection: string, id: string) => editor.write(F, collection, { id, read: null, fields: {} });
    await add('kept', 'one');
    await add('emptied', 'one');
    store.remoteIdOf = ({ collection, id }) => `remote-${collection}-${id}`;
    await store.takeIn(F, [{ remoteId: 'remote-never-read', item: 'unreadable' }]);
    await expect(add('unused', 'one')).rejects.toThrow(STORE_NAMES_UNKNOWN);
    expect(savedOf(await add('kept', 'two')).id).toBe('two');
    expect(savedOf(await add('emptied', 'two')).id).toBe('two');
    // Its last records are deleted while the form is open.
    await store.delete(F, 'emptied');
    await expect(add('emptied', 'three')).rejects.toThrow(STORE_NAMES_UNKNOWN);
    expect((await store.collections(F)).map(({ name }) => name)).toEqual(['kept']);
  });

  it('gives a record made again with a deleted one’s ID another time of making', async () => {
    const { store, editor } = world();
    const first = savedOf(await editor.write(F, 'a', { id: 'one', read: null, fields: { owner: 'A' } }));
    const edited = savedOf(await editor.write(F, 'a', { id: 'one', read: first.revision, fields: { owner: 'B' } }));
    expect(edited.madeAt).toBe(first.madeAt);
    await store.delete(F, 'a', 'one');
    const again = savedOf(await editor.write(F, 'a', { id: 'one', read: null, fields: { owner: 'A' } }));
    expect(again.madeAt).toBeGreaterThan(first.madeAt);
    expect(await editor.write(F, 'a', { id: 'one', read: edited.revision, fields: { approved: true } })).toMatchObject({ changed: { madeAt: again.madeAt } });
  });

  it('offers the same to every other writer of the store', async () => {
    const { store } = world();
    const put = (id: string, expect: number | null) => store.operate(F, { op: 'put', collection: 'a', id, fields: { x: 1 }, expect }, 'Command', 'account');
    await put('one', null);
    await expect(put('one', null)).rejects.toThrow('already a record "one"');
    expect(await store.putMany(F, 'a', [{ id: 'one', fields: {}, expect: null }, { id: 'two', fields: {}, expect: null }, { id: 'two', fields: {}, expect: null }], 'Command'))
      .toMatchObject({ written: [{ id: 'two' }], refused: [{ id: 'one', reason: expect.stringContaining('already a record') }, { id: 'two' }] });
  });

  it('deletes exactly the records confirmed, as they were, and names every other', async () => {
    const { store, editor } = world();
    await store.putMany(F, 'a', Array.from({ length: 6 }, (_, i) => ({ id: `r-${i}`, fields: { i } })), 'Run 1');
    const { records } = await editor.revisions(F, 'a', ['r-0', 'r-1', 'r-2', 'r-3', 'nope']);
    expect(records.map(([id]) => id)).toEqual(['r-0', 'r-1', 'r-2', 'r-3']);
    await store.put(F, 'a', 'r-1', { i: 'changed' }, 'Run 2');
    await store.delete(F, 'a', 'r-2');
    expect(await editor.remove(F, 'a', [...records, records[0]!])).toEqual({ deleted: 2, gone: ['r-2'], changed: ['r-1'], unreadable: [] });
    expect((await store.list(F, 'a', { sort: 'i' })).map(({ id }) => id).sort()).toEqual(['r-1', 'r-4', 'r-5']);
    // Carried to the other computers as a delete, not as something never seen.
    expect(await store.item({ factory: F, collection: 'a', id: 'r-0' })).toMatchObject({ pending: true, fields: { deleted: [expect.any(Number), true] } });
    await expect(editor.remove(F, 'a', [['not a name', 'x']])).rejects.toThrow('plain names');
  });

  it('deletes all or none when the write fails on the way', async () => {
    const { db, store, editor } = world();
    await store.putMany(F, 'a', Array.from({ length: 5 }, (_, i) => ({ id: `r-${i}`, fields: { i } })), 'Run 1');
    const { records } = await editor.revisions(F, 'a', ['r-0', 'r-1', 'r-2']);
    const transaction = db.transaction.bind(db);
    db.transaction = (work) => transaction((tx) => {
      let calls = 0;
      return work(new Proxy(tx, { get: (target, name) => (name === 'deleteStoreRecords' ? (...args: Parameters<Persistence['deleteStoreRecords']>) => (++calls === 3 ? Promise.reject(new Error('disk')) : target.deleteStoreRecords(...args)) : (target as never)[name]) }));
    });
    await expect(editor.remove(F, 'a', records)).rejects.toThrow('disk');
    db.transaction = transaction;
    expect(await store.count(F, 'a')).toBe(5);
    expect(await store.item({ factory: F, collection: 'a', id: 'r-0' })).toMatchObject({ fields: { 'field:i': [expect.any(Number), 0] } });
  });

  it('never writes over or deletes a record a newer Kestrel wrote, and says why', async () => {
    const { store, state, editor } = world();
    const held = async (id: string) => {
      const made = await store.put(F, 'a', id, { x: 1 }, 'User');
      await store.delivered((await store.item({ factory: F, collection: 'a', id }))!, `remote-${id}`, null);
      return made;
    };
    const [stale, fine] = [await held('stale'), await held('fine')];
    await store.takeIn(F, [{ remoteId: 'remote-stale', item: 'unreadable' }, { remoteId: 'remote-never-read', item: 'unreadable' }]);
    await expect(editor.write(F, 'a', { id: 'stale', read: storeRevision(stale), fields: { x: 2 } })).rejects.toThrow(STORE_UPDATE_NEEDED);
    expect(await editor.remove(F, 'a', [['stale', storeRevision(stale)], ['fine', storeRevision(fine)]])).toEqual({ deleted: 1, gone: [], changed: [], unreadable: ['stale'] });
    // One never read here has no name here: the id it would travel under says whether it is taken.
    const make = (id: string) => editor.write(F, 'a', { id, read: null, fields: { x: 1 } });
    await expect(make('never-read')).rejects.toThrow('While it is not connected');
    store.remoteIdOf = ({ id }) => `remote-${id}`;
    await expect(make('never-read')).rejects.toThrow(STORE_UPDATE_NEEDED);
    expect(savedOf(await make('free')).id).toBe('free');
    // A store that is this computer's alone is judged by what is here.
    state.location = 'local';
    expect(savedOf(await make('never-read')).id).toBe('never-read');
  });

  it('writes nothing before the account was read here', async () => {
    const { store, editor } = world('waiting');
    const made = await store.put(F, 'a', 'one', { x: 1 } as Record<string, StoreValue>, 'User');
    await expect(editor.write(F, 'a', { id: 'two', read: null, fields: {} })).rejects.toThrow('has not read the factory store');
    await expect(editor.revisions(F, 'a', ['one'])).rejects.toThrow('has not read the factory store');
    await expect(editor.remove(F, 'a', [['one', storeRevision(made)]])).rejects.toThrow('has not read the factory store');
    expect(await store.count(F, 'a')).toBe(1);
  });
});

describe('the Data page’s writes over the server', () => {
  it('takes them with the token from the app’s own page only, and refuses what does not say what it read', async () => {
    const workspace = new Workspace(memoryPersistence());
    const agents = () => new FakeAgents().adapter();
    const runtime = new SessionRuntime(workspace, { claude: agents(), codex: agents(), opencode: agents() }, realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-data-'))), { titleWait: () => Promise.resolve() });
    await turnFactoriesOn(runtime);
    const { id: factory } = await runtime.factories.create({ name: 'Ops', purpose: 'Anything', projects: [] });
    const token = newLaunchToken();
    const server = createKestrelServer(workspace, { port: 0, token, allowedOrigins: [] }, runtime);
    await server.listen();
    const at = `http://127.0.0.1:${server.port()}/api/factories/${factory}/data/checks`;
    const send = (method: string, path: string, body: unknown, headers: Record<string, string> = {}) =>
      fetch(at + path, { method, headers: { Authorization: `Bearer ${token}`, ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
    try {
      expect((await send('PUT', '/records/one', { expect: null, fields: {} }, { Authorization: 'Bearer no' })).status).toBe(401);
      expect((await send('POST', '/delete', { records: [['one', 'x']] }, { Origin: 'http://elsewhere.example' })).status).toBe(403);
      const { saved } = await (await send('PUT', '/records/one', '{"expect": null, "fields": {"__proto__": {"k": 1}, "n": 0.1}}')).json() as { saved: StoreRead };
      expect(Object.keys(saved.fields)).toEqual(['__proto__', 'n']);
      expect(saved.writer).toBe('User');
      expect(await (await send('PUT', '/records/one', { expect: null, fields: {} })).json()).toEqual({ changed: saved });
      for (const body of [{ fields: { n: 1 } }, { expect: 7, fields: {} }, { expect: null }, { expect: null, fields: [] }, { expect: null, fields: {}, remove: 'n' }, { expect: null, fields: {}, other: 1 }]) {
        const answer = await send('PUT', '/records/two', body);
        expect([body, answer.status]).toEqual([body, 'other' in body ? 200 : 409]);
      }
      expect(await (await send('PUT', '/records/new', { expect: null, fields: {}, newCollection: true })).json()).toEqual({ exists: null });
      expect((await send('PUT', '/records/one', { expect: saved.revision, fields: {}, newCollection: true })).status).toBe(409);
      // Past the record's limit is said in the store's own words, not as a body too large.
      expect(await (await send('PUT', '/records/three', { expect: null, fields: { text: 'é'.repeat(200_000) } })).json()).toMatchObject({ error: expect.stringContaining('64 KB') });
      const { records } = await (await send('POST', '/revisions', { ids: ['one', 'gone'] })).json() as { records: [string, string][] };
      expect(records).toEqual([['one', saved.revision]]);
      for (const body of [{}, { records: [] }, { records: ['one'] }, { records: [['one']] }, { records: [['one', 7]] }, { ids: ['one'] }]) expect((await send('POST', '/delete', body)).status).toBe(409);
      expect(await (await send('POST', '/delete', { records })).json()).toEqual({ deleted: 1, gone: [], changed: [], unreadable: [] });
      expect((await fetch(at.replace(factory, 'nest') + '/records/one', { method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: '{"expect":null,"fields":{}}' })).status).toBe(409);
      const most = Array.from({ length: 20_000 }, (_, i) => [String(i).padStart(120, 'x'), saved.revision]);
      expect(await (await send('POST', '/delete', { records: most })).json()).toMatchObject({ deleted: 0, gone: expect.objectContaining({ length: 20_000 }) });
      const over = [...most, ['one', saved.revision]];
      expect(await (await send('POST', '/delete', { records: over })).json()).toMatchObject({ error: expect.stringContaining('up to 20,000 records') });
      expect(await (await send('POST', '/revisions', { ids: over.map(([id]) => id) })).json()).toMatchObject({ error: expect.stringContaining('up to 20,000 records') });
    } finally {
      await server.close();
      await runtime.shutdown();
    }
  });
});
