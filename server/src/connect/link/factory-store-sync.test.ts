import { ServiceRefusal } from './service.ts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FactoryStore } from '../../factories/store.ts';
import { memoryPersistence } from '../../persistence/memory.ts';
import { STORE_DEPTH_MAX, STORE_REMOVED_MAX, STORE_UPDATE_NEEDED, type StoreValue } from '@kestrel/agent-contract/factories';
import { openRecord, sealRecord, tagOf } from '../account-key.ts';
import { FakeHeldService } from './connect-fakes.ts';
import { FactoryStoreSync } from './factory-store-sync.ts';
import { BATCH_WRITES_RECHECK_MS, HeldApi, type ServiceCall } from './held-api.ts';

const key = { generation: 1, adk: Buffer.alloc(32, 1), idKey: Buffer.alloc(32, 2) };
const address = { factory: 'factory', collection: 'tickets', id: 'A' };
const runners: FactoryStoreSync[] = [];
/** The list the withdrawal markers are written in; everything else listed is a store item. */
const markersList = tagOf(key.idKey, 'factory-store-withdrawals');
const isItem = (record: { list: string | null }) => record.list !== null && record.list !== markersList;

function computer(service: FakeHeldService, device: string, factoryIds = ['factory'], db = memoryPersistence(), paged?: 'supported' | 'rejected', uploadRefusal?: () => ServiceRefusal | undefined) {
  let clock = 10;
  const sharing = new Map<string, { at: number; withdrawn: boolean; owner?: string }>();
  service.addDevice(device, device, 'desktop');
  const writes: string[] = [];
  const feeds: string[] = [];
  const batches: number[] = [];
  const store = new FactoryStore(db, () => clock);
  let puts = 0;
  const hooks: { beforePut?: (n: number) => Promise<void> | void; beforeRead?: () => void } = {};
  const call: ServiceCall = async (method, path, body) => {
    if (method === 'POST' && path === '/held/records/write' && !service.beforeBatchWrites) {
      // Each record of a batch is counted and may be refused exactly as its own PUT would be.
      const results: unknown[] = [];
      batches.push((body as { records: unknown[] }).records.length);
      for (const { id, ...rest } of (body as { records: { id: string }[] }).records) {
        writes.push(`/held/records/${encodeURIComponent(id)}`);
        const refusal = uploadRefusal?.();
        if (refusal) { results.push({ id, error: { code: refusal.code, message: refusal.message } }); continue; }
        try {
          results.push({ id, record: (await service.call(device, 'PUT', `/held/records/${encodeURIComponent(id)}`, rest) as { record: unknown }).record });
        } catch (error) {
          if (!(error instanceof ServiceRefusal)) throw error;
          results.push({ id, error: { code: error.code, message: error.message } });
        }
      }
      return { results };
    }
    if (method === 'PUT') {
      writes.push(path);
      await hooks.beforePut?.(++puts);
      const refusal = uploadRefusal?.();
      if (refusal) throw refusal;
    }
    if (path.includes('/held/records/read')) hooks.beforeRead?.();
    if (path.startsWith('/held/changes')) {
      feeds.push(path);
      if (paged === 'rejected' && path.includes('paged=1')) throw new ServiceRefusal(400, 'bad-request', 'Unrecognized query field.');
      if (paged === 'supported' && path.includes('paged=1')) {
        return service.call(device, method, path, body).then((raw) => {
          const feed = raw as { changes: { seq: number }[]; next: number; more: boolean };
          if (feed.changes.length <= 100) return feed;
          return { changes: feed.changes.slice(0, 100), next: feed.changes[99]!.seq, more: true };
        });
      }
    }
    return service.call(device, method, path, body);
  };
  // As in production, every pass gets an API of its own; only what the service can do is kept across them.
  const batchWrites = { unsupportedUntil: 0 };
  const sync = new FactoryStoreSync({ store, registry: null, link: () => ({ api: new HeldApi(call, undefined, undefined, batchWrites, () => clock), key }), keyFor: () => key.adk, factories: async () => factoryIds, sharing: async () => sharing, device: () => device, pagedChanges: async () => paged !== undefined, now: () => clock });
  runners.push(sync);
  return { store, sync, writes, feeds, batches, sharing, hooks, time: (at: number) => { clock = at; } };
}

function service() {
  const held = new FakeHeldService();
  held.generation = 1;
  return held;
}

afterEach(async () => {
  for (const runner of runners.splice(0)) await runner.close();
});

