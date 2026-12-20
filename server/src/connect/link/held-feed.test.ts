// The `changed` notice's entries served in place of feed reads (held-feed.ts), through the held API as the readers
// call it: which notices are applied, which read every feed, and that nothing a notice carried is lost or applied
// over a read under way.
import { describe, expect, it } from 'vitest';
import { HeldApi, type ServiceCall } from './held-api.ts';
import { changedNoticeOf, HeldFeed, WRITES_KEPT_MAX } from './held-feed.ts';

/** A service whose feed answers come from `feeds` (list → answer), counting every request. */
function service(feeds: Record<string, { changes: { id: string; seq: number; writer: string | null; deleted: boolean }[]; next: number; more?: boolean }>) {
  const requests: string[] = [];
  let hold: Promise<void> | null = null;
  let fail = false;
  /** The number the service answers the next `PUT` with. */
  const put: { seq: number; deleteGate?: Promise<void> } = { seq: 0 };
  const call: ServiceCall = async (method, path) => {
    requests.push(`${method} ${path}`);
    if (method === 'PUT') return { record: { seq: put.seq }, usage: { bytes: 0, limit: 1 } };
    if (method === 'DELETE') {
      if (put.deleteGate) await put.deleteGate;
      return null;
    }
    // The answer is made when the request reaches the service; a held request is answered with it later.
    const list = new URL(path, 'https://x.test').searchParams.get('list') ?? '';
    const answer = feeds[list] ?? { changes: [], next: 0 };
    if (hold) await hold;
    if (fail) throw new Error('the service could not be reached');
    return { ...answer, more: answer.more ?? false };
  };
  return {
    requests,
    feeds,
    call,
    put,
    holdNext(): () => void {
      let release!: () => void;
      hold = new Promise((resolve) => (release = resolve));
      return () => { hold = null; release(); };
    },
    failing(on: boolean) { fail = on; },
  };
}

const entry = (list: string, id: string, seq: number, deleted = false) => ({ list, id, seq, version: deleted ? null : 1, writer: deleted ? null : 'device-2', deleted });
const notice = (seq: number, after: number | null, held: ReturnType<typeof entry>[] = [], read: string[] = []) => ({ service: 'changed', seq, after, held, read });

