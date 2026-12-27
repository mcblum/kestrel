import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { HeldApi, type ServiceCall } from './held-api.ts';
import { FIRST_READ_MS, RECORD_READS_WINDOW_MS, RecordReads } from './record-reads.ts';
import { ServiceRefusal } from './service.ts';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/**
 * A service holding records as the real one does: every write takes the account's next `seq`; `version` counts the
 * writes of one record and starts again at 1 when it is deleted and written again. Reads are noted and, with `hold`,
 * answered only when `release` is called, with what was held when the request arrived.
 */
function service(opts: { hold?: boolean; maxPerRead?: number } = {}) {
  const records = new Map<string, { version: number; seq: number; body: string }>();
  let seq = 0;
  const reads: string[][] = [];
  const waiting: { resolve(): void; reject(e: unknown): void }[] = [];
  const call: ServiceCall = async (_method, path, body) => {
    expect(path).toBe('/held/records/read');
    const ids = (body as { ids: string[] }).ids;
    reads.push(ids);
    if (opts.maxPerRead !== undefined && ids.length > opts.maxPerRead) throw new ServiceRefusal(413, 'read-too-big', 'Read fewer records at a time.');
    const answer = { records: ids.flatMap((id) => (records.has(id) ? [{ id, generation: 1, session: null, project: null, bytes: 1, ...records.get(id)! }] : [])) };
    if (opts.hold) await new Promise<void>((resolve, reject) => waiting.push({ resolve, reject }));
    return answer;
  };
  const put = (id: string) => {
    const version = (records.get(id)?.version ?? 0) + 1;
    records.set(id, { version, seq: ++seq, body: `${id}@v${version}#${seq}` });
    return seq;
  };
  const remove = (id: string) => {
    records.delete(id);
    return ++seq;
  };
  return { call, reads, put, remove, release: () => waiting.splice(0).forEach((w) => w.resolve()), fail: (e: unknown) => waiting.splice(0).forEach((w) => w.reject(e)) };
}

