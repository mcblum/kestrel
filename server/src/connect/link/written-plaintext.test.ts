import { randomBytes } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { HELD_WRITE_BATCH_CHARS, HeldApi, type ServiceCall } from './held-api.ts';
import { ServiceRefusal } from './service.ts';
import { WRITTEN_KEPT_MAX, WrittenPlaintext } from './written-plaintext.ts';

const key = { adk: randomBytes(32), generation: 1 };
const place = { generation: 1, session: null, project: null, list: 'L' };

function service() {
  const puts: { id: string; body: string }[] = [];
  let failNext = false;
  const call: ServiceCall = async (method, path, body) => {
    if (method === 'PUT') {
      if (failNext) {
        failNext = false;
        throw new Error('offline');
      }
      puts.push({ id: decodeURIComponent(path.split('/').at(-1)!), body: (body as { body: string }).body });
      return { record: { seq: puts.length }, usage: { bytes: 1, limit: 10 } };
    }
    return null;
  };
  return { call, puts, fail: () => (failNext = true) };
}

describe('a held record is written only when its plaintext changed', () => {
  test('the same plaintext again is not sent, though its sealed text would differ', async () => {
    const s = service();
    const api = new HeldApi(s.call, undefined, undefined, undefined, undefined, undefined, new WrittenPlaintext());
    expect((await api.putValue('r', place, key, { a: 1 })).written).toBe(true);
    expect((await api.putValue('r', place, key, { a: 1 })).written).toBe(false);
    expect(s.puts).toHaveLength(1);
    expect((await api.putValue('r', place, key, { a: 2 })).written).toBe(true);
    // Another place (a list, a project) is another write, even with the same plaintext.
    expect((await api.putValue('r', { ...place, list: 'M' }, key, { a: 2 })).written).toBe(true);
    expect(s.puts).toHaveLength(3);
    expect(new Set(s.puts.map((p) => p.body)).size).toBe(3);
  });

  test('the memory lasts as long as the connection, across the HeldApi of each pass', async () => {
    const s = service();
    const written = new WrittenPlaintext();
    await new HeldApi(s.call, undefined, undefined, undefined, undefined, undefined, written).putValue('r', place, key, { a: 1 });
    await new HeldApi(s.call, undefined, undefined, undefined, undefined, undefined, written).putValue('r', place, key, { a: 1 });
    expect(s.puts).toHaveLength(1);
  });

  test('after this computer deletes it, a write that failed, or another device wrote or deleted it, it is written again', async () => {
    const s = service();
    const written = new WrittenPlaintext();
    const api = new HeldApi(s.call, undefined, undefined, undefined, undefined, undefined, written);
    await api.putValue('r', place, key, { a: 1 });
    await api.deleteRecord('r');
    await api.putValue('r', place, key, { a: 1 });
    expect(s.puts).toHaveLength(2);

    written.noticed({ service: 'changed', held: [{ list: 'L', id: 'r', seq: 9, writer: 'other', version: 4, deleted: false }] }, 'me', true);
    await api.putValue('r', place, key, { a: 1 });
    expect(s.puts).toHaveLength(3);
    written.noticed({ service: 'changed', held: [{ list: 'L', id: 'r', seq: 10, writer: 'me', version: 5, deleted: false }] }, 'me', true);
    await api.putValue('r', place, key, { a: 1 });
    expect(s.puts).toHaveLength(3); // our own write, told back: nothing changed
    written.noticed({ service: 'changed', held: [{ list: 'L', id: 'r', seq: 11, writer: null, version: null, deleted: true }] }, 'me', true);
    await api.putValue('r', place, key, { a: 1 });
    expect(s.puts).toHaveLength(4);

    s.fail();
    await expect(api.putValue('r', place, key, { a: 2 })).rejects.toThrow('offline');
    await api.putValue('r', place, key, { a: 1 });
    expect(s.puts).toHaveLength(5);

    await api.deleteRecords({ session: 's' });
    expect(written.size()).toBe(0);
  });

  test('a write of the record by other means (a version-conditional write, a re-seal) is not compared', async () => {
    const s = service();
    const api = new HeldApi(s.call, undefined, undefined, undefined, undefined, undefined, new WrittenPlaintext());
    await api.putValue('r', place, key, { a: 1 });
    await api.putRecord('r', { ...place, ifVersion: 3, body: 'sealed elsewhere' });
    await api.putValue('r', place, key, { a: 1 });
    expect(s.puts).toHaveLength(3);
  });

  test('a notice that does not say all that changed (a gap, a bulk delete, a service from before entries) forgets every write', async () => {
    const s = service();
    const written = new WrittenPlaintext();
    const api = new HeldApi(s.call, undefined, undefined, undefined, undefined, undefined, written);
    await api.putValue('r', place, key, { a: 1 });
    await api.putValue('q', place, key, { a: 1 });
    written.noticed({ service: 'changed', seq: 9, after: 3, held: [], read: ['held'] }, 'me', false);
    expect(written.size()).toBe(0);
    await api.putValue('r', place, key, { a: 1 });
    written.noticed({ service: 'changed', seq: 9 }, 'me', true); // no entries at all: an older service
    expect(written.size()).toBe(0);
    expect(s.puts).toHaveLength(3);
  });

  test('a write answered after the records were forgotten does not note its plaintext: the next write goes', async () => {
    const written = new WrittenPlaintext();
    let answer: () => void = () => undefined;
    const puts: string[] = [];
    const call: ServiceCall = async (method, path) => {
      if (method !== 'PUT') return null;
      puts.push(path);
      await new Promise<void>((resolve) => (answer = resolve));
      return { record: { seq: puts.length } };
    };
    const api = new HeldApi(call, undefined, undefined, undefined, undefined, undefined, written);
    const sending = api.putValue('r', place, key, { a: 1 });
    await Promise.resolve();
    written.noticed({ service: 'changed', seq: 5, after: 1, held: [], read: ['held'] }, 'me', false); // a bulk delete
    answer();
    await sending;
    const again = api.putValue('r', place, key, { a: 1 });
    await Promise.resolve();
    answer();
    expect((await again).written).toBe(true);
    expect(puts).toHaveLength(2);
  });

  test('stays bounded', () => {
    const written = new WrittenPlaintext();
    for (let i = 0; i < WRITTEN_KEPT_MAX + 10; i++) written.wrote(`r${i}`, 'd', written.mark());
    expect(written.size()).toBe(WRITTEN_KEPT_MAX);
    expect(written.same('r0', 'd')).toBe(false);
    expect(written.same(`r${WRITTEN_KEPT_MAX + 9}`, 'd')).toBe(true);
  });
});