describe('the changed notice', () => {
  it('reads as from an older service when `after` is absent or out of shape', () => {
    expect(changedNoticeOf({ service: 'changed', seq: 4 }).after).toBeUndefined();
    expect(changedNoticeOf({ service: 'changed', seq: 4, after: 'x', held: [], read: [] }).after).toBeUndefined();
    expect(changedNoticeOf({ service: 'changed', seq: 4, after: 2, read: [] }).after).toBeUndefined();
    const n = changedNoticeOf(notice(5, null, [entry('L', 'r', 5)], ['expectations', 'nonsense']));
    expect(n.after).toBeNull();
    expect(n.held).toEqual([{ list: 'L', id: 'r', seq: 5, writer: 'device-2', deleted: false, version: 1 }]);
    expect([...n.read]).toEqual(['expectations']);
  });

  it('entries for one list are applied by its reader with no request, and a reader of another list is not run', async () => {
    const s = service({ A: { changes: [{ id: 'a1', seq: 3, writer: 'device-2', deleted: false }], next: 3 }, B: { changes: [], next: 3 } });
    const feed = new HeldFeed();
    const a = new HeldApi(s.call, feed.reader('a'));
    const b = new HeldApi(s.call, feed.reader('b'));
    // The catch-up reads on connect.
    expect((await a.changes('A', 0)).next).toBe(3);
    expect((await b.changes('B', 0)).next).toBe(3);
    s.requests.length = 0;

    const plan = feed.noticed(notice(5, null, [entry('A', 'a2', 4), entry('A', 'a1', 5, true)]));
    expect(plan.feeds.size).toBe(0);
    if (plan.held === 'all') throw new Error('expected only some readers');
    expect(plan.held('a')).toBe(true);
    expect(plan.held('b')).toBe(false);
    expect(await a.changes('A', 3)).toEqual({ changes: [{ id: 'a2', seq: 4, writer: 'device-2', deleted: false, version: 1 }, { id: 'a1', seq: 5, writer: null, deleted: true }], next: 5 });
    expect(s.requests).toEqual([]);

    // The next notice in the chain, nothing for A: A's reader, asked again, is answered with nothing and no request.
    const next = feed.noticed(notice(7, 5, [entry('B', 'b1', 7)]));
    if (next.held === 'all') throw new Error('expected only some readers');
    expect(next.held('a')).toBe(false);
    expect(await a.changes('A', 5)).toEqual({ changes: [], next: 5 });
    expect(await b.changes('B', 3)).toEqual({ changes: [{ id: 'b1', seq: 7, writer: 'device-2', deleted: false, version: 1 }], next: 7 });
    expect(s.requests).toEqual([]);
  });

  it('a notice without `after` reads every feed', async () => {
    const s = service({ A: { changes: [], next: 3 } });
    const feed = new HeldFeed();
    const a = new HeldApi(s.call, feed.reader('a'));
    await a.changes('A', 0);
    const plan = feed.noticed({ service: 'changed', seq: 4 });
    expect(plan.held).toBe('all');
    expect([...plan.feeds].sort()).toEqual(['expectations', 'hooks']);
    s.requests.length = 0;
    s.feeds.A = { changes: [{ id: 'a1', seq: 4, writer: 'device-2', deleted: false }], next: 4 };
    expect((await a.changes('A', 3)).changes).toHaveLength(1);
    expect(s.requests).toHaveLength(1);
  });

  it('a broken chain reads every feed, and the notice after it, chained to it, is applied again', async () => {
    const s = service({ A: { changes: [], next: 3 } });
    const feed = new HeldFeed();
    const a = new HeldApi(s.call, feed.reader('a'));
    await a.changes('A', 0);
    feed.noticed(notice(4, null));
    // The service sent one this computer never got: `after` is 6, not 4.
    expect(feed.noticed(notice(8, 6, [entry('A', 'a1', 8)])).held).toBe('all');
    s.requests.length = 0;
    s.feeds.A = { changes: [{ id: 'a0', seq: 5, writer: 'device-2', deleted: false }, { id: 'a1', seq: 8, writer: 'device-2', deleted: false }], next: 8 };
    expect((await a.changes('A', 3)).changes.map((c) => c.id)).toEqual(['a0', 'a1']);
    expect(s.requests).toHaveLength(1);
    s.requests.length = 0;
    const plan = feed.noticed(notice(9, 8, [entry('A', 'a2', 9)]));
    expect(plan.held).not.toBe('all');
    expect((await a.changes('A', 8)).changes.map((c) => c.id)).toEqual(['a2']);
    expect(s.requests).toEqual([]);
  });

  it("`read: ['held']` reads every list; `read: ['expectations']` reads only that", async () => {
    const s = service({ A: { changes: [], next: 3 } });
    const feed = new HeldFeed();
    const a = new HeldApi(s.call, feed.reader('a'));
    await a.changes('A', 0);
    const held = feed.noticed(notice(4, null, [], ['held']));
    expect(held.held).toBe('all');
    expect(held.feeds.size).toBe(0);
    s.requests.length = 0;
    await a.changes('A', 3);
    expect(s.requests).toHaveLength(1);
    s.requests.length = 0;

    const expectations = feed.noticed(notice(5, 4, [], ['expectations']));
    expect([...expectations.feeds]).toEqual(['expectations']);
    if (expectations.held === 'all') throw new Error('expected no held reader');
    expect(expectations.held('a')).toBe(false);
    expect(await a.changes('A', 3)).toEqual({ changes: [], next: 3 });
    expect(s.requests).toEqual([]);
  });

  it('entries that arrive while a read of their list is under way are not lost, and are applied after it', async () => {
    const s = service({ A: { changes: [], next: 3 } });
    const feed = new HeldFeed();
    const a = new HeldApi(s.call, feed.reader('a'));
    feed.noticed(notice(2, null));
    const release = s.holdNext();
    const reading = a.changes('A', 0);
    // The read was answered on the service before the write of seq 4, whose entry arrives while it is on its way.
    const plan = feed.noticed(notice(4, 2, [entry('A', 'a1', 4)]));
    if (plan.held === 'all') throw new Error('expected only some readers');
    expect(plan.held('a')).toBe(true);
    release();
    expect(await reading).toEqual({ changes: [], next: 3 });
    s.requests.length = 0;
    expect(await a.changes('A', 3)).toEqual({ changes: [{ id: 'a1', seq: 4, writer: 'device-2', deleted: false, version: 1 }], next: 4 });
    expect(s.requests).toEqual([]);
  });

  it('an entry a read already returned is dropped; one repeated by two notices is given once', async () => {
    const s = service({ A: { changes: [{ id: 'a1', seq: 4, writer: 'device-2', deleted: false }], next: 4 } });
    const feed = new HeldFeed();
    const a = new HeldApi(s.call, feed.reader('a'));
    feed.noticed(notice(2, null));
    await a.changes('A', 0);
    feed.noticed(notice(5, 2, [entry('A', 'a1', 4), entry('A', 'a2', 5)]));
    feed.noticed(notice(6, 5, [entry('A', 'a2', 5)]));
    expect((await a.changes('A', 4)).changes.map((c) => c.id)).toEqual(['a2']);
  });

  it('a reader whose read failed, or that asks from another number, or from 0, goes to the service', async () => {
    const s = service({ A: { changes: [], next: 3 } });
    const feed = new HeldFeed();
    const a = new HeldApi(s.call, feed.reader('a'));
    await a.changes('A', 0);
    feed.noticed(notice(4, null));
    s.requests.length = 0;
    await a.changes('A', 0);
    await a.changes('A', 1);
    expect(s.requests).toHaveLength(2);
    s.failing(true);
    await expect(a.changes('A', 0)).rejects.toThrow('could not be reached');
    s.failing(false);
    const plan = feed.noticed(notice(5, 4));
    if (plan.held === 'all') throw new Error('expected only some readers');
    // Its list is not current: its reader is run, and reads.
    expect(plan.held('a')).toBe(true);
    s.requests.length = 0;
    await a.changes('A', 3);
    expect(s.requests).toHaveLength(1);
  });

  it('a page with more after it leaves the list to the service; a limited page from the notices says more', async () => {
    const s = service({ A: { changes: [{ id: 'a1', seq: 3, writer: 'device-2', deleted: false }], next: 3, more: true } });
    const feed = new HeldFeed();
    const a = new HeldApi(s.call, feed.reader('a'));
    expect((await a.changePage('A', 1, 1)).more).toBe(true);
    s.requests.length = 0;
    s.feeds.A = { changes: [], next: 3 };
    await a.changePage('A', 3, 1);
    expect(s.requests).toHaveLength(1);
    feed.noticed(notice(5, null, [entry('A', 'a2', 4), entry('A', 'a3', 5)]));
    s.requests.length = 0;
    expect(await a.changePage('A', 3, 1)).toEqual({ changes: [{ id: 'a2', seq: 4, writer: 'device-2', deleted: false, version: 1 }], next: 4, more: true });
    expect(await a.changePage('A', 4, 1)).toEqual({ changes: [{ id: 'a3', seq: 5, writer: 'device-2', deleted: false, version: 1 }], next: 5, more: false });
    expect(s.requests).toEqual([]);
  });

  it('a dropped link forgets the chain and every list: the first notice after is read in full unless it opens a fresh chain', async () => {
    const s = service({ A: { changes: [], next: 3 } });
    const feed = new HeldFeed();
    const a = new HeldApi(s.call, feed.reader('a'));
    await a.changes('A', 0);
    feed.noticed(notice(4, null));
    feed.reset();
    // A fresh chain on the new connection; A has not been read on it, so its reader runs and reads.
    const plan = feed.noticed(notice(6, null, [entry('A', 'a1', 6)]));
    if (plan.held === 'all') throw new Error('expected only some readers');
    expect(plan.held('a')).toBe(true);
    s.requests.length = 0;
    await a.changes('A', 3);
    expect(s.requests).toHaveLength(1);
  });

  it('an api with no reader name always asks the service', async () => {
    const s = service({ A: { changes: [], next: 3 } });
    const api = new HeldApi(s.call);
    await api.changes('A', 3);
    await api.changes('A', 3);
    expect(s.requests).toHaveLength(2);
  });

  it('a held entry it cannot read, or a notice with no number, has every list read before anything pushed is served', async () => {
    const s = service({ A: { changes: [], next: 3 } });
    const feed = new HeldFeed();
    const a = new HeldApi(s.call, feed.reader('a'));
    feed.noticed(notice(2, null));
    await a.changes('A', 0);
    const damaged = feed.noticed({ ...notice(4, 2), held: [{ list: 'A', id: 'a1' }, entry('A', 'a2', 4)] });
    expect(damaged.held).toBe('all');
    s.feeds.A = { changes: [{ id: 'a1', seq: 3, writer: 'device-2', deleted: false }, { id: 'a2', seq: 4, writer: 'device-2', deleted: false }], next: 4 };
    // The next notice, chained, is not served over the gap: the list is read from the service first.
    feed.noticed(notice(5, 4, [entry('A', 'a3', 5)]));
    s.requests.length = 0;
    expect((await a.changes('A', 3)).changes.map((c) => c.id)).toEqual(['a1', 'a2']);
    expect(s.requests).toHaveLength(1);
    // A notice without a number of its own breaks the chain too.
    expect(feed.noticed({ service: 'changed', after: 5, held: [], read: [] }).held).toBe('all');
  });

  it.each([
    ['a deletion flag that is not a boolean', { list: 'A', id: 'a1', seq: 6, version: null, writer: null, deleted: 'true' }],
    ['no deletion flag', { list: 'A', id: 'a1', seq: 6, version: 1, writer: 'device-2' }],
    ['a live entry with no writer', { list: 'A', id: 'a1', seq: 6, version: 1, writer: null, deleted: false }],
    ['a deletion that names a writer', { list: 'A', id: 'a1', seq: 6, version: null, writer: 'device-2', deleted: true }],
    ['a version that is not a number', { list: 'A', id: 'a1', seq: 6, version: '1', writer: 'device-2', deleted: false }],
  ])('a held entry with %s is not read as live: every list is read from the service', async (_what, row) => {
    const s = service({ A: { changes: [], next: 1 } });
    const feed = new HeldFeed();
    const a = new HeldApi(s.call, feed.reader('a'));
    feed.noticed(notice(1, null));
    await a.changes('A', 0);
    expect(feed.noticed({ ...notice(6, 1), held: [row] }).held).toBe('all');
    s.feeds.A = { changes: [{ id: 'a1', seq: 6, writer: null, deleted: true }], next: 6 };
    s.requests.length = 0;
    expect((await a.changes('A', 1)).changes).toEqual([{ id: 'a1', seq: 6, writer: null, deleted: true }]);
    expect(s.requests).toHaveLength(1);
  });

  describe('an entry older than this computer’s own write of the record', () => {
    const write = (api: HeldApi, list: string, id: string) => api.putRecord(id, { generation: 1, session: null, project: null, list, body: 'sealed' });

    it('a deletion sent before this computer’s write was answered arrives after it: the record is kept and the reader is not told', async () => {
      const s = service({ L: { changes: [{ id: 'R', seq: 1, writer: 'device-2', deleted: false }], next: 1 } });
      const feed = new HeldFeed();
      const reader = new HeldApi(s.call, feed.reader('r'), feed);
      const writer = new HeldApi(s.call, undefined, feed);
      feed.noticed(notice(1, null));
      await reader.changes('L', 0);
      // Another device deleted R (seq 2); this computer wrote R again and its PUT was answered first, with seq 3.
      s.put.seq = 3;
      await write(writer, 'L', 'R');
      const plan = feed.noticed(notice(2, 1, [entry('L', 'R', 2, true)]));
      if (plan.held === 'all') throw new Error('expected only some readers');
      expect(plan.held('r')).toBe(false);
      s.requests.length = 0;
      expect(await reader.changes('L', 1)).toEqual({ changes: [], next: 1 });
      expect(s.requests).toEqual([]);
    });

    it('a write here after the notice arrived, before its reader ran, also wins over the older entry', async () => {
      const s = service({ L: { changes: [], next: 1 } });
      const feed = new HeldFeed();
      const reader = new HeldApi(s.call, feed.reader('r'), feed);
      feed.noticed(notice(1, null));
      await reader.changes('L', 0);
      feed.noticed(notice(2, 1, [entry('L', 'R', 2, true), entry('L', 'S', 2)]));
      s.put.seq = 3;
      await write(reader, 'L', 'R');
      expect((await reader.changes('L', 1)).changes.map((c) => c.id)).toEqual(['S']);
    });

    it('the same entry with a higher number than this computer’s write is applied', async () => {
      const s = service({ L: { changes: [], next: 1 } });
      const feed = new HeldFeed();
      const reader = new HeldApi(s.call, feed.reader('r'), feed);
      feed.noticed(notice(1, null));
      await reader.changes('L', 0);
      s.put.seq = 3;
      await write(reader, 'L', 'R');
      const plan = feed.noticed(notice(4, 1, [entry('L', 'R', 4, true)]));
      if (plan.held === 'all') throw new Error('expected only some readers');
      expect(plan.held('r')).toBe(true);
      expect(await reader.changes('L', 1)).toEqual({ changes: [{ id: 'R', seq: 4, writer: null, deleted: true }], next: 4 });
    });

    it('a read under way while this computer wrote does not hand back the record as it was before', async () => {
      const s = service({ L: { changes: [{ id: 'R', seq: 2, writer: null, deleted: true }, { id: 'S', seq: 2, writer: 'device-2', deleted: false }], next: 2 } });
      const feed = new HeldFeed();
      const reader = new HeldApi(s.call, feed.reader('r'), feed);
      const writer = new HeldApi(s.call, undefined, feed);
      const release = s.holdNext();
      const reading = reader.changes('L', 1);
      s.put.seq = 3;
      const writing = write(writer, 'L', 'R');
      release();
      await writing;
      expect((await reading).changes.map((c) => c.id)).toEqual(['S']);
    });

    it('a write elsewhere of another record, or of the same record in another list, is not held back', async () => {
      const s = service({ L: { changes: [], next: 1 }, M: { changes: [], next: 1 } });
      const feed = new HeldFeed();
      const reader = new HeldApi(s.call, feed.reader('r'), feed);
      feed.noticed(notice(1, null));
      await reader.changes('L', 0);
      await reader.changes('M', 0);
      s.put.seq = 3;
      await write(reader, 'L', 'R');
      feed.noticed(notice(2, 1, [entry('L', 'T', 2, true), entry('M', 'R', 2, true)]));
      expect((await reader.changes('L', 1)).changes.map((c) => c.id)).toEqual(['T']);
      expect((await reader.changes('M', 1)).changes.map((c) => c.id)).toEqual(['R']);
    });

    it('after this computer’s own delete, an older entry is let pass harmlessly and a newer one is applied', async () => {
      const s = service({ L: { changes: [], next: 1 } });
      const feed = new HeldFeed();
      const reader = new HeldApi(s.call, feed.reader('r'), feed);
      feed.noticed(notice(1, null));
      await reader.changes('L', 0);
      s.put.seq = 3;
      await write(reader, 'L', 'R');
      await reader.deleteRecord('R');
      // The record is gone either way: an older deletion says nothing new.
      feed.noticed(notice(2, 1, [entry('L', 'R', 2, true)]));
      expect((await reader.changes('L', 1)).changes).toEqual([]);
      // Another device wrote it after our delete: that is applied.
      feed.noticed(notice(6, 2, [entry('L', 'R', 6)]));
      expect((await reader.changes('L', 1)).changes).toEqual([{ id: 'R', seq: 6, writer: 'device-2', deleted: false, version: 1 }]);
    });

    it('a delete answered after a later write of the same record does not take that write’s protection away', async () => {
      const s = service({ L: { changes: [], next: 1 } });
      const feed = new HeldFeed();
      const reader = new HeldApi(s.call, feed.reader('r'), feed);
      feed.noticed(notice(1, null));
      await reader.changes('L', 0);
      s.put.seq = 1;
      await write(reader, 'L', 'R');
      let answerDelete!: () => void;
      s.put.deleteGate = new Promise((resolve) => (answerDelete = resolve));
      // The service takes the delete, then the write (seq 5), but the write's answer comes back first.
      const deleting = reader.deleteRecord('R');
      s.put.seq = 5;
      await write(reader, 'L', 'R');
      answerDelete();
      await deleting;
      // Another device's deletion at seq 2, sent before our write was answered, arrives last.
      feed.noticed(notice(2, 1, [entry('L', 'R', 2, true)]));
      expect((await reader.changes('L', 1)).changes).toEqual([]);
    });

    it('the numbers kept are let go once the list’s mark passes them, and never grow past the bound', async () => {
      const s = service({ L: { changes: [], next: 1 } });
      const feed = new HeldFeed();
      const reader = new HeldApi(s.call, feed.reader('r'), feed);
      feed.noticed(notice(1, null));
      await reader.changes('L', 0);
      for (let i = 0; i < 5; i++) {
        s.put.seq = 10 + i;
        await write(reader, 'L', `R${i}`);
      }
      expect(feed.writesKept()).toBe(5);
      // A notice past them moves the mark beyond every one.
      feed.noticed(notice(20, 1, [entry('L', 'X', 20)]));
      await reader.changes('L', 1);
      expect(feed.writesKept()).toBe(0);
      // A list never read again is held to the bound.
      for (let i = 0; i < WRITES_KEPT_MAX + 50; i++) {
        s.put.seq = 100 + i;
        await write(reader, 'Q', `W${i}`);
      }
      expect(feed.writesKept()).toBe(WRITES_KEPT_MAX);
    });
    it('an account switch forgets the numbers: a write answered 100 in the old account hides nothing in the new one', async () => {
      const s = service({ L: { changes: [], next: 1 } });
      const feed = new HeldFeed();
      const reader = new HeldApi(s.call, feed.reader('r'), feed);
      s.put.seq = 100;
      await write(reader, 'L', 'R');
      // A reconnect within the same account keeps it.
      feed.reset();
      expect(feed.writesKept()).toBe(1);
      feed.forgetAccount();
      expect(feed.writesKept()).toBe(0);
      s.feeds.L = { changes: [{ id: 'R', seq: 3, writer: 'device-9', deleted: false }], next: 3 };
      expect(await reader.changes('L', 0)).toEqual({ changes: [{ id: 'R', seq: 3, writer: 'device-9', deleted: false }], next: 3 });
    });

    it('a number let go before its list’s mark passed it has that list read again, so a late deletion is still not handed on', async () => {
      const s = service({ L: { changes: [], next: 1 }, Q: { changes: [], next: 1 } });
      const feed = new HeldFeed();
      const reader = new HeldApi(s.call, feed.reader('r'), feed);
      feed.noticed(notice(1, null));
      await reader.changes('L', 0);
      s.put.seq = 3;
      await write(reader, 'L', 'R');
      for (let i = 0; i < WRITES_KEPT_MAX; i++) {
        s.put.seq = 10 + i;
        await write(reader, 'Q', `W${i}`);
      }
      // The deletion of R at 2, sent before the write was answered, arrives now with the chain intact.
      const plan = feed.noticed(notice(2, 1, [entry('L', 'R', 2, true)]));
      if (plan.held === 'all') throw new Error('expected only some readers');
      expect(plan.held('r')).toBe(true);
      s.feeds.L = { changes: [{ id: 'R', seq: 3, writer: 'device-1', deleted: false }], next: 3 };
      s.requests.length = 0;
      const answer = await reader.changes('L', 1);
      expect(answer.changes.filter((c) => c.deleted)).toEqual([]);
      expect(s.requests.filter((r) => r.includes('list=L'))).toHaveLength(1);
      // Back up to date: the next notice is served from the push again.
      s.requests.length = 0;
      feed.noticed(notice(4, 2, [entry('L', 'S', 4)]));
      expect((await reader.changes('L', 3)).changes.map((c) => c.id)).toEqual(['S']);
      expect(s.requests).toEqual([]);
    });

    it('a number let go while a read of its list is under way has that read asked again', async () => {
      const s = service({ L: { changes: [{ id: 'R', seq: 2, writer: null, deleted: true }], next: 2 } });
      const feed = new HeldFeed();
      const reader = new HeldApi(s.call, feed.reader('r'), feed);
      const writer = new HeldApi(s.call, undefined, feed);
      feed.noticed(notice(1, null));
      await reader.changes('L', 0);
      const release = s.holdNext();
      const reading = reader.changes('L', 0);
      s.put.seq = 3;
      const writes = (async () => {
        await write(writer, 'L', 'R');
        for (let i = 0; i < WRITES_KEPT_MAX; i++) {
          s.put.seq = 10 + i;
          await write(writer, 'Q', `W${i}`);
        }
      })();
      // The first answer was made before the write; the one asked again after it has the record.
      setTimeout(() => {
        s.feeds.L = { changes: [{ id: 'R', seq: 3, writer: 'device-1', deleted: false }], next: 3 };
        release();
      }, 0);
      await writes;
      expect((await reading).changes).toEqual([{ id: 'R', seq: 3, writer: 'device-1', deleted: false }]);
    });
  });
});