describe('reading the bodies a notice names', () => {
  test('what several readers ask within the window goes in one request', async () => {
    const s = service();
    const at = ['a', 'b', 'c'].map((id) => ({ id, seq: s.put(id) }));
    const reads = new RecordReads(RECORD_READS_WINDOW_MS);
    const api = () => new HeldApi(s.call, undefined, undefined, undefined, undefined, reads);
    const first = api().readRecords([at[0]!]);
    await vi.advanceTimersByTimeAsync(5);
    const second = api().readRecords([at[1]!, at[2]!]);
    expect(s.reads).toEqual([]);
    // Nothing was read lately: the readers one notice woke are waited for, and no longer.
    await vi.advanceTimersByTimeAsync(FIRST_READ_MS);
    expect((await first).map((r) => r.body)).toEqual(['a@v1#1']);
    expect((await second).map((r) => r.body)).toEqual(['b@v1#2', 'c@v1#3']);
    expect(s.reads).toEqual([['a', 'b', 'c']]);
    // While reads go often, at most one goes each window.
    const later = ['d', 'e'].map((id) => ({ id, seq: s.put(id) }));
    const third = api().readRecords([later[0]!]);
    await vi.advanceTimersByTimeAsync(RECORD_READS_WINDOW_MS / 2);
    const fourth = api().readRecords([later[1]!]);
    expect(s.reads).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(RECORD_READS_WINDOW_MS / 2);
    await Promise.all([third, fourth]);
    expect(s.reads).toEqual([['a', 'b', 'c'], ['d', 'e']]);
  });

  test('a record already being read is not asked again: the second asker waits for the read under way', async () => {
    const s = service({ hold: true });
    const want = { id: 'a', seq: s.put('a') };
    const reads = new RecordReads(0);
    const one = reads.records(s.call, [want]);
    await vi.advanceTimersByTimeAsync(0);
    const two = reads.records(s.call, [want]);
    await vi.advanceTimersByTimeAsync(0);
    s.release();
    expect((await one)[0]?.body).toBe('a@v1#1');
    expect((await two)[0]?.body).toBe('a@v1#1');
    expect(s.reads).toHaveLength(1);
  });

  test('a read under way that answers with a body older than the change the asker was told of is followed by one more read', async () => {
    const s = service({ hold: true });
    s.put('a');
    const reads = new RecordReads(0);
    const early = reads.records(s.call, ['a']);
    await vi.advanceTimersByTimeAsync(0);
    const told = { id: 'a', seq: s.put('a') }; // written after the read reached the service
    const later = reads.records(s.call, [told]);
    await vi.advanceTimersByTimeAsync(0);
    s.release();
    expect((await early)[0]?.body).toBe('a@v1#1');
    await vi.advanceTimersByTimeAsync(0);
    s.release();
    expect((await later)[0]?.body).toBe('a@v2#2');
    expect(s.reads).toHaveLength(2);
  });

  test('a failed read fails every asker of that record, a joiner too: none is told it is not held', async () => {
    const s = service({ hold: true });
    s.put('a');
    const reads = new RecordReads(0);
    const first = reads.records(s.call, ['a']).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(0);
    const joiner = reads.records(s.call, ['a']).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.reads).toHaveLength(1);
    s.fail(new Error('offline'));
    expect(await first).toMatchObject({ message: 'offline' });
    expect(await joiner).toMatchObject({ message: 'offline' });
  });

  test('a record already read as written by the change the feed names is not read again; a later change is', async () => {
    const s = service();
    const first = { id: 'a', seq: s.put('a') };
    const reads = new RecordReads(0);
    await reads.records(s.call, [first]);
    // A whole read of the list after a reconnect names the same change: no request.
    expect((await reads.records(s.call, [first]))[0]?.body).toBe('a@v1#1');
    expect(s.reads).toHaveLength(1);
    const second = { id: 'a', seq: s.put('a') };
    expect((await reads.records(s.call, [second]))[0]?.body).toBe('a@v2#2');
    // An ask that names no change is never answered from what is kept.
    await reads.records(s.call, ['a']);
    expect(s.reads).toHaveLength(3);
  });

  test('a record deleted and written again (its version back at 1) is read again, never answered with the old body', async () => {
    const s = service();
    s.put('a');
    s.put('a');
    s.put('a');
    const old = { id: 'a', seq: s.put('a') }; // version 4
    const reads = new RecordReads(0);
    expect((await reads.records(s.call, [old]))[0]?.body).toBe('a@v4#4');
    s.remove('a');
    const recreated = { id: 'a', seq: s.put('a') }; // version 1 again, a later write
    expect((await reads.records(s.call, [recreated]))[0]?.body).toBe('a@v1#6');
    expect(s.reads).toHaveLength(2);
  });

  test('records that each fit but together are too big for one answer are read in smaller requests', async () => {
    const s = service({ maxPerRead: 1 });
    const wants = ['a', 'b', 'c'].map((id) => ({ id, seq: s.put(id) }));
    const reads = new RecordReads(0);
    const answers = await Promise.all(wants.map((want) => reads.records(s.call, [want])));
    expect(answers.map((a) => a[0]?.body)).toEqual(['a@v1#1', 'b@v1#2', 'c@v1#3']);
    expect(s.reads[0]).toEqual(['a', 'b', 'c']);
    expect(s.reads.filter((ids) => ids.length === 1)).toHaveLength(3);
  });

  test('the account changing forgets every body and fails what waits', async () => {
    const s = service();
    const want = { id: 'a', seq: s.put('a') };
    const reads = new RecordReads(RECORD_READS_WINDOW_MS);
    await Promise.all([reads.records(s.call, [want]), vi.advanceTimersByTimeAsync(RECORD_READS_WINDOW_MS)]);
    const waiting = reads.records(s.call, ['b']).catch((e: unknown) => e);
    reads.forget();
    expect(await waiting).toMatchObject({ message: 'The Connect account changed.' });
    await Promise.all([reads.records(s.call, [want]), vi.advanceTimersByTimeAsync(RECORD_READS_WINDOW_MS)]);
    expect(s.reads).toHaveLength(2);
  });

  test('a record the service does not hold is left out', async () => {
    const s = service();
    s.put('a');
    const reads = new RecordReads(0);
    expect((await reads.records(s.call, ['a', 'gone'])).map((r) => r.id)).toEqual(['a']);
  });
});

