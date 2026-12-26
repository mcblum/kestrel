// The re-seal after the account key changed (reseal.ts; docs/designs/account-history-sync.md, section 4): it never puts
// an older body back over a newer one, goes in batches, comes back after anything that stops it, and lets the old keys
// go only when nothing is left under one.
import { describe, expect, it } from 'vitest';
import type { Machine } from '@kestrel/agent-contract/computers';
import { asSeenRecord, saidAtOf, seenLabel, seenRecordOf, seenSessionLabel, seenSessionRecordOf } from '@kestrel/agent-contract/sidebar';
import { sealRecord } from '../account-key.ts';
import { FakeHeldService } from './connect-fakes.ts';
import { keyDesks, type KeyDesk } from './key-change-desks.ts';
import { manualTimers } from '../../background/runner.ts';
import { RESEAL_RETRY_MS, ResealRunner } from './reseal-runner.ts';
import { ServiceRefusal } from './service.ts';

const LAPTOP: Machine = { id: 'laptop-1', name: 'Laptop' };
const MINI: Machine = { id: 'mini-1', name: 'Mac mini' };
const full = () => new ServiceRefusal(413, 'held-full', 'Your account holds as much as it can.');

/** `count` records the Mac mini wrote, then a phone removed: every one is under the old key, and both computers hold the new one. */
async function due(count: number): Promise<{ service: FakeHeldService; laptop: KeyDesk; mini: KeyDesk; ids: string[] }> {
  const service = new FakeHeldService();
  const [laptop, mini] = (await keyDesks(service, LAPTOP, MINI)) as [KeyDesk, KeyDesk];
  const ids: string[] = [];
  for (let n = 0; n < count; n++) ids.push(await mini.put(`note|${n}`, 'notes', { n }));
  await laptop.phoneComesAndGoes();
  await laptop.keys.sync();
  await mini.keys.sync();
  laptop.calls.length = 0;
  return { service, laptop, mini, ids };
}

/** An older service, with what `due` wrote as it would have written it. */
function startVersionsAgain(service: FakeHeldService): void {
  service.versionsNeverReused = false;
  for (const [id, record] of service.records) service.records.set(id, { ...record, version: 1 });
}

const versions = (service: FakeHeldService, ids: readonly string[]) => ids.map((id) => service.records.get(id)!.version);
const generations = (service: FakeHeldService) => [...service.records.values()].map((r) => r.generation);
const allDone = (service: FakeHeldService, laptop: KeyDesk, ids: readonly string[]) => {
  expect(new Set(generations(service))).toEqual(new Set([2]));
  expect(ids.map((id) => laptop.open(id))).toEqual(ids.map((_, n) => ({ n })));
  expect(service.previous).toEqual([]);
};