describe('bodies that ride the notice', () => {
  const live = (list: string, id: string, seq: number, extra: Record<string, unknown> = {}) => ({ ...entry(list, id, seq), version: 7, ...extra });

  it('a body with its generation is handed on, with the version; one without a generation, or a deletion, is not', () => {
    const feed = new HeldFeed();
    const plan = feed.noticed({ service: 'changed', seq: 5, after: null, read: [], held: [
      live('A', 'a1', 3, { generation: 2, body: 'sealed-1' }),
      live('A', 'a2', 4, { body: 'no-generation' }),
      live('A', 'a3', 5, { generation: 2 }),
      { ...entry('A', 'a4', 6, true), generation: 2, body: 'ignored' },
    ] });
    expect(plan.pushed).toEqual([{ id: 'a1', seq: 3, generation: 2, version: 7, body: 'sealed-1' }]);
    expect(changedNoticeOf({ service: 'changed', seq: 5, after: null, read: [], held: [live('A', 'a1', 3, { generation: 2, body: 'x' })] }).held[0]).toMatchObject({ version: 7, generation: 2, body: 'x' });
  });

  it('a body older than this computer\'s own last write of the record is not handed on', async () => {
    const s = service({ A: { changes: [], next: 1 } });
    const feed = new HeldFeed();
    const api = new HeldApi(s.call, feed.reader('r'), feed);
    s.put.seq = 9;
    await api.putRecord('a1', { generation: 2, session: null, project: null, list: 'A', body: 'mine' });
    const plan = feed.noticed(notice(10, null, [live('A', 'a1', 8, { generation: 2, body: 'older' }), live('A', 'a1', 11, { generation: 2, body: 'newer' })] as never));
    expect(plan.pushed.map((p) => p.body)).toEqual(['newer']);
  });

  it('a reader answered from the notice gets the change line, not the body it carried', async () => {
    const s = service({ A: { changes: [], next: 2 } });
    const feed = new HeldFeed();
    const api = new HeldApi(s.call, feed.reader('r'), feed);
    feed.noticed(notice(1, null));
    await api.changes('A', 1);
    feed.noticed({ service: 'changed', seq: 3, after: 1, read: [], held: [live('A', 'a1', 3, { generation: 2, body: 'sealed' })] });
    const { changes } = await api.changes('A', 2);
    expect(changes).toEqual([{ id: 'a1', seq: 3, version: 7, writer: 'device-2', deleted: false }]);
  });
});
