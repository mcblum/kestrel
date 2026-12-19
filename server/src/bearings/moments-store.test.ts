import { describe, expect, it } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import type { Session } from '@kestrel/agent-contract/model';
import type { SessionMoments } from '../shared/bearings.ts';
import { MomentsStore, readFurther } from './moments-store.ts';

const record = (through: number, at = through): SessionMoments => ({ mark: `m${through}`, through, moments: [{ id: `x:${at}`, session: 'x', project: null, kind: 'decision', text: 't', quote: 'q', at, ref: { from: 'q', at: 'k', place: 1 } }] });

async function setup() {
  const db = memoryPersistence();
  const local = { id: 'here', title: 'Here', agent: 'claude', state: 'done', note: '', startedIn: null, startedFolderId: null, landedIn: null, worktreePath: null, branch: null, worktreeDiscarded: false, groupId: null, createdAt: 1, updatedAt: 1, lastActivityAt: 1 } as unknown as Session;
  await db.insertSession(local);
  let remote = new Set(['there']);
  const store = new MomentsStore(db, async () => remote);
  return { db, store, local, setRemote: (ids: string[]) => void (remote = new Set(ids)) };
}

describe('every session’s moments in one store', () => {
  it('keeps this computer’s in its own row, another computer’s among the replica’s records, and none of a session that is nowhere', async () => {
    const { db, store, local } = await setup();
    expect(await store.putMoments(local.id, record(1))).toBe(true);
    expect(await store.putMoments('there', record(2))).toBe(true);
    expect(await store.putMoments('nowhere', record(3))).toBe(false);
    expect(await db.getMoments(local.id)).toEqual(record(1));
    expect(await db.getMoments('there')).toBeNull();
    expect((await store.listMoments(10)).map((r) => r.sessionId)).toEqual(['there', local.id]);
    expect((await store.listMomentMarks()).map((m) => m.sessionId).sort()).toEqual(['there', local.id].sort());
    // Read again from the records by a new store.
    expect(await new MomentsStore(db, async () => new Set(['there'])).getMoments('there')).toEqual(record(2));
  });

  it('takes in another computer’s record only when it has read further, and says where a change came from', async () => {
    const { store } = await setup();
    const seen: string[] = [];
    store.onChange((id, _r, from) => seen.push(`${id}:${from}`));
    await store.putMoments('there', record(5));
    expect(await store.takeIn('there', record(4))).toBe(false);
    expect(await store.takeIn('there', record(5, 9))).toBe(true);
    expect((await store.getMoments('there'))?.moments[0]!.at).toBe(9);
    expect(seen).toEqual(['there:here', 'there:account']);
  });

  it('writes inside a transaction as outside it, and drops a session that left the account', async () => {
    const { store, setRemote } = await setup();
    await store.transaction(async (tx) => {
      expect(await tx.putMoments('there', record(1))).toBe(true);
      expect(await tx.getMoments('there')).toEqual(record(1));
    });
    setRemote([]);
    await store.keepOnly(new Set());
    expect(await store.getMoments('there')).toBeNull();
  });

  it('orders by how far each was read', () => {
    expect(readFurther(record(2), null)).toBe(true);
    expect(readFurther(record(2), record(3))).toBe(false);
    expect(readFurther(record(3, 9), record(3, 4))).toBe(true);
  });
});
