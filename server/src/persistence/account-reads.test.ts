// The replica's reads: one row or one prefix at a time, and heads that are kept parsed yet never behind a write.
import { describe, expect, it } from 'vitest';
import type { AccountHead } from '@kestrel/agent-contract/computers';
import { memoryPersistence } from './memory.ts';
import { sqlitePersistence } from './sqlite.ts';

const head = (id: string, createdAt: number, title = id): AccountHead => ({ id, runsOn: 'mini', title, agent: 'claude', state: 'done', note: '', project: null, repos: [], filing: 'unscoped', branch: null, request: null, createdAt, updatedAt: 1, lastActivityAt: 1, messages: 0, chunks: 0 });

describe.each([
  ['sqlite', () => sqlitePersistence(':memory:')],
  ['memory', () => memoryPersistence()],
])('the account replica’s reads on %s', (_name, makeDb) => {
  it('lists the records under a prefix, and gets one by its key', async () => {
    const db = makeDb();
    for (const key of ['machine|a', 'machine|é', 'machines', 'detail|a', 'feed|heads']) await db.putAccountRecord(key, `v:${key}`);
    expect((await db.listAccountRecords('machine|')).map((r) => r.key).sort()).toEqual(['machine|a', 'machine|é']);
    expect(await db.listAccountRecords()).toHaveLength(5);
    expect(await db.getAccountRecord('feed|heads')).toBe('v:feed|heads');
    expect(await db.getAccountRecord('feed|none')).toBeNull();
  });

  it('answers every write to the heads at once, oldest first', async () => {
    const db = makeDb();
    const titles = async () => (await db.listAccountSessions()).map((h) => h.title);
    await db.putAccountSessions([head('b', 2), head('c', 3)]);
    expect(await titles()).toEqual(['b', 'c']);
    await db.putAccountSessions([head('b', 2, 'b again'), head('a', 1)]);
    expect(await titles()).toEqual(['a', 'b again', 'c']);
    expect((await db.getAccountSession('b'))?.title).toBe('b again');
    await db.putAccountSessions([head('a', 9)]);
    expect(await titles()).toEqual(['b again', 'c', 'a']);
    await db.deleteAccountSessions(['c']);
    expect(await titles()).toEqual(['b again', 'a']);
    expect(await db.getAccountSession('c')).toBeNull();
  });

  it('forgets what a transaction that failed wrote', async () => {
    const db = makeDb();
    await db.putAccountSessions([head('a', 1), head('b', 2)]);
    await db.listAccountSessions();
    await expect(
      db.transaction(async (tx) => {
        await tx.putAccountSessions([head('a', 1, 'changed')]);
        await tx.deleteAccountSessions(['b']);
        expect((await tx.listAccountSessions()).map((h) => h.title)).toEqual(['changed']);
        throw new Error('no');
      }),
    ).rejects.toThrow('no');
    expect((await db.listAccountSessions()).map((h) => h.title)).toEqual(['a', 'b']);
  });

  it('hands out a list of its own each time', async () => {
    const db = makeDb();
    await db.putAccountSessions([head('a', 1)]);
    (await db.listAccountSessions()).pop();
    expect(await db.listAccountSessions()).toHaveLength(1);
  });
});