describe('a re-seal and the work going on around it', () => {
  it.each([['in a batch', false], ['one at a time, on a service without the batch write', true]])('leaves a record its owner wrote after it was read, %s', async (_how, old) => {
    const { service, laptop, mini, ids } = await due(3);
    service.beforeBatchWrites = old;
    let wrote = false;
    laptop.through = (call) => async (method, path, body) => {
      const answer = await call(method, path, body);
      if (path.startsWith('/held/records?below') && !wrote) {
        wrote = true;
        await mini.put('note|1', 'notes', { n: 'newer' });
      }
      return answer;
    };
    await laptop.keys.reseal();
    expect(laptop.open(ids[1]!)).toEqual({ n: 'newer' });
    expect(service.records.get(ids[1]!)!.writer).toBe(MINI.id);
    expect(ids.map((id) => service.records.get(id)!.generation)).toEqual([2, 2, 2]);
    expect(service.previous).toEqual([]);
  });

  it('does not bring back a record deleted after it was read', async () => {
    const { service, laptop, ids } = await due(3);
    let deleted = false;
    laptop.through = (call) => async (method, path, body) => {
      const answer = await call(method, path, body);
      if (path.startsWith('/held/records?below') && !deleted) {
        deleted = true;
        await service.call(MINI.id, 'DELETE', `/held/records/${encodeURIComponent(ids[1]!)}`);
      }
      return answer;
    };
    await laptop.keys.reseal();
    expect(service.records.has(ids[1]!)).toBe(false);
    expect(service.previous).toEqual([]);
  });

  // Deleted and written again between the listing and the write. Where versions start again nothing tells the new record
  // from the one listed, so nothing is written there at all; there it is the first record, the one a pass asks for.
  describe.each([['that never uses a version twice', true, 1], ['that starts versions again', false, 0]])('on a service %s', (_which, unique, which) => {
    it.each([['in a batch', false], ['one at a time', true]])('leaves a record deleted and written again after it was read, %s', async (_how, old) => {
      const { service, laptop, mini, ids } = await due(3);
      service.beforeBatchWrites = old;
      if (!unique) startVersionsAgain(service);
      const id = ids[which]!;
      let again = 0;
      laptop.through = (call) => async (method, path, body) => {
        const answer = await call(method, path, body);
        if (path.startsWith('/held/records?below') && (answer as { records: { id: string }[] }).records.some((r) => r.id === id)) {
          again += 1;
          await service.call(MINI.id, 'DELETE', `/held/records/${encodeURIComponent(id)}`);
          await mini.put(`note|${which}`, 'notes', { n: 'new' });
        }
        return answer;
      };
      await laptop.keys.reseal();
      expect(again).toBe(1);
      expect(laptop.open(id)).toEqual({ n: 'new' });
      expect(service.records.get(id)!.writer).toBe(MINI.id);
    });
  });

  it('goes on when a computer is let into the account half way', async () => {
    const { service, laptop, mini, ids } = await due(250);
    let joined = false;
    laptop.through = (call) => async (method, path, body) => {
      const answer = await call(method, path, body);
      if (path.startsWith('/held/records') && method !== 'GET' && !joined) {
        joined = true;
        await laptop.keys.grant({ id: 'x', name: 'New', kind: 'desktop', keys: { signing: 's', agreement: (await import('../keys.ts')).publicIdentity(mini.identity).agreement } });
      }
      return answer;
    };
    service.addDevice('x', 'New', 'desktop');
    await laptop.keys.reseal();
    allDone(service, laptop, ids);
  });

  it('two computers re-sealing at once end with every record under the new key, as it was', async () => {
    const { service, laptop, mini, ids } = await due(250);
    await Promise.all([laptop.keys.reseal(), mini.keys.reseal()]);
    await laptop.keys.reseal();
    allDone(service, laptop, ids);
  });
});

