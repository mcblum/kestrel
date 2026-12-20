// The head this computer makes for a session it starts on another computer (AccountReplica.started; Matt, 2026-11-28,
// Option A): listed from Enter until that computer's own head arrives, kept across a whole reading of the feed while
// the start is not answered, and taken back after a start that failed, never over a head that computer uploaded.
import { describe, expect, test } from 'vitest';
import { memoryPersistence } from './persistence/memory.ts';
import { sqlitePersistence } from './persistence/sqlite.ts';
import type { AccountHead } from '@kestrel/agent-contract/shared/machines';
import { AccountReplica } from './account-replica.ts';

const MINI = { id: 'mini-1', name: 'Mac mini' };
const head = (id: string, over: Partial<AccountHead> = {}): AccountHead => ({ id, runsOn: MINI.id, title: 'Fix the build', agent: 'claude', state: 'running', note: '', project: null, repos: [], filing: 'unscoped', branch: null, request: null, createdAt: 1, updatedAt: 1, lastActivityAt: 1, messages: 0, chunks: 0, ...over });

describe.each([
  ['sqlite', () => sqlitePersistence(':memory:')],
  ['memory', () => memoryPersistence()],
])('a head made here for a start on another computer, on %s', (_name, makeDb) => {
  function replica() {
    let changes = 0;
    const r = new AccountReplica(makeDb(), () => changes++);
    const read = (heads: AccountHead[]) => r.apply({ heads: heads.map((h) => ({ machine: MINI, head: h })), gone: [], members: [MINI.id], whole: true, mark: null });
    return { r, read, changes: () => changes };
  }
  const ids = async (r: AccountReplica) => (await r.heads()).map((h) => h.id);

  test('outlasts a whole reading of the feed that does not have it yet, and is taken back when the start fails', async () => {
    const { r, read } = replica();
    await r.started(MINI, head('s1'));
    await read([]);
    expect(await ids(r)).toEqual(['s1']);
    expect(r.isProvisional('s1')).toBe(true);

    await r.withdraw('s1');
    expect(await ids(r)).toEqual([]);
  });

  test('is changed by the answer, and replaced by that computer’s own head, which a withdraw then leaves alone', async () => {
    const { r, read } = replica();
    await r.started(MINI, head('s1'));
    await r.started(MINI, head('s1', { title: 'Fix the build and the tests', note: 'Cloning acme/shop…' }));
    expect((await r.head('s1'))?.note).toBe('Cloning acme/shop…');

    await read([head('s1', { title: 'Their title', messages: 1, chunks: 1 })]);
    expect(r.isProvisional('s1')).toBe(false);
    await r.started(MINI, head('s1', { title: 'Made here' }));
    await r.withdraw('s1');
    expect((await r.head('s1'))?.title).toBe('Their title');
  });

  test('a withdraw that waits behind the feed writing that computer’s own head leaves that head', async () => {
    const { r, read } = replica();
    await r.started(MINI, head('s1'));
    // The start timed out here just as the feed delivers the session it did make: the two writes are under way together.
    const reading = read([head('s1', { title: 'Their title', messages: 1, chunks: 1 })]);
    const withdrawing = r.withdraw('s1');
    await Promise.all([reading, withdrawing]);
    expect((await r.head('s1'))?.title).toBe('Their title');
  });

  test('a start answered after its head was replaced, or after the feed said it is gone, is not listed again', async () => {
    const { r } = replica();
    await r.started(MINI, head('old'));
    // A newer sidebar replaced it there; the old open's answer comes in late.
    await r.replaced(MINI.id, ['old']);
    await r.started(MINI, head('old'));
    expect(await ids(r)).toEqual([]);

    await r.apply({ heads: [], gone: ['dropped'], members: [MINI.id], whole: false, mark: null });
    await r.started(MINI, head('dropped'));
    expect(await ids(r)).toEqual([]);
  });

  test('of two sidebars of one parent and key, only the newer is listed, whichever arrives first and however', async () => {
    // Newer by the order that computer gave them, never by its clock: here the newer one's clock reads earlier.
    const aside = (id: string, order: number, createdAt = 10 - order): AccountHead => head(id, { hostId: 'p', filing: 'hidden', createdAt, aside: { sessionId: 'p', at: 'm1', key: 'point:m1', summary: 'a point', order } });
    // The feed has the newer one; the older one's open is answered late.
    const one = replica();
    await one.read([aside('B', 2)]);
    await one.r.started(MINI, aside('A', 1));
    expect(await ids(one.r)).toEqual(['B']);

    // The late answer came first; the feed brings the newer one after, without ever having had the older one.
    const two = replica();
    await two.r.started(MINI, aside('A', 1));
    two.r.answered('A');
    await two.r.apply({ heads: [{ machine: MINI, head: aside('B', 2) }], gone: [], members: [MINI.id], whole: false, mark: null });
    expect(await ids(two.r)).toEqual(['B']);
    // Nor does a repeated late answer bring it back.
    await two.r.started(MINI, aside('A', 1));
    expect(await ids(two.r)).toEqual(['B']);

    // Another key of the same parent, or the same key of another parent, is another sidebar.
    const three = replica();
    await three.read([aside('B', 2), head('C', { hostId: 'p', filing: 'hidden', createdAt: 1, aside: { sessionId: 'p', at: 'm2', key: 'point:m2', summary: 'another', order: 1 } })]);
    expect((await ids(three.r)).sort()).toEqual(['B', 'C']);

    // Made in the same millisecond: still told apart by their order, both ways round.
    const four = replica();
    await four.read([aside('B', 2, 5)]);
    await four.r.started(MINI, aside('A', 1, 5));
    expect(await ids(four.r)).toEqual(['B']);
    await four.read([aside('A', 1, 5), aside('B', 2, 5)]);
    expect(await ids(four.r)).toEqual(['B']);

    // One made before sidebars carried an order is older than one with; two without are both kept.
    const five = replica();
    const unordered = (id: string): AccountHead => head(id, { hostId: 'p', filing: 'hidden', aside: { sessionId: 'p', at: 'm1', key: 'point:m1', summary: 'a point' } });
    await five.read([unordered('old'), aside('B', 1)]);
    expect(await ids(five.r)).toEqual(['B']);
    await five.read([unordered('x'), unordered('y')]);
    expect((await ids(five.r)).sort()).toEqual(['x', 'y']);
  });

  test('a feed write that fails leaves the head made here its own, so a withdraw still takes it back', async () => {
    const db = makeDb();
    const r = new AccountReplica(db, () => undefined);
    await r.started(MINI, head('s1'));
    // The feed's write of that computer's head does not commit.
    const failing = new Proxy(db, {
      get: (target, name, receiver) =>
        name === 'transaction'
          ? (work: (tx: unknown) => Promise<unknown>) =>
              target.transaction((tx) =>
                work(
                  new Proxy(tx, {
                    get: (t, n, rcv) =>
                      n === 'putAccountSessions'
                        ? async () => {
                            throw new Error('boom');
                          }
                        : Reflect.get(t, n, rcv),
                  }),
                ),
              )
          : Reflect.get(target, name, receiver),
    });
    // Same replica, one failing write: swap the database under it for that write only.
    const real = (r as unknown as { db: typeof db }).db;
    (r as unknown as { db: typeof db }).db = failing;
    await expect(r.apply({ heads: [{ machine: MINI, head: head('s1', { title: 'Their title', messages: 1, chunks: 1 }) }], gone: [], members: [MINI.id], whole: true, mark: null })).rejects.toThrow('boom');
    (r as unknown as { db: typeof db }).db = real;
    expect(r.isProvisional('s1')).toBe(true);
    await r.withdraw('s1');
    expect(await ids(r)).toEqual([]);
  });

  test('once its start is answered it is an ordinary head: a whole reading without it drops it, and a withdraw does nothing', async () => {
    const { r, read } = replica();
    await r.started(MINI, head('s3'));
    r.answered('s3');
    expect(r.isProvisional('s3')).toBe(false);
    await r.withdraw('s3');
    expect(await ids(r)).toEqual(['s3']);
    await read([]);
    expect(await ids(r)).toEqual([]);
  });

  test('a withdraw of a head this computer did not make does nothing', async () => {
    const { r, read, changes } = replica();
    await read([head('s2')]);
    const before = changes();
    await r.withdraw('s2');
    expect(await ids(r)).toEqual(['s2']);
    expect(changes()).toBe(before);
  });
});