describe('per-record factory store sync', () => {
  it('sends only the edited record, merges overlapping writes and carries a delete', async () => {
    const held = service();
    const left = computer(held, 'left');
    const right = computer(held, 'right');
    await left.store.put('factory', 'tickets', 'A', { title: 'first', state: 'new' }, 'Left');
    await left.store.put('factory', 'tickets', 'B', { title: 'second' }, 'Left');
    await left.sync.pass();
    await right.sync.pass();
    left.writes.length = 0;
    left.time(20);
    right.time(30);
    await left.store.put('factory', 'tickets', 'A', { state: 'left', priority: 4 }, 'Left');
    await right.store.put('factory', 'tickets', 'A', { state: 'right', seen: true }, 'Right');
    await left.sync.pass();
    expect(left.writes).toHaveLength(1);
    const record = held.records.get(left.writes[0]!.split('/').at(-1)!)!;
    expect(openRecord(key.adk, record.body, 'record', record.id, 1)).toMatchObject({ id: 'A' });
    await right.sync.pass();
    await left.sync.pass();
    expect(await left.store.get('factory', 'tickets', 'A')).toMatchObject({
      fields: { title: 'first', state: 'right', priority: 4, seen: true }, writer: 'Right',
    });
    left.time(40);
    await left.store.delete('factory', 'tickets', 'A');
    await left.sync.pass();
    await right.sync.pass();
    expect(await right.store.get('factory', 'tickets', 'A')).toBeNull();
    expect(await right.store.get('factory', 'tickets', 'B')).not.toBeNull();
    expect(held.records.size).toBe(2);
    const sibling = [...held.records.values()].find((entry) => entry.id !== record.id)!;
    await held.call('left', 'DELETE', `/held/records/${sibling.id}`);
    await right.sync.pass();
    expect(await right.store.get('factory', 'tickets', 'B')).toBeNull();
  });

  it.each([false, true])('uploads a hundred records in one write, reading the withdrawal marker before and after it (service from before batches, read between each few too: %s)', async (old) => {
    const held = service();
    held.beforeBatchWrites = old;
    const left = computer(held, 'left');
    const right = computer(held, 'right');
    await left.sync.pass();
    await left.store.putMany('factory', 'tickets', Array.from({ length: 150 }, (_, i) => ({ id: `A-${i}`, fields: { i } })), 'Left');
    const mark = held.calls.length;
    while (await left.sync.pass()) { /* Run the bounded passes explicitly. */ }
    const calls = held.calls.slice(mark);
    expect(held.records.size).toBe(150);
    expect(left.batches).toEqual(old ? [] : [100, 50]);
    // A service from before batches is asked once, answers 404, and every record then goes as its own PUT.
    expect(calls.filter((call) => call === 'POST /held/records/write')).toHaveLength(old ? 1 : 0);
    expect(calls.filter((call) => call.startsWith('PUT /held/records/'))).toHaveLength(150);
    expect(calls.filter((call) => call.includes('/held/records/read')).length).toBeLessThan(old ? 40 : 20);
    expect((await left.store.pending('factory', 200)).length).toBe(0);
    while (await right.sync.pass()) { /* Read it all. */ }
    expect(await right.store.count('factory', 'tickets')).toBe(150);
  });

  it('asks a service from before batches again only after the recheck time, across passes', async () => {
    const held = service();
    held.beforeBatchWrites = true;
    const left = computer(held, 'left');
    const asked = () => held.calls.filter((call) => call === 'POST /held/records/write').length;
    for (const [at, id] of ['A', 'B', 'C'].entries()) {
      await left.store.put('factory', 'tickets', id, { at }, 'Left');
      await left.sync.pass();
    }
    expect(asked()).toBe(1);
    held.beforeBatchWrites = false;
    left.time(10 + BATCH_WRITES_RECHECK_MS);
    await left.store.put('factory', 'tickets', 'D', { at: 4 }, 'Left');
    await left.sync.pass();
    expect(left.batches).toEqual([1]);
    expect(held.records.size).toBe(4);
  });

  it('leaves nothing on the old list when the factory is withdrawn and restored while records go one by one', async () => {
    const held = service();
    held.beforeBatchWrites = true;
    const enabled = ['factory'];
    const left = computer(held, 'left');
    const right = computer(held, 'right', enabled);
    await right.sync.pass();
    await left.sync.pass();
    await left.store.putMany('factory', 'tickets', Array.from({ length: 20 }, (_, i) => ({ id: `A-${i}`, fields: { i } })), 'Left');
    left.hooks.beforePut = async (n) => {
      if (n === 2) {
        // Another computer withdraws the factory and restores it between this computer's writes.
        enabled.length = 0;
        right.sharing.set('factory', { at: 20, withdrawn: true, owner: 'right' });
        while (await right.sync.pass()) { /* The sweep. */ }
        enabled.push('factory');
        right.sharing.set('factory', { at: 30, withdrawn: false });
        while (await right.sync.pass()) { /* Restored, under a new epoch. */ }
      }
      // One write's answer is lost on the way back: it may or may not have landed.
      if (n === 5) throw new Error('socket hang up');
    };
    await left.sync.pass().catch(() => undefined);
    left.hooks.beforePut = undefined;
    expect([...held.records.values()].filter(isItem)).toEqual([]);
    // This computer reads the restore from its factory book, as it would.
    left.sharing.set('factory', { at: 30, withdrawn: false });
    // Nothing from the old epoch is left; the next passes write every record once under the new one.
    while (await left.sync.pass()) { /* Upload under the new epoch. */ }
    expect([...held.records.values()].filter(isItem)).toHaveLength(20);
    while (await right.sync.pass()) { /* Read it. */ }
    expect(await right.store.count('factory', 'tickets')).toBe(20);
  });

  it('deletes on its next upload what a write may have left when the service could not be asked afterwards', async () => {
    const held = service();
    held.beforeBatchWrites = true;
    const enabled = ['factory'];
    const left = computer(held, 'left');
    const right = computer(held, 'right', enabled);
    await right.sync.pass();
    await left.sync.pass();
    await left.store.putMany('factory', 'tickets', Array.from({ length: 4 }, (_, i) => ({ id: `A-${i}`, fields: { i } })), 'Left');
    let down = false;
    left.hooks.beforePut = async (n) => {
      if (n === 2) {
        // Another computer withdraws and restores the factory while these writes are under way.
        enabled.length = 0;
        right.sharing.set('factory', { at: 20, withdrawn: true, owner: 'right' });
        while (await right.sync.pass()) { /* The sweep. */ }
        enabled.push('factory');
        right.sharing.set('factory', { at: 30, withdrawn: false });
        while (await right.sync.pass()) { /* Restored. */ }
      }
      if (n === 4) {
        // The last write's answer is lost, and then the service cannot be reached to read the marker.
        down = true;
        throw new Error('socket hang up');
      }
    };
    left.hooks.beforeRead = () => { if (down) throw new Error('connect ECONNREFUSED'); };
    await expect(left.sync.pass()).rejects.toThrow('ECONNREFUSED');
    left.hooks.beforePut = left.hooks.beforeRead = undefined;
    // The writes go together: the one held back by the restore landed on the old list after its sweep.
    expect([...held.records.values()].filter(isItem)).toHaveLength(1);
    left.sharing.set('factory', { at: 30, withdrawn: false });
    await left.sync.pass();
    while (await left.sync.pass()) { /* Upload under the new epoch. */ }
    expect([...held.records.values()].filter(isItem)).toHaveLength(4);
  });

  it('settles the writes of earlier groups when the marker cannot be read between groups, on a pass with nothing to upload, after a restart', async () => {
    const held = service();
    held.beforeBatchWrites = true;
    const enabled = ['factory'];
    const db = memoryPersistence();
    const left = computer(held, 'left', ['factory'], db);
    const right = computer(held, 'right', enabled);
    await right.sync.pass();
    await left.sync.pass();
    await left.store.putMany('factory', 'tickets', Array.from({ length: 12 }, (_, i) => ({ id: `A-${i}`, fields: { i } })), 'Left');
    let down = false;
    left.hooks.beforePut = async (n) => {
      if (n === 2) {
        // Another computer withdraws and restores the factory while the first group is under way.
        enabled.length = 0;
        right.sharing.set('factory', { at: 20, withdrawn: true, owner: 'right' });
        while (await right.sync.pass()) { /* The sweep. */ }
        enabled.push('factory');
        right.sharing.set('factory', { at: 30, withdrawn: false });
        while (await right.sync.pass()) { /* Restored. */ }
      }
      // The first group's writes all land; then the service cannot be reached to read the marker before the second.
      if (n === 8) down = true;
    };
    left.hooks.beforeRead = () => { if (down) throw new Error('connect ECONNREFUSED'); };
    await expect(left.sync.pass()).rejects.toThrow('ECONNREFUSED');
    expect(left.writes).toHaveLength(8);
    left.hooks.beforePut = left.hooks.beforeRead = undefined;
    expect([...held.records.values()].filter(isItem)).toHaveLength(1);
    // Kestrel restarts: a new uploader over the same database. It has not read the restore from its book yet, so it
    // uploads nothing; the stray write still goes.
    await left.sync.close();
    const restarted = computer(held, 'left', ['factory'], db);
    await restarted.sync.pass();
    expect([...held.records.values()].filter(isItem)).toEqual([]);
    expect(await restarted.store.unsettledWrites()).toEqual({});
    restarted.sharing.set('factory', { at: 30, withdrawn: false });
    while (await restarted.sync.pass()) { /* Upload under the new epoch. */ }
    expect([...held.records.values()].filter(isItem)).toHaveLength(12);
  });

  it('retains both writes when merging would exceed a record bound', async () => {
    const held = service();
    const left = computer(held, 'left');
    const right = computer(held, 'right');
    const fields = (prefix: string) => Object.fromEntries(Array.from({ length: 22 }, (_, i) => [prefix + i, i]));
    await left.store.put('factory', 'tickets', 'A', fields('left'), 'Left');
    await right.store.put('factory', 'tickets', 'A', fields('right'), 'Right');
    await left.sync.pass();
    await right.sync.pass();
    expect(right.writes).toEqual([]);
    expect(await right.store.get('factory', 'tickets', 'A')).toMatchObject({ fields: fields('right') });
    expect(await right.store.item(address)).toMatchObject({ pending: true, reason: expect.stringContaining('40 fields') });
    expect(await left.store.get('factory', 'tickets', 'A')).toMatchObject({ fields: fields('left') });
  });

  it('retains a refused record and retries when the account has space', async () => {
    const held = service();
    held.limit = 1;
    const { store, sync } = computer(held, 'left');
    await store.put('factory', 'tickets', 'A', { state: 'ready' }, 'Left');
    await sync.pass();
    expect(await store.get('factory', 'tickets', 'A')).toMatchObject({ fields: { state: 'ready' } });
    expect(await store.item(address)).toMatchObject({ pending: true, reason: expect.stringContaining('holds as much') });
    expect(await store.operate('factory', { op: 'get', collection: 'tickets', id: 'A' }, 'User', 'account'))
      .toMatchObject({ record: { sync: { state: 'not-synced', reason: expect.stringContaining('holds as much') } } });
    expect(held.records.size).toBe(0);
    held.limit = 10_000;
    await sync.pass();
    expect(await store.item(address)).toMatchObject({ pending: false, reason: null });
    expect(held.records.size).toBe(1);
  });

  it.each([
    { code: 'storage-full', status: 507, reason: 'The service’s held storage is full.' },
    { code: 'held-history-full', status: 429, reason: 'This account has reached its held history limit.' },
    { code: 'future-refusal', status: 422, reason: 'The service cannot keep this record right now.' },
  ])('keeps and retries a write after $code', async ({ code, status, reason }) => {
    const held = service();
    let refuse = true;
    const { store, sync } = computer(held, 'left', ['factory'], memoryPersistence(), undefined,
      () => refuse ? new ServiceRefusal(status, code, reason) : undefined);
    await store.put('factory', 'tickets', 'A', { seen: false }, 'User');
    await sync.pass();
    expect(await store.operate('factory', { op: 'get', collection: 'tickets', id: 'A' }, 'User', 'account'))
      .toMatchObject({ record: { sync: { state: 'not-synced', reason } } });
    expect(held.records.size).toBe(0);
    refuse = false;
    await sync.pass();
    expect(await store.item(address)).toMatchObject({ pending: false, reason: null });
    expect(held.records.size).toBe(1);
  });

  it.each([undefined, 'supported', 'rejected'] as const)('resumes a partial first read using %s paging', async (paged) => {
    const held = service();
    const left = computer(held, 'left');
    for (let i = 0; i < 101; i++) await left.store.put('factory', 'tickets', `A-${i}`, { i }, 'Left');
    while (await left.sync.pass()) { /* Run the bounded passes explicitly. */ }
    const db = memoryPersistence();
    const right = computer(held, 'right', ['factory'], db, paged);
    expect(await right.sync.ready('factory', key)).toBe(false);
    expect(await right.sync.pass()).toBe(true);
    expect(await right.sync.ready('factory', key)).toBe(false);
    const itemFeeds = right.feeds.filter((path) => !path.includes(`list=${encodeURIComponent(markersList)}`));
    expect(itemFeeds[0]!.includes('paged=1')).toBe(paged !== undefined);
    if (paged === 'rejected') expect(itemFeeds[1]!.includes('paged=1')).toBe(false);
    expect(await right.store.collections('factory')).toMatchObject([{ count: 100 }]);
    await right.sync.close();
    const resumed = computer(held, 'right', ['factory'], db, paged);
    held.calls.length = 0;
    await resumed.sync.pass();
    expect(await resumed.sync.ready('factory', key)).toBe(true);
    expect(await resumed.store.collections('factory')).toMatchObject([{ count: 101 }]);
    expect(held.calls.some((call) => call.includes('since=100'))).toBe(true);
  });

  it('reconciles a stale cursor after the service has purged delete markers', async () => {
    const held = service();
    const left = computer(held, 'left');
    const right = computer(held, 'right');
    await left.store.put('factory', 'tickets', 'A', { seen: false }, 'Left');
    await left.store.put('factory', 'tickets', 'B', { seen: false }, 'Left');
    await left.sync.pass();
    await right.sync.pass();
    const removed = [...held.records.values()].find((record) =>
      (openRecord(key.adk, record.body, 'record', record.id, 1) as { id: string }).id === 'A')!;
    await held.call('left', 'DELETE', `/held/records/${removed.id}`);
    held.tombstones.clear();
    right.time(30 * 86_400_000);
    await right.sync.pass();
    expect(right.feeds.at(-1)).toContain('since=0');
    expect(await right.store.get('factory', 'tickets', 'A')).toBeNull();
    expect(await right.store.get('factory', 'tickets', 'B')).not.toBeNull();
  });

  it.each(['kept off', 'deleted'])('withdraws live records and record tombstones when a factory is %s, while preserving local data', async (cause) => {
    const held = service();
    const enabled = ['factory'];
    const left = computer(held, 'left', enabled);
    const stale = computer(held, 'stale');
    await left.store.put('factory', 'tickets', 'A', { seen: false }, 'Left');
    await left.store.put('factory', 'tickets', 'B', { seen: true }, 'Left');
    await left.sync.pass();
    await stale.sync.pass();
    await left.store.delete('factory', 'tickets', 'B');
    await left.sync.pass();
    expect([...held.records.values()].filter(isItem)).toHaveLength(2);
    enabled.length = 0;
    left.sharing.set('factory', { at: 20, withdrawn: true, ...(cause === 'kept off' ? { owner: 'left' } : {}) });
    await left.sync.pass();
    expect([...held.records.values()].filter(isItem)).toEqual([]);
    expect(held.tombstones.size).toBe(2);
    expect(await left.store.get('factory', 'tickets', 'A')).toMatchObject({ fields: { seen: false } });

    // This computer has yet to read the factory book's withdrawal, and has an offline edit queued.
    await stale.store.put('factory', 'tickets', 'A', { seen: true }, 'Stale');
    stale.writes.length = 0;
    await stale.sync.pass();
    expect(stale.writes).toEqual([]);
    expect(await stale.store.get('factory', 'tickets', 'A')).toMatchObject({ fields: { seen: true } });
    expect([...held.records.values()].filter(isItem)).toEqual([]);

    if (cause === 'kept off') {
      enabled.push('factory');
      left.sharing.set('factory', { at: 30, withdrawn: false });
      while (await left.sync.pass()) { /* Finish publishing the restored store. */ }
      expect(await left.store.get('factory', 'tickets', 'A')).toMatchObject({ fields: { seen: false } });
      expect([...held.records.values()].filter(isItem)).toHaveLength(1);
    }
  });

  it('removes nothing while the withdrawal marker cannot be held, so a computer with the old policy keeps its copy', async () => {
    const held = service();
    const enabled = ['factory'];
    let full = false;
    const left = computer(held, 'left', enabled, memoryPersistence(), undefined, () => (full ? new ServiceRefusal(507, 'storage-full', 'The service’s held storage is full.') : undefined));
    const stale = computer(held, 'stale');
    await left.store.put('factory', 'tickets', 'A', { seen: false }, 'Left');
    await left.sync.pass();
    await stale.sync.pass();
    expect(await stale.store.get('factory', 'tickets', 'A')).toMatchObject({ fields: { seen: false } });

    // The account is full when the factory is withdrawn: the marker is refused.
    full = true;
    enabled.length = 0;
    left.sharing.set('factory', { at: 20, withdrawn: true, owner: 'left' });
    expect(await left.sync.pass()).toBe(false);
    expect([...held.records.values()].filter(isItem)).toHaveLength(1);
    expect(left.sync.waiting().get('factory')).toContain('full');
    // The other computer still has the old policy and reads the feed: nothing was removed, so it loses nothing.
    await stale.sync.pass();
    expect(await stale.store.get('factory', 'tickets', 'A')).toMatchObject({ fields: { seen: false } });

    // With room again the marker is held first, then the records go, and the stale computer's copy stays.
    full = false;
    while (await left.sync.pass()) { /* Finish the sweep. */ }
    expect(left.sync.waiting().size).toBe(0);
    expect([...held.records.values()].filter(isItem)).toEqual([]);
    await stale.sync.pass();
    expect(await stale.store.get('factory', 'tickets', 'A')).toMatchObject({ fields: { seen: false } });
  });

  it('leaves an ineligible factory on its own computer', async () => {
    const held = service();
    const { store, sync } = computer(held, 'left', []);
    await store.put('factory', 'tickets', 'A', { state: 'ready' }, 'Left');
    await sync.pass();
    expect(held.calls).toEqual([]);
    expect(await store.get('factory', 'tickets', 'A')).not.toBeNull();
  });
});