describe('a re-seal in batches', () => {
  it('writes 5,000 records in 50 calls, resting between them', async () => {
    const { service, laptop, ids } = await due(5_000);
    const rests: number[] = [];
    laptop.rest = async (ms) => void rests.push(ms);
    await laptop.keys.reseal();
    allDone(service, laptop, ids);
    expect(laptop.calls.filter((c) => c === 'POST /held/records/write')).toHaveLength(50);
    expect(laptop.calls.filter((c) => c.startsWith('PUT'))).toEqual([]);
    expect(rests.length).toBeGreaterThanOrEqual(49);
    expect(rests.every((ms) => ms > 0)).toBe(true);
  }, 60_000);

  it.each([['in a batch', false], ['one at a time', true]])('a record the service refuses holds up no other, and the old keys stay until it goes too, %s', async (_how, old) => {
    const { service, laptop, ids } = await due(250);
    service.beforeBatchWrites = old;
    service.onWrite = (id) => { if (id === ids[0] || id === ids[120]) throw full(); };
    await laptop.keys.reseal().catch(() => undefined);
    expect(ids.filter((id) => service.records.get(id)!.generation === 1)).toEqual([ids[0], ids[120]]);
    expect(laptop.open(ids[0]!)).toEqual({ n: 0 });
    expect(service.previous).toHaveLength(1);
    // It ended, having tried them, and did not go round and round on them.
    expect(laptop.calls.filter((c) => c === 'GET /held/records').length).toBeLessThan(10);
    service.onWrite = null;
    await laptop.keys.reseal();
    allDone(service, laptop, ids);
  });

  it('a refused record that fills a listing by itself holds up none behind it', async () => {
    const { service, laptop, ids } = await due(4);
    // Two of 18 MB do not fit in one answer of 32 MB: the first is all it lists.
    for (const id of ids.slice(0, 2)) service.records.get(id)!.bytes = 18 * 1024 * 1024;
    service.onWrite = (id) => { if (id === ids[0]) throw full(); };
    expect(await laptop.keys.reseal()).toMatchObject({ resealed: 3, left: 'some' });
    expect(ids.filter((id) => service.records.get(id)!.generation === 1)).toEqual([ids[0]]);
    expect(service.previous).toHaveLength(1);
    expect(laptop.calls.filter((c) => c === 'GET /held/records').length).toBeLessThan(6);
    service.onWrite = null;
    await laptop.keys.reseal();
    allDone(service, laptop, ids);
  });

  it('more refused records than a listing holds hold up none behind them', async () => {
    const { service, laptop, ids } = await due(350);
    const stuck = ids.slice(0, 220);
    service.onWrite = (id) => { if (stuck.includes(id)) throw full(); };
    expect(await laptop.keys.reseal()).toMatchObject({ resealed: 130, left: 'some' });
    expect(ids.filter((id) => service.records.get(id)!.generation === 1)).toEqual(stuck);
    expect(laptop.calls.filter((c) => c === 'GET /held/records').length).toBeLessThan(12);
  });

  it('begins again at the front when the key changes while it is behind refused records', async () => {
    const { service, laptop, ids } = await due(3);
    for (const id of ids) service.records.get(id)!.bytes = 18 * 1024 * 1024;
    service.onWrite = (id) => { if (id === ids[0] && service.generation === 2) throw full(); };
    let changed = false;
    laptop.through = (call) => async (method, path, body) => {
      if (path.includes('&after=') && !changed) {
        changed = true;
        await laptop.phoneComesAndGoes();
        await laptop.keys.sync();
      }
      return call(method, path, body);
    };
    expect((await laptop.keys.reseal()).left).toBe('none');
    expect(changed).toBe(true);
    expect(new Set(generations(service))).toEqual(new Set([3]));
    expect(ids.map((id) => laptop.open(id))).toEqual(ids.map((_, n) => ({ n })));
  });

  it('ends on a service that only lists from the front, and never asks it for more than it knows', async () => {
    const { service, laptop, ids } = await due(4);
    service.listsBehind = false;
    service.records.get(ids[0]!)!.bytes = service.records.get(ids[1]!)!.bytes = 18 * 1024 * 1024;
    service.onWrite = (id) => { if (id === ids[0]) throw full(); };
    const asked: string[] = [];
    laptop.through = (call) => (method, path, body) => {
      asked.push(path);
      return call(method, path, body);
    };
    expect(await laptop.keys.reseal()).toMatchObject({ resealed: 0, left: 'some' });
    expect(asked.filter((path) => path.includes('after='))).toEqual([]);
    expect(ids.map((id) => laptop.open(id))).toEqual(ids.map((_, n) => ({ n })));
  });

  it.each([['was written', true], ['was not written', false]])('settles a record whose outcome the service does not know, which %s, and the ones after it', async (_how, stored) => {
    const { service, laptop, ids } = await due(20);
    service.outcomeUnknown.set(ids[7]!, stored);
    const before = service.records.get(ids[7]!)!.version;
    await laptop.keys.reseal();
    allDone(service, laptop, ids);
    expect(service.outcomeUnknown.size).toBe(0);
    expect(service.records.get(ids[7]!)!.version).toBe(before + 1);
  });
});

describe('a re-seal of an account that is full', () => {
  it.each([['Mac mini'], ['M'], ['']])('takes no more room than there was, and keeps the order of what was seen, from a computer named “%s”', async (name) => {
    const service = new FakeHeldService();
    const [laptop, mini] = (await keyDesks(service, LAPTOP, MINI)) as [KeyDesk, KeyDesk];
    const named = { id: MINI.id, name };
    // An account that has been written to a great many times.
    service.seq = 987_654_321;
    const ids = [
      await mini.put(seenLabel(MINI.id), 'seen', seenRecordOf(named, { s1: [9, 9] })),
      await mini.put(seenSessionLabel(MINI.id, 's1'), 'seen', seenSessionRecordOf(named, 's1', { s1: [1, 1] })),
    ];
    const said = ids.map((id) => service.records.get(id)!.seq);
    service.limit = [...service.records.values()].reduce((sum, r) => sum + r.bytes, 0);
    for (const _again of [1, 2]) {
      await laptop.phoneComesAndGoes();
      await laptop.keys.sync();
      expect((await laptop.keys.reseal()).left).toBe('none');
      expect(service.previous).toEqual([]);
      expect(ids.map((id) => saidAtOf(laptop.open(id)))).toEqual(said);
    }
    expect(asSeenRecord(laptop.open(ids[0]!))).toEqual(asSeenRecord(seenRecordOf(named, { s1: [9, 9] })));
  });
});

