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
