import { ServiceRefusal } from './service.ts';
import { afterEach, describe, expect, it } from 'vitest';
import { FactoryStore } from '../../factories/store.ts';
import { memoryPersistence } from '../../persistence/memory.ts';
import { openRecord } from '../account-key.ts';
import { FakeHeldService } from './connect-fakes.ts';
import { FactoryStoreSync } from './factory-store-sync.ts';
import { HeldApi } from './held-api.ts';

const key = { generation: 1, adk: Buffer.alloc(32, 1), idKey: Buffer.alloc(32, 2) };
const address = { factory: 'factory', collection: 'tickets', id: 'A' };
const runners: FactoryStoreSync[] = [];

function computer(service: FakeHeldService, device: string, factoryIds = ['factory'], db = memoryPersistence(), paged?: 'supported' | 'rejected', uploadRefusal?: () => ServiceRefusal | undefined) {
  let clock = 10;
  const sharing = new Map<string, { at: number; withdrawn: boolean; owner?: string }>();
  service.addDevice(device, device, 'desktop');
  const writes: string[] = [];
  const feeds: string[] = [];
  const store = new FactoryStore(db, () => clock);
  const api = new HeldApi((method, path, body) => {
    if (method === 'PUT') {
      writes.push(path);
      const refusal = uploadRefusal?.();
      if (refusal) throw refusal;
    }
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
  });
  const sync = new FactoryStoreSync({ store, registry: null, link: () => ({ api, key }), keyFor: () => key.adk, factories: async () => factoryIds, sharing: async () => sharing, device: () => device, pagedChanges: async () => paged !== undefined, now: () => clock });
  runners.push(sync);
  return { store, sync, writes, feeds, sharing, time: (at: number) => { clock = at; } };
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
    expect(right.feeds[0]!.includes('paged=1')).toBe(paged !== undefined);
    if (paged === 'rejected') expect(right.feeds[1]!.includes('paged=1')).toBe(false);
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
    expect([...held.records.values()].filter((item) => item.list)).toHaveLength(2);
    enabled.length = 0;
    left.sharing.set('factory', { at: 20, withdrawn: true, ...(cause === 'kept off' ? { owner: 'left' } : {}) });
    await left.sync.pass();
    expect([...held.records.values()].filter((item) => item.list)).toEqual([]);
    expect(held.tombstones.size).toBe(2);
    expect(await left.store.get('factory', 'tickets', 'A')).toMatchObject({ fields: { seen: false } });

    // This computer has yet to read the factory book's withdrawal, and has an offline edit queued.
    await stale.store.put('factory', 'tickets', 'A', { seen: true }, 'Stale');
    stale.writes.length = 0;
    await stale.sync.pass();
    expect(stale.writes).toEqual([]);
    expect(await stale.store.get('factory', 'tickets', 'A')).toMatchObject({ fields: { seen: true } });
    expect([...held.records.values()].filter((item) => item.list)).toEqual([]);

    if (cause === 'kept off') {
      enabled.push('factory');
      left.sharing.set('factory', { at: 30, withdrawn: false });
      while (await left.sync.pass()) { /* Finish publishing the restored store. */ }
      expect(await left.store.get('factory', 'tickets', 'A')).toMatchObject({ fields: { seen: false } });
      expect([...held.records.values()].filter((item) => item.list)).toHaveLength(1);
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
    expect([...held.records.values()].filter((item) => item.list)).toHaveLength(1);
    expect(left.sync.waiting().get('factory')).toContain('full');
    // The other computer still has the old policy and reads the feed: nothing was removed, so it loses nothing.
    await stale.sync.pass();
    expect(await stale.store.get('factory', 'tickets', 'A')).toMatchObject({ fields: { seen: false } });

    // With room again the marker is held first, then the records go, and the stale computer's copy stays.
    full = false;
    while (await left.sync.pass()) { /* Finish the sweep. */ }
    expect(left.sync.waiting().size).toBe(0);
    expect([...held.records.values()].filter((item) => item.list)).toEqual([]);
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