describe('a re-seal that was stopped', () => {
  it('takes up after an answer lost once the write had landed, writing nothing twice', async () => {
    const { service, laptop, ids } = await due(150);
    const before = versions(service, ids);
    let lost = false;
    laptop.through = (call) => async (method, path, body) => {
      const answer = await call(method, path, body);
      if (path === '/held/records/write' && !lost) {
        lost = true;
        throw new Error('fetch failed');
      }
      return answer;
    };
    await expect(laptop.keys.reseal()).rejects.toThrow('fetch failed');
    expect(lost).toBe(true);
    expect(service.previous).toHaveLength(1);
    await laptop.keys.reseal();
    allDone(service, laptop, ids);
    expect(versions(service, ids)).toEqual(before.map((v) => v + 1));
  });

  it('goes on after a restart half way', async () => {
    const { service, laptop, ids } = await due(250);
    let writes = 0;
    laptop.through = (call) => async (method, path, body) => {
      if (path === '/held/records/write' && ++writes === 2) throw new Error('fetch failed');
      return call(method, path, body);
    };
    await laptop.keys.reseal().catch(() => undefined);
    expect(generations(service).filter((g) => g === 1)).toHaveLength(150);
    laptop.through = (call) => call;
    await laptop.restart();
    await laptop.keys.reseal();
    allDone(service, laptop, ids);
  });

  it('stops when the account is left, touching nothing more', async () => {
    const { service, laptop } = await due(250);
    laptop.rest = async () => laptop.keys.reset();
    await laptop.keys.reseal();
    expect(generations(service).filter((g) => g === 1)).toHaveLength(150);
    expect(service.previous).toHaveLength(1);
  });

  it('goes on under the newest key when another device is removed half way', async () => {
    const { service, laptop, mini } = await due(250);
    let again = false;
    laptop.rest = async () => {
      if (again) return;
      again = true;
      await mini.phoneComesAndGoes();
      await mini.keys.sync();
      await laptop.keys.sync();
    };
    await laptop.keys.reseal();
    expect(again).toBe(true);
    expect(new Set(generations(service))).toEqual(new Set([3]));
    expect(service.previous).toEqual([]);
  });
});

describe('a re-seal on a service that starts versions again', () => {
  const writes = (desk: KeyDesk) => desk.calls.filter((c) => c.startsWith('PUT') || c === 'POST /held/records/write' || c.startsWith('DELETE'));

  it.each([['in a batch', false], ['one at a time', true]])('writes nothing, not even over what nobody can read, and everything stays readable, %s', async (_how, old) => {
    const { service, laptop, ids } = await due(3);
    service.beforeBatchWrites = old;
    startVersionsAgain(service);
    const lost = await laptop.put('note|lost', 'notes', { n: 'x' });
    service.records.set(lost, { ...service.records.get(lost)!, generation: 1, body: sealRecord(Buffer.alloc(32, 7), 'record', lost, 1, { n: 'lost' }) });
    const before = new Map(service.records);
    laptop.calls.length = 0;
    expect((await laptop.keys.reseal()).left).toBe('some');
    expect(writes(laptop)).toEqual([]);
    expect(service.records).toEqual(before);
    expect(service.previous).toHaveLength(1);
    await laptop.restart();
    expect(ids.map((id) => laptop.open(id))).toEqual(ids.map((_, n) => ({ n })));
  });

  it('asks for one record only, however many there are', async () => {
    const { service, laptop } = await due(250);
    startVersionsAgain(service);
    const asked: string[] = [];
    laptop.through = (call) => (method, path, body) => {
      asked.push(path);
      return call(method, path, body);
    };
    await laptop.keys.reseal();
    expect(asked).toEqual(['/held/records?below=2&limit=1']);
  });

  it('stops where it stands when the service no longer says it half way', async () => {
    const { service, laptop } = await due(250);
    laptop.rest = async () => void (service.versionsNeverReused = false);
    expect((await laptop.keys.reseal()).left).toBe('some');
    expect(generations(service).filter((g) => g === 1)).toHaveLength(150);
    expect(service.previous).toHaveLength(1);
  });

  it('lets the old keys go when nothing is under one', async () => {
    const { service, laptop } = await due(0);
    startVersionsAgain(service);
    expect((await laptop.keys.reseal()).left).toBe('none');
    expect(service.previous).toEqual([]);
  });

  it('is done by itself once the service has changed', async () => {
    const { service, laptop, ids } = await due(150);
    startVersionsAgain(service);
    const timers = manualTimers();
    const runner = new ResealRunner({ up: () => true, sync: () => laptop.keys.sync(), reseal: (goOn) => laptop.keys.reseal(goOn), registry: null, timers });
    await runner.run();
    timers.advance(RESEAL_RETRY_MS);
    await runner.passed();
    expect(new Set(generations(service))).toEqual(new Set([1]));
    service.versionsNeverReused = true;
    timers.advance(2 * RESEAL_RETRY_MS);
    await runner.passed();
    allDone(service, laptop, ids);
    expect(timers.pending()).toBe(0);
    await runner.close();
  });
});

