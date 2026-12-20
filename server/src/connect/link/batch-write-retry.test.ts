// The batch write's per-record codes that are not the record's own refusal (held-api.ts): `not-written` (never tried)
// is sent again alone; `outcome-unknown` (may have been written) is read first and sent again only conditionally.
import { describe, expect, it } from 'vitest';
import { HeldApi, type HeldWrite, type ServiceCall } from './held-api.ts';
import { ServiceRefusal } from './service.ts';

const write = (id: string, extra: Partial<HeldWrite> = {}): HeldWrite => ({ id, generation: 1, session: null, project: null, list: 'L', body: `sealed-${id}`, ...extra });

interface Held { body: string; version: number; seq: number }

/** A service whose batch answers are given per id, holding `held`; `PUT` honours `ifVersion` against it. */
function service(batch: Record<string, string | undefined>, held: Record<string, Held> = {}, opts: { offline?: boolean } = {}) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  let seq = 100;
  const call: ServiceCall = async (method, path, body) => {
    calls.push({ method, path, body });
    if (method === 'POST' && path === '/held/records/write') {
      const records = (body as { records: HeldWrite[] }).records;
      return { usage: null, results: records.map((r) => (batch[r.id] ? { id: r.id, error: { code: batch[r.id], reason: 'why', message: 'Why.' } } : { id: r.id, record: { seq: ++seq } })) };
    }
    if (method === 'POST' && path === '/held/records/read') {
      if (opts.offline) throw new Error('offline');
      const ids = (body as { ids: string[] }).ids;
      return { records: ids.flatMap((id) => (held[id] ? [{ id, generation: 1, session: null, project: null, bytes: 1, ...held[id] }] : [])) };
    }
    if (method === 'PUT') {
      if (opts.offline) throw new Error('offline');
      const id = decodeURIComponent(path.split('/').at(-1)!);
      const b = body as HeldWrite;
      if (b.ifVersion !== undefined && (held[id]?.version ?? null) !== b.ifVersion) throw new ServiceRefusal(409, 'record-changed', 'Another device wrote that record.');
      held[id] = { body: b.body, version: (held[id]?.version ?? 0) + 1, seq: ++seq };
      return { record: { seq }, usage: null };
    }
    throw new Error(`unexpected ${method} ${path}`);
  };
  const said = () => calls.map((c) => `${c.method} ${c.path}`);
  return { call, calls, said, held };
}

describe('batch write codes that are not the record\'s own', () => {
  it('sends a record the service never tried again alone, and counts it written (usage null is fine)', async () => {
    const s = service({ b: 'not-written' });
    const results = await new HeldApi(s.call).writeRecords([write('a'), write('b')]);
    expect(results).toEqual([{ id: 'a' }, { id: 'b' }]);
    expect(s.said()).toEqual(['POST /held/records/write', 'PUT /held/records/b']);
    expect(s.calls[1]!.body).not.toHaveProperty('ifVersion');
  });

  it('an outcome-unknown record that holds what was sent was written: not sent again', async () => {
    const s = service({ a: 'outcome-unknown' }, { a: { body: 'sealed-a', version: 3, seq: 50 } });
    expect(await new HeldApi(s.call).writeRecords([write('a')])).toEqual([{ id: 'a' }]);
    expect(s.said()).toEqual(['POST /held/records/write', 'POST /held/records/read']);
  });

  it('an unconditional outcome-unknown record that holds something else is not sent again: its refusal is outcome-unknown', async () => {
    // Written by the batch, then replaced by another device before this one read it: nothing proves this body is newer.
    const s = service({ a: 'outcome-unknown', b: 'outcome-unknown' }, { a: { body: 'theirs', version: 4, seq: 50 } });
    const results = await new HeldApi(s.call).writeRecords([write('a'), write('b')]);
    expect(results?.map((r) => [r.id, r.error?.code ?? null])).toEqual([['a', 'outcome-unknown'], ['b', 'outcome-unknown']]);
    expect(s.said()).toEqual(['POST /held/records/write', 'POST /held/records/read']);
    expect(s.held.a!.body).toBe('theirs');
  });

  it('a conditional outcome-unknown write that was not written goes again on its own ifVersion', async () => {
    const s = service({ a: 'outcome-unknown' }, { a: { body: 'older', version: 3, seq: 50 } });
    expect(await new HeldApi(s.call).writeRecords([write('a', { ifVersion: 3 })])).toEqual([{ id: 'a' }]);
    expect(s.calls.filter((c) => c.method === 'PUT').map((c) => (c.body as HeldWrite).ifVersion)).toEqual([3]);
    expect(s.held.a!.body).toBe('sealed-a');
  });

  it('an outcome-unknown conditional write is sent again on its own ifVersion, so a later write by another device is refused', async () => {
    // Written by the batch, then overwritten by another device before this one read it.
    const s = service({ a: 'outcome-unknown' }, { a: { body: 'theirs', version: 5, seq: 60 } });
    const results = await new HeldApi(s.call).writeRecords([write('a', { ifVersion: 3 })]);
    expect(results?.map((r) => [r.id, r.error?.code ?? null])).toEqual([['a', 'record-changed']]);
    expect(s.held.a!.body).toBe('theirs');
  });

  it('other codes stay the record\'s refusal, as a single PUT would give', async () => {
    const s = service({ a: 'record-too-big', b: 'bad-record' });
    const results = await new HeldApi(s.call).writeRecords([write('a'), write('b')]);
    expect(results?.map((r) => [r.id, r.error?.code ?? null])).toEqual([['a', 'record-too-big'], ['b', 'bad-record']]);
    expect(s.said()).toEqual(['POST /held/records/write']);
  });

  it('a failure to reach the service while settling one fails the call', async () => {
    const s = service({ a: 'outcome-unknown' }, {}, { offline: true });
    await expect(new HeldApi(s.call).writeRecords([write('a')])).rejects.toThrow('offline');
  });
});