describe('the withdrawal markers, followed through their list', () => {
  const markerReads = (held: FakeHeldService, from: number) => held.calls.slice(from).filter((call) => call.includes('/held/records/read'));

  it('a pass with nothing changed reads no marker after the first of a connection, and a new connection reads them again', async () => {
    const held = service();
    const left = computer(held, 'left', ['factory', 'other']);
    await left.store.put('factory', 'tickets', 'A', { state: 'new' }, 'Left');
    while (await left.sync.pass()) { /* Settle. */ }
    // The next pass reads back this computer's own upload from the factory's list (a change, so its marker is read).
    await left.sync.pass();
    const mark = held.calls.length;
    for (let i = 0; i < 5; i++) await left.sync.pass();
    expect(markerReads(held, mark)).toEqual([]);
    left.sync.relinked();
    const again = held.calls.length;
    await left.sync.pass();
    expect(markerReads(held, again)).toHaveLength(2);
  });

  it('writes the marker in the markers list, and another computer reads it when the list says it changed', async () => {
    const held = service();
    const enabled = ['factory'];
    const left = computer(held, 'left', enabled);
    const right = computer(held, 'right');
    await left.store.put('factory', 'tickets', 'A', { state: 'new' }, 'Left');
    while (await left.sync.pass()) { /* Settle. */ }
    while (await right.sync.pass()) { /* Settle. */ }
    enabled.length = 0;
    left.sharing.set('factory', { at: 20, withdrawn: true, owner: 'left' });
    while (await left.sync.pass()) { /* Withdraw. */ }
    expect([...held.records.values()].filter((r) => r.list === markersList)).toHaveLength(1);
    const mark = held.calls.length;
    await right.sync.pass();
    // Read because the markers' list named it; then nothing more is taken in or sent under the withdrawn policy.
    expect(markerReads(held, mark).length).toBeGreaterThan(0);
    await right.store.put('factory', 'tickets', 'B', { state: 'late' }, 'Right');
    while (await right.sync.pass()) { /* Nothing goes up. */ }
    expect([...held.records.values()].filter(isItem)).toEqual([]);
  });

  it('a marker a computer from before the list writes outside it is read again when it leaves the list', async () => {
    const held = service();
    const enabled = ['factory'];
    const left = computer(held, 'left', enabled);
    const right = computer(held, 'right');
    await left.store.put('factory', 'tickets', 'A', { state: 'new' }, 'Left');
    while (await left.sync.pass()) { /* Settle. */ }
    // A restore by this computer writes a listed marker.
    left.sharing.set('factory', { at: 15, withdrawn: true, owner: 'left' });
    enabled.length = 0;
    while (await left.sync.pass()) { /* Withdraw. */ }
    while (await right.sync.pass()) { /* Settle. */ }
    const marker = [...held.records.values()].find((r) => r.list === markersList)!;
    // An older computer rewrites the marker without a list (withdrawn again, a later decision).
    const { sealRecord } = await import('../account-key.ts');
    held.addDevice('old', 'old', 'desktop');
    await held.call('old', 'PUT', `/held/records/${encodeURIComponent(marker.id)}`, { generation: 1, session: null, project: null, body: sealRecord(key.adk, 'record', marker.id, 1, { at: 40, withdrawn: true, owner: 'old' }) });
    const mark = held.calls.length;
    await right.sync.pass();
    expect(markerReads(held, mark).length).toBeGreaterThan(0);
  });

  it('arms no timer when a pass has nothing to do', async () => {
    vi.useFakeTimers();
    try {
      const held = service();
      const left = computer(held, 'left');
      await left.store.put('factory', 'tickets', 'A', { state: 'new' }, 'Left');
      left.sync.kick();
      await vi.advanceTimersByTimeAsync(1000);
      const mark = held.calls.length;
      expect(mark).toBeGreaterThan(0);
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(held.calls.slice(mark)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  /** An older computer's marker: written outside the markers' list, as computers from before it do. */
  async function oldMarker(held: FakeHeldService, value: { at: number; withdrawn: boolean; owner: string; epoch?: number }) {
    const { sealRecord } = await import('../account-key.ts');
    const id = tagOf(key.idKey, 'factory-store-withdrawal|factory');
    held.addDevice('old', 'old', 'desktop');
    await held.call('old', 'PUT', `/held/records/${encodeURIComponent(id)}`, { generation: 1, session: null, project: null, body: sealRecord(key.adk, 'record', id, 1, value) });
  }

  it('reads the marker before a whole scan with nothing in it ends, so an older computer\'s sweep never prunes the local copy', async () => {
    const held = service();
    const left = computer(held, 'left');
    const right = computer(held, 'right');
    await left.store.put('factory', 'tickets', 'A', { seen: false }, 'Left');
    await left.store.put('factory', 'tickets', 'B', { seen: false }, 'Left');
    while (await left.sync.pass()) { /* Settle. */ }
    while (await right.sync.pass()) { /* Settle, caching the marker (none). */ }
    // An older computer withdraws the factory: an unlisted marker, then every record swept, and their deletions purged.
    await oldMarker(held, { at: 50, withdrawn: true, owner: 'old' });
    for (const record of [...held.records.values()].filter(isItem)) await held.call('old', 'DELETE', `/held/records/${record.id}`);
    held.tombstones.clear();
    right.time(30 * 86_400_000);
    await right.sync.pass();
    expect(right.feeds.some((path) => path.includes('since=0'))).toBe(true);
    expect(await right.store.get('factory', 'tickets', 'A')).not.toBeNull();
    expect(await right.store.get('factory', 'tickets', 'B')).not.toBeNull();
  });

  it('keeps the marker an upload found changed, so the next passes do not read it all again', async () => {
    const held = service();
    const right = computer(held, 'right');
    while (await right.sync.pass()) { /* Settle. */ }
    await oldMarker(held, { at: 50, withdrawn: true, owner: 'old' });
    await right.store.put('factory', 'tickets', 'A', { state: 'late' }, 'Right');
    expect(await right.sync.pass()).toBe(true);
    const mark = held.calls.length;
    await right.sync.pass();
    await right.sync.pass();
    expect(markerReads(held, mark)).toEqual([]);
    expect([...held.records.values()].filter(isItem)).toEqual([]);
  });

  it('tries a whole refused batch again after a while, across the pass that continues it', async () => {
    vi.useFakeTimers();
    try {
      const held = service();
      let full = true;
      const left = computer(held, 'left', ['factory'], memoryPersistence(), undefined, () => (full ? new ServiceRefusal(507, 'storage-full', 'The service’s held storage is full.') : undefined));
      // Exactly one full batch: the pass that sends it continues from its last row, finds nothing after it, and stops.
      await left.store.putMany('factory', 'tickets', Array.from({ length: 100 }, (_, i) => ({ id: `A-${i}`, fields: { i } })), 'Left');
      left.sync.kick();
      await vi.advanceTimersByTimeAsync(5_000);
      expect([...held.records.values()].filter(isItem)).toEqual([]);
      full = false;
      await vi.advanceTimersByTimeAsync(30_000);
      expect([...held.records.values()].filter(isItem)).toHaveLength(100);
      expect((await left.store.pending('factory', 200)).length).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('tries a refused record again after a while, with no other change to wake it', async () => {
    vi.useFakeTimers();
    try {
      const held = service();
      let full = true;
      const left = computer(held, 'left', ['factory'], memoryPersistence(), undefined, () => (full ? new ServiceRefusal(507, 'storage-full', 'The service’s held storage is full.') : undefined));
      await left.store.put('factory', 'tickets', 'A', { state: 'new' }, 'Left');
      left.sync.kick();
      await vi.advanceTimersByTimeAsync(1_000);
      expect([...held.records.values()].filter(isItem)).toEqual([]);
      full = false;
      await vi.advanceTimersByTimeAsync(30_000);
      expect([...held.records.values()].filter(isItem)).toHaveLength(1);
      expect((await left.store.pending('factory', 10)).length).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('any JSON, removals and records from a newer Kestrel', () => {
  const settle = async (...computers: { sync: FactoryStoreSync }[]) => {
    for (let round = 0; round < 3; round++) for (const { sync } of computers) while (await sync.pass()) { /* Until there is nothing more. */ }
  };
  const fieldsOf = async ({ store }: { store: FactoryStore }, id = 'A') => (await store.get('factory', 'tickets', id))?.fields;

  it('carries nested values whole, the later write of a field winning, at the depth and size limits too', async () => {
    const held = service();
    const left = computer(held, 'left');
    const right = computer(held, 'right');
    const nested = (depth: number): StoreValue => depth === 0 ? null : [{ in: nested(depth - 2) }];
    const fields = { plan: { steps: [{ n: 1 }, null, 'x'], a: {} }, deep: nested(STORE_DEPTH_MAX), long: 'x'.repeat(50_000), many: Array.from({ length: 300 }, (_, i) => i), none: null };
    await left.store.put('factory', 'tickets', 'A', fields, 'Left');
    await settle(left, right);
    expect(await fieldsOf(right)).toEqual(fields);
    left.time(20);
    right.time(30);
    await left.store.put('factory', 'tickets', 'A', { plan: { left: true }, none: [1] }, 'Left');
    await right.store.put('factory', 'tickets', 'A', { plan: { right: true } }, 'Right');
    await settle(left, right);
    expect(await fieldsOf(left)).toEqual({ ...fields, plan: { right: true }, none: [1] });
    expect(await fieldsOf(right)).toEqual(await fieldsOf(left));
    expect((await left.store.pending('factory', 10)).length + (await right.store.pending('factory', 10)).length).toBe(0);
  });

  it('a removal beats older writes of its field wherever they arrive from, and a later write sets it again', async () => {
    const held = service();
    const left = computer(held, 'left');
    const right = computer(held, 'right');
    await left.store.put('factory', 'tickets', 'A', { title: 'a', state: 'new', none: 1 }, 'Left');
    await settle(left, right);
    // An older write of the removed field, made while apart and sent after the removal.
    right.time(20);
    await right.store.put('factory', 'tickets', 'A', { state: 'older', extra: true }, 'Right');
    left.time(30);
    await left.store.put('factory', 'tickets', 'A', { none: null }, 'Left', undefined, undefined, ['state']);
    await settle(left, right);
    for (const at of [left, right]) expect(await fieldsOf(at)).toEqual({ title: 'a', none: null, extra: true });
    right.time(40);
    await right.store.put('factory', 'tickets', 'A', { state: null }, 'Right');
    await settle(right, left);
    for (const at of [left, right]) expect(await fieldsOf(at)).toEqual({ title: 'a', none: null, extra: true, state: null });
    // Deleted and made again: a field from before stays gone.
    left.time(50);
    await left.store.delete('factory', 'tickets', 'A');
    left.time(60);
    await left.store.put('factory', 'tickets', 'A', { fresh: {} }, 'Left');
    await settle(left, right);
    for (const at of [left, right]) expect(await fieldsOf(at)).toEqual({ fresh: {} });
  });

  it('remembers a bounded number of removals and settles on the same ones everywhere', async () => {
    const held = service();
    const left = computer(held, 'left');
    const right = computer(held, 'right');
    for (const [who, from] of [[left, 0], [right, 5]] as const) {
      await who.store.put('factory', 'tickets', 'A', { title: 'a' }, 'User');
      for (let i = from; i < 10; i++) await who.store.put('factory', 'tickets', 'A', undefined, 'User', undefined, undefined, Array.from({ length: 40 }, (_, n) => `f-${i}-${n}`));
    }
    await settle(left, right);
    const [a, b] = [await left.store.item(address), await right.store.item(address)];
    expect(Object.keys(a!.fields).filter((name) => name.startsWith('removed:'))).toHaveLength(STORE_REMOVED_MAX);
    expect(a!.fields).toEqual(b!.fields);
    expect([a!.pending, b!.pending]).toEqual([false, false]);
  });

  it('sends large records in batches bounded by size, none left behind', async () => {
    const held = service();
    const left = computer(held, 'left');
    const right = computer(held, 'right');
    for (let i = 0; i < 100; i++) await left.store.put('factory', 'tickets', `A-${i}`, { body: { text: 'x'.repeat(60_000) } }, 'Left');
    await settle(left, right);
    expect(left.batches.length).toBeGreaterThan(1);
    expect(left.batches.reduce((sum, n) => sum + n, 0)).toBe(100);
    expect(await right.store.count('factory', 'tickets')).toBe(100);
  });

  it('skips a record a newer Kestrel wrote, says to update, never writes over it, and reads it once it can', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const held = service();
      const db = memoryPersistence();
      const left = computer(held, 'left');
      const right = computer(held, 'right', ['factory'], db);
      for (const id of ['A', 'B']) await left.store.put('factory', 'tickets', id, { title: id }, 'Left');
      await settle(left, right);
      const idOf = (id: string) => tagOf(key.idKey, `factory-store|factory|tickets|${id}`);
      const write = (id: string, fields: object) => held.call('left', 'PUT', `/held/records/${idOf(id)}`, { generation: 1, session: null, project: null,
        list: tagOf(key.idKey, 'factory-store|factory'), body: sealRecord(key.adk, 'record', idOf(id), 1, { factory: 'factory', collection: 'tickets', id, fields }) });
      const stamped = (title: string) => ({ write: [90, 'Left'], created: [90, 5], 'field:title': [90, title] });
      await write('A', { ...stamped('newer'), 'linked:title': [90, 'B'] });
      await write('C', { ...stamped('newer'), 'linked:title': [90, 'B'] });
      await left.store.put('factory', 'tickets', 'B', { title: 'second' }, 'Left');
      await left.store.put('factory', 'tickets', 'D', { title: 'D' }, 'Left');
      const sealed = held.records.get(idOf('A'))!.body;
      await settle(left, right);
      expect(await fieldsOf(right, 'B')).toEqual({ title: 'second' });
      expect(await fieldsOf(right, 'D')).toEqual({ title: 'D' });
      expect(await fieldsOf(right, 'A')).toEqual({ title: 'A' });
      const ask = (input: Parameters<FactoryStore['operate']>[1]) => right.store.operate('factory', input, 'User', 'account');
      expect(await ask({ op: 'get', collection: 'tickets', id: 'A' })).toMatchObject({ record: { sync: { state: 'not-synced', reason: expect.stringContaining('Update Kestrel on this computer') } } });
      const notice = expect.stringMatching(/2 records .*newer version of Kestrel.*Update Kestrel/);
      expect(await ask({ op: 'get', collection: 'tickets', id: 'C' })).toEqual({ location: 'account', record: null, notice });
      expect(await ask({ op: 'list', collection: 'tickets' })).toMatchObject({ notice, notSynced: [{ id: 'A' }] });
      expect(await ask({ op: 'list' })).toMatchObject({ notice });
      // Said once by each computer, however many passes follow.
      const lines = () => said.mock.calls.filter(([line]) => String(line).includes('could not sync the factory store: 2 records')).length;
      expect(lines()).toBe(2);

      // A person is told so instead, for one that never had a name here too (Data page).
      const make = (id: string) => right.store.edit('factory', 'tickets', { id, read: null, fields: {} }, 'User', true);
      await expect(make('C')).rejects.toThrow(STORE_UPDATE_NEEDED);
      expect((await make('E')).id).toBe('E');

      // Edits here stay owed; the record there is left as it is, through a whole scan too.
      right.time(100);
      await right.store.put('factory', 'tickets', 'A', { mine: 1 }, 'Right');
      await right.store.put('factory', 'tickets', 'C', { mine: 1 }, 'Right');
      right.time(30 * 86_400_000);
      await settle(right);
      expect(held.records.get(idOf('A'))!.body).toBe(sealed);
      expect(await fieldsOf(right, 'A')).toEqual({ title: 'A', mine: 1 });
      expect((await right.store.pending('factory', 10)).map(({ id, reason }) => [id, reason])).toEqual([['A', STORE_UPDATE_NEEDED], ['C', STORE_UPDATE_NEEDED]]);
      expect(lines()).toBe(2);

      // The update: the same records, held still, now of a kind this version reads. Nothing in the feed says so.
      await right.sync.close();
      for (const id of ['A', 'C']) {
        const record = held.records.get(idOf(id))!;
        record.body = sealRecord(key.adk, 'record', record.id, 1, { factory: 'factory', collection: 'tickets', id, fields: stamped('newer') });
      }
      const updated = computer(held, 'right', ['factory'], db);
      updated.time(30 * 86_400_000 + 1);
      await settle(updated);
      for (const id of ['A', 'C']) expect(await fieldsOf(updated, id)).toEqual({ title: 'newer', mine: 1 });
      expect(await updated.store.unreadable('factory')).toEqual([]);
      expect(await updated.store.pending('factory', 10)).toEqual([]);
    } finally {
      said.mockRestore();
    }
  });

  it('keeps an older local copy of an unreadable record through a whole scan, and forgets one the service dropped', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const held = service();
      const db = memoryPersistence();
      const left = computer(held, 'left', ['factory'], db);
      await left.store.put('factory', 'tickets', 'A', { title: 'A' }, 'Left');
      await settle(left);
      const id = tagOf(key.idKey, 'factory-store|factory|tickets|A');
      await held.call('left', 'PUT', `/held/records/${id}`, { generation: 1, session: null, project: null, list: tagOf(key.idKey, 'factory-store|factory'),
        body: sealRecord(key.adk, 'record', id, 1, { factory: 'factory', collection: 'tickets', id: 'A', fields: 'new shape' }) });
      left.time(30 * 86_400_000);
      await settle(left);
      expect(await fieldsOf(left)).toEqual({ title: 'A' });
      expect(await left.store.unreadable('factory')).toEqual([id]);
      held.records.delete(id);
      const restarted = computer(held, 'left', ['factory'], db);
      restarted.time(30 * 86_400_000);
      await settle(restarted);
      expect(await restarted.store.unreadable('factory')).toEqual([]);
    } finally {
      said.mockRestore();
    }
  });
});