describe('bodies pushed with the notice', () => {
  const pushedOf = (id: string, seq: number, body = `${id}#${seq}`) => ({ id, seq, generation: 1, version: 3, body });

  test('a read of the write a body was pushed for, or an earlier one, is answered without a request', async () => {
    const s = service();
    const reads = new RecordReads(0);
    reads.pushed(pushedOf('a', 5));
    expect(await reads.records(s.call, [{ id: 'a', seq: 5 }])).toMatchObject([{ id: 'a', seq: 5, version: 3, body: 'a#5' }]);
    expect(await reads.records(s.call, [{ id: 'a', seq: 4 }])).toMatchObject([{ body: 'a#5' }]);
    expect(s.reads).toEqual([]);
  });

  test('the version a body was pushed with reaches a reader that asks for versions', async () => {
    const s = service();
    const reads = new RecordReads(0);
    reads.pushed(pushedOf('a', 5));
    const api = new HeldApi(s.call, undefined, undefined, undefined, undefined, reads);
    expect(await api.readRecords([{ id: 'a', seq: 5 }], true)).toEqual([{ id: 'a', generation: 1, session: null, project: null, bytes: 3, version: 3, body: 'a#5' }]);
  });

  test('a read of a later write than the body pushed, or one naming no write, goes to the service', async () => {
    const s = service();
    s.put('a');
    s.put('a');
    const reads = new RecordReads(0);
    reads.pushed(pushedOf('a', 1));
    expect((await reads.records(s.call, [{ id: 'a', seq: 2 }])).map((r) => r.body)).toEqual(['a@v2#2']);
    expect((await reads.records(s.call, ['a'])).map((r) => r.body)).toEqual(['a@v2#2']);
    expect(s.reads).toEqual([['a'], ['a']]);
  });

  test('a body pushed for an earlier write never replaces one kept from a later write', async () => {
    const s = service();
    const reads = new RecordReads(0);
    reads.pushed(pushedOf('a', 7, 'seven'));
    reads.pushed(pushedOf('a', 6, 'six'));
    expect((await reads.records(s.call, [{ id: 'a', seq: 6 }])).map((r) => r.body)).toEqual(['seven']);
    expect(s.reads).toEqual([]);
  });

  test('an answer to a read sent before a later body was pushed does not replace that body', async () => {
    const s = service({ hold: true });
    const first = s.put('a');
    const reads = new RecordReads(0);
    const reading = reads.records(s.call, [{ id: 'a', seq: first }]);
    await vi.advanceTimersByTimeAsync(0);
    // Written again while the read is on its way; the notice brings the new body before the read answers.
    const second = s.put('a');
    reads.pushed(pushedOf('a', second, 'pushed'));
    s.release();
    expect((await reading).map((r) => r.body)).toEqual(['a@v1#1']);
    expect((await reads.records(s.call, [{ id: 'a', seq: second }])).map((r) => r.body)).toEqual(['pushed']);
    expect(s.reads).toEqual([['a']]);
  });

  test('a read sent before a body was pushed and answered "not held" does not drop that body', async () => {
    const s = service({ hold: true });
    const reads = new RecordReads(0);
    const reading = reads.records(s.call, [{ id: 'a', seq: 1 }]);
    await vi.advanceTimersByTimeAsync(0);
    const seq = s.put('a');
    reads.pushed(pushedOf('a', seq, 'pushed'));
    s.release();
    expect(await reading).toEqual([]);
    expect((await reads.records(s.call, [{ id: 'a', seq }])).map((r) => r.body)).toEqual(['pushed']);
    expect(s.reads).toEqual([['a']]);
  });

  test('a later read replaces a pushed body, and a changed account forgets it', async () => {
    const s = service();
    const reads = new RecordReads(0);
    reads.pushed(pushedOf('a', 1, 'pushed'));
    s.put('a');
    const second = s.put('a');
    expect((await reads.records(s.call, [{ id: 'a', seq: second }])).map((r) => r.body)).toEqual([`a@v2#${second}`]);
    expect((await reads.records(s.call, [{ id: 'a', seq: 1 }])).map((r) => r.body)).toEqual([`a@v2#${second}`]);
    reads.pushed(pushedOf('b', 9));
    reads.forget();
    await reads.records(s.call, [{ id: 'b', seq: 9 }]);
    expect(s.reads).toEqual([['a'], ['b']]);
  });
});