describe('a record a re-seal cannot open', () => {
  it('is left as it is while its body is missing from the answer', async () => {
    const { service, laptop, ids } = await due(3);
    const before = service.records.get(ids[1]!);
    laptop.through = (call) => async (method, path, body) => {
      const answer = await call(method, path, body);
      if (!path.startsWith('/held/records?below')) return answer;
      const { records } = answer as { records: { id: string; body?: string }[] };
      return { ...(answer as object), records: records.map((r) => (r.id === ids[1] ? { ...r, body: undefined } : r)) };
    };
    await laptop.keys.reseal();
    expect(service.records.get(ids[1]!)).toEqual(before);
    expect(service.records.get(ids[0]!)!.generation).toBe(2);
    expect(service.previous).toHaveLength(1);
    laptop.through = (call) => call;
    await laptop.keys.reseal();
    allDone(service, laptop, ids);
  });

  it('is left as it is while this computer has not got the key it is under', async () => {
    const { service, laptop, ids } = await due(3);
    const before = ids.map((id) => service.records.get(id));
    // The answer with the key has not got the chain back to the older one.
    const chain = service.previous;
    service.previous = [{ generation: 2, sealed: 'not here yet' }];
    await laptop.restart();
    await laptop.keys.reseal().catch(() => undefined);
    expect(ids.map((id) => service.records.get(id))).toEqual(before);
    service.previous = chain;
    await laptop.restart();
    await laptop.keys.reseal();
    allDone(service, laptop, ids);
  });

  it('is emptied when its key does not open it, so the old keys can go, but not when it was written again meanwhile', async () => {
    const { service, laptop, mini, ids } = await due(4);
    for (const id of [ids[1]!, ids[2]!]) service.records.set(id, { ...service.records.get(id)!, body: sealRecord(Buffer.alloc(32, 7), 'record', id, 1, { n: 'lost' }) });
    let wrote = false;
    laptop.through = (call) => async (method, path, body) => {
      const answer = await call(method, path, body);
      if (path.startsWith('/held/records?below') && !wrote) {
        wrote = true;
        await mini.put('note|2', 'notes', { n: 'again' });
      }
      return answer;
    };
    await laptop.keys.reseal();
    expect(laptop.open(ids[2]!)).toEqual({ n: 'again' });
    expect(service.previous).toEqual([]);
    // Gone for every reader of its list.
    expect(service.records.get(ids[1]!)?.list ?? null).toBeNull();
    expect(JSON.stringify(service.records.has(ids[1]!) ? laptop.open(ids[1]!) : null)).not.toContain('lost');
  });
});

describe('the old keys', () => {
  it('stay while a message waits under one, and go when it is delivered', async () => {
    const { service, laptop, ids } = await due(2);
    service.post({ id: 'm1', from: MINI.id, to: LAPTOP.id, generation: 1, body: 'sealed' });
    const timers = manualTimers();
    const runner = new ResealRunner({ up: () => true, sync: () => laptop.keys.sync(), reseal: (goOn) => laptop.keys.reseal(goOn), registry: null, timers });
    await runner.run();
    expect(service.previous).toHaveLength(1);
    service.messages.clear();
    // Nothing says it was delivered: the runner comes back by itself.
    timers.advance(RESEAL_RETRY_MS);
    await runner.passed();
    allDone(service, laptop, ids);
    expect(timers.pending()).toBe(0);
    await runner.close();
  });

  it('still open a body read before they went', async () => {
    const { laptop } = await due(1);
    const before = laptop.keys.keyFor(1);
    await laptop.keys.reseal();
    expect(laptop.keys.keyFor(1).equals(before)).toBe(true);
  });

  it('a newer key than this computer has is said to be missing, never taken for the one it has', async () => {
    const { laptop } = await due(1);
    expect(() => laptop.keys.keyFor(3)).toThrow();
  });
});