describe('a batch write of heads and the index', () => {
  /** A batch route that refuses a request over `maxChars` of bodies (or over `maxRecords`) as 413, as the service's body limit does. */
  function batchService(opts: { maxChars?: number; maxRecords?: number } = {}) {
    const requests: string[][] = [];
    const call: ServiceCall = async (method, path, body) => {
      if (method !== 'POST' || path !== '/held/records/write') throw new Error(`unexpected ${method} ${path}`);
      const records = (body as { records: { id: string; body: string }[] }).records;
      requests.push(records.map((r) => r.id));
      const chars = records.reduce((n, r) => n + r.body.length, 0);
      if ((opts.maxChars !== undefined && chars > opts.maxChars) || (opts.maxRecords !== undefined && records.length > opts.maxRecords)) throw new ServiceRefusal(413, 'payload-too-large', 'Request body too large.');
      return { results: records.map((r, i) => ({ id: r.id, record: { seq: i + 1 } })) };
    };
    return { call, requests };
  }

  test('records that each fit are sent in requests bounded by size, never refused together', async () => {
    const s = batchService({ maxChars: HELD_WRITE_BATCH_CHARS + 1024 });
    const api = new HeldApi(s.call, undefined, undefined, undefined, undefined, undefined, new WrittenPlaintext());
    const big = 'x'.repeat(Math.floor(HELD_WRITE_BATCH_CHARS / 3));
    const results = await api.putValues(['h1', 'h2', 'index'].map((id) => ({ id, place: { ...place, list: null }, value: { id, big } })), key);
    expect([...results!.values()]).toEqual([true, true, true]);
    expect(s.requests.length).toBeGreaterThan(1);
  });

  test('a request still refused as too big is split, and a record too big on its own is refused as that record', async () => {
    const s = batchService({ maxRecords: 1, maxChars: 2_000 });
    const api = new HeldApi(s.call, undefined, undefined, undefined, undefined, undefined, new WrittenPlaintext());
    const results = await api.putValues([
      { id: 'h1', place, value: { n: 1 } },
      { id: 'h2', place, value: { n: 2 } },
      { id: 'index', place: { ...place, list: null }, value: { big: 'y'.repeat(5_000) } },
    ], key);
    expect(results!.get('h1')).toBe(true);
    expect(results!.get('h2')).toBe(true);
    expect(results!.get('index')).toMatchObject({ code: 'record-too-big' });
  });
});
