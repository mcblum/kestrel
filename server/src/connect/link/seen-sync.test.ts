// What was seen across the account (seen-sync.ts, account-seen.ts, seen.ts) against the fake service: each
// computer holds its own marks as one sealed record and reads the others'; two computers marking at once both
// win; a mark made offline is sent when the link comes back; marking unread travels; nothing of a project kept
// off is sent; a record from outside the keyring or under another computer's id is refused; a burst of marks is
// one write; and with no account nothing is read or written.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionView } from '@kestrel/agent-contract/core';
import { SeenStore } from '../../seen.ts';
import { asSeenRecord, seenLabel, seenRecordOf, seenSessionLabel, SEEN_LIST } from '@kestrel/agent-contract/sidebar';
import type { Machine } from '@kestrel/agent-contract/computers';
import { until } from '../../test-agent.ts';
import { openRecord, sealRecord, tagOf } from '../account-key.ts';
import { newIdentity } from '../keys.ts';
import { AccountKeys, type KeysTrust } from './account-keys.ts';
import { FakeHeldService } from './connect-fakes.ts';
import { HeldApi } from './held-api.ts';
import { SeenSync } from './seen-sync.ts';
import { ServiceRefusal } from './service.ts';

const LAPTOP: Machine = { id: 'laptop-1', name: 'MacBook Pro' };
const MINI: Machine = { id: 'mini-1', name: 'Mac mini' };
const STRANGER: Machine = { id: 'stranger-1', name: 'Somebody else' };

let closing: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closing) await close();
  closing = [];
  vi.useRealTimers();
});

async function account() {
  const service = new FakeHeldService();
  for (const m of [LAPTOP, MINI, STRANGER]) service.addDevice(m.id, m.name, 'desktop');
  const identity = newIdentity();
  let trust: KeysTrust | null = null;
  const keys = new AccountKeys({
    api: () => new HeldApi((m, p, b) => service.call(LAPTOP.id, m, p, b)),
    me: () => ({ id: LAPTOP.id, name: LAPTOP.name, identity }),
    trust: () => trust,
    saveTrust: async (next) => void (trust = next),
    changed: () => undefined,
  });
  await keys.sync();
  return { service, keys };
}

const session = (id: string, activity: number, project: string | null = 'p-shop'): SessionView => ({ id, updatedAt: activity, lastActivityAt: activity, startedIn: project, landedIn: null }) as unknown as SessionView;

/** A computer of the account: its own sessions, the ids of the other computer's, and a seen record with its sync. */
function computer(service: FakeHeldService, keys: AccountKeys, me: Machine, opts: { local: SessionView[]; remote?: SessionView[]; keptOff?: string[]; settleMs?: number; settings?: Map<string, string> }) {
  const settings = opts.settings ?? new Map<string, string>([['seen-marks', '{}']]);
  let clock = 1000;
  let online = true;
  const remote = opts.remote ?? [];
  const store = new SeenStore({
    settings: { getSetting: async (k) => settings.get(k) ?? null, putSetting: async (k, v) => void settings.set(k, v) },
    sessions: async () => [...opts.local, ...remote],
    now: () => clock,
  });
  const others = [LAPTOP, MINI].filter((m) => m.id !== me.id);
  const sync = new SeenSync({
    source: { store, sessions: async () => ({ local: opts.local, archived: [], remote: remote.map((s) => s.id) }) },
    api: () => (online ? new HeldApi((m, p, b) => service.call(me.id, m, p, b)) : null),
    key: () => keys.ready(),
    keyFor: (g) => keys.keyFor(g),
    desk: () => me,
    machines: () => others,
    keptOff: () => opts.keptOff ?? [],
    headsRead: () => true,
    settleMs: opts.settleMs ?? 60_000,
    now: () => clock,
  });
  closing.push(() => sync.close());
  return { store, sync, settings, at: (t: number) => (clock = t), offline: (off: boolean) => (online = !off) };
}

const seenRecords = (service: FakeHeldService, keys: AccountKeys) => {
  const list = tagOf(keys.ready()!.idKey, SEEN_LIST);
  return [...service.records.values()].filter((r) => (r as { list?: string | null }).list === list);
};

describe('what was seen, across the account', () => {
  it('a session seen on one computer shows as seen on the other', async () => {
    const { service, keys } = await account();
    const s1 = session('s1', 50);
    const mini = computer(service, keys, MINI, { local: [s1] });
    const laptop = computer(service, keys, LAPTOP, { local: [], remote: [s1] });
    expect((await laptop.store.view()).s1).toBeUndefined();

    await mini.store.mark(['s1']);
    await mini.sync.run();
    await laptop.sync.run();

    expect(await laptop.store.view()).toEqual({ s1: 50 });
    // The laptop marked nothing: its record is empty.
    expect(await laptop.store.ownMarks()).toEqual({});
  });

  it('two computers marking different sessions at the same moment both win', async () => {
    const { service, keys } = await account();
    const sessions = [session('s1', 10), session('s2', 20)];
    const mini = computer(service, keys, MINI, { local: sessions });
    const laptop = computer(service, keys, LAPTOP, { local: [], remote: sessions });
    mini.at(5000);
    laptop.at(5000);
    await Promise.all([mini.store.mark(['s1']), laptop.store.mark(['s2'])]);
    await Promise.all([mini.sync.run(), laptop.sync.run()]);
    await Promise.all([mini.sync.run(), laptop.sync.run()]);

    expect(await mini.store.view()).toEqual({ s1: 10, s2: 20 });
    expect(await laptop.store.view()).toEqual({ s1: 10, s2: 20 });
    // One record each, nothing written over another's.
    expect(seenRecords(service, keys)).toHaveLength(2);
  });

  it('marking unread travels, and a later look anywhere wins over it', async () => {
    const { service, keys } = await account();
    const s1 = session('s1', 10);
    const mini = computer(service, keys, MINI, { local: [s1] });
    const laptop = computer(service, keys, LAPTOP, { local: [], remote: [s1] });
    await mini.store.mark(['s1']);
    await mini.sync.run();
    await laptop.sync.run();

    laptop.at(2000);
    await laptop.store.markUnread(['s1']);
    await laptop.sync.run();
    await mini.sync.run();
    expect((await mini.store.view()).s1).toBe(0);

    // A session's record is written at most once per settle time (60 s here).
    mini.at(61_000);
    await mini.store.mark(['s1']);
    await mini.sync.run();
    await laptop.sync.run();
    expect((await laptop.store.view()).s1).toBe(10);
  });

  it('a mark made offline is sent when the link comes back', async () => {
    const { service, keys } = await account();
    const s1 = session('s1', 10);
    const mini = computer(service, keys, MINI, { local: [s1] });
    const laptop = computer(service, keys, LAPTOP, { local: [], remote: [s1] });
    laptop.offline(true);
    await laptop.store.mark(['s1']);
    await laptop.sync.run();
    expect(seenRecords(service, keys)).toHaveLength(0);

    laptop.offline(false);
    await laptop.sync.run();
    await mini.sync.run();
    expect(await mini.store.view()).toEqual({ s1: 10 });
  });

  it('a burst of marks is one request, after it settles, with a record per session', async () => {
    vi.useFakeTimers();
    const { service, keys } = await account();
    const sessions = [session('s1', 10), session('s2', 20), session('s3', 30)];
    const mini = computer(service, keys, MINI, { local: sessions, settleMs: 1000 });
    const puts = vi.spyOn(service, 'call');
    for (const id of ['s1', 's2', 's3']) await mini.store.mark([id]);
    const writes = () => puts.mock.calls.filter(([, method, path]) => method === 'POST' && path === '/held/records/write').length;
    expect(writes()).toBe(0);
    await vi.advanceTimersByTimeAsync(1000);
    await mini.sync.settled();
    expect(writes()).toBe(1);
    vi.useRealTimers();
    await until(async () => seenRecords(service, keys).length === 3, 'a record per session is written');
  });

  it('sends nothing of a project kept off, nor of a session that is nowhere', async () => {
    const { service, keys } = await account();
    const sessions = [session('s1', 10), session('secret', 20, 'p-secret')];
    const laptop = computer(service, keys, LAPTOP, { local: [], remote: [session('s1', 10)] });
    const settings = new Map([['seen-marks', JSON.stringify({ gone: [1, 1] })]]);
    const fresh = new SeenStore({ settings: { getSetting: async (k) => settings.get(k) ?? null, putSetting: async (k, v) => void settings.set(k, v) }, sessions: async () => sessions, now: () => 1000 });
    const sync = new SeenSync({
      source: { store: fresh, sessions: async () => ({ local: sessions, archived: [], remote: [] }) },
      api: () => new HeldApi((m, p, b) => service.call(MINI.id, m, p, b)),
      key: () => keys.ready(),
      keyFor: (g) => keys.keyFor(g),
      desk: () => MINI,
      machines: () => [LAPTOP],
      keptOff: () => ['p-secret'],
      headsRead: () => true,
    });
    closing.push(() => sync.close());
    await fresh.mark(['s1', 'secret']);
    await sync.run();
    await laptop.sync.run();

    expect(await laptop.store.view()).toEqual({ s1: 10 });
    // Kept here, and the mark of a session that is nowhere is dropped.
    expect(await fresh.ownMarks()).toEqual({ s1: [10, 1000], secret: [20, 1000] });
    expect(JSON.stringify([...service.records.values()])).not.toContain('secret');
  });

  it('refuses a record from outside the keyring, and one under another computer’s id', async () => {
    const { service, keys } = await account();
    const laptop = computer(service, keys, LAPTOP, { local: [], remote: [session('s1', 10)] });
    const key = keys.ready()!;
    const tag = (label: string) => tagOf(key.idKey, label);
    const put = (writer: Machine, under: Machine, says: Machine) => {
      const id = tag(seenLabel(under.id));
      return service.call(writer.id, 'PUT', `/held/records/${encodeURIComponent(id)}`, { generation: key.generation, session: null, project: null, list: tag(SEEN_LIST), body: sealRecord(key.adk, 'record', id, key.generation, seenRecordOf(says, { s1: [10, 99] })) });
    };
    await put(STRANGER, STRANGER, STRANGER);
    await put(MINI, STRANGER, STRANGER);
    await put(MINI, MINI, STRANGER);
    await put(MINI, MINI, LAPTOP);
    await laptop.sync.run();
    expect(await laptop.store.view()).toEqual({});
  });

  it('with no account, nothing is read or written', async () => {
    const service = new FakeHeldService();
    const store = new SeenStore({ settings: { getSetting: async () => '{}', putSetting: async () => undefined }, sessions: async () => [session('s1', 10)] });
    const calls = vi.spyOn(service, 'call');
    const sync = new SeenSync({ source: { store, sessions: async () => ({ local: [], archived: [], remote: [] }) }, api: () => null, key: () => null, keyFor: () => Buffer.alloc(32), desk: () => null, machines: () => [], keptOff: () => [], headsRead: () => true, settleMs: 0 });
    closing.push(() => sync.close());
    await store.mark(['s1']);
    await sync.run();
    expect(calls).not.toHaveBeenCalled();
    expect(await store.view()).toEqual({ s1: 10 });
  });
});

describe('what was seen, one record per session', () => {
  const tagged = (keys: AccountKeys, label: string) => tagOf(keys.ready()!.idKey, label);
  const recordOf = (service: FakeHeldService, keys: AccountKeys, label: string) => service.records.get(tagged(keys, label));
  /** An older computer's whole record, as it writes it: no flag. */
  const putWhole = (service: FakeHeldService, keys: AccountKeys, as: Machine, marks: Record<string, [number, number]>, split = false) => {
    const key = keys.ready()!;
    const id = tagOf(key.idKey, seenLabel(as.id));
    return service.call(as.id, 'PUT', `/held/records/${encodeURIComponent(id)}`, { generation: key.generation, session: null, project: null, list: tagOf(key.idKey, SEEN_LIST), body: sealRecord(key.adk, 'record', id, key.generation, seenRecordOf(as, marks, split)) });
  };
  const openWhole = (service: FakeHeldService, keys: AccountKeys, as: Machine) => {
    const record = recordOf(service, keys, seenLabel(as.id));
    return record ? asSeenRecord(openRecord(keys.ready()!.adk, record.body, 'record', record.id, record.generation)) : null;
  };

  it('a mark writes only its own session\'s record', async () => {
    const { service, keys } = await account();
    const sessions = [session('s1', 10), session('s2', 20)];
    const mini = computer(service, keys, MINI, { local: sessions });
    await mini.store.mark(['s1', 's2']);
    await mini.sync.run();
    const s1 = recordOf(service, keys, seenSessionLabel(MINI.id, 's1'))!.seq;
    mini.at(70_000);
    await mini.store.markUnread(['s2']);
    await mini.sync.run();
    expect(recordOf(service, keys, seenSessionLabel(MINI.id, 's1'))!.seq).toBe(s1);
    expect(recordOf(service, keys, seenSessionLabel(MINI.id, 's2'))!.seq).toBeGreaterThan(s1);
    // Nobody writes only the whole record: none is written.
    expect(recordOf(service, keys, seenLabel(MINI.id))).toBeUndefined();
  });

  it("writes a session's record at most once per settle time, and the held-back mark when it is up", async () => {
    vi.useFakeTimers();
    const { service, keys } = await account();
    const s1 = session('s1', 10);
    const mini = computer(service, keys, MINI, { local: [s1], settleMs: 5000 });
    const laptop = computer(service, keys, LAPTOP, { local: [], remote: [s1] });
    mini.at(10_000);
    await mini.store.mark(['s1']);
    await mini.sync.run();
    const first = recordOf(service, keys, seenSessionLabel(MINI.id, 's1'))!.seq;
    mini.at(12_000);
    await mini.store.markUnread(['s1']);
    await mini.sync.run();
    expect(recordOf(service, keys, seenSessionLabel(MINI.id, 's1'))!.seq).toBe(first);
    mini.at(15_000);
    await vi.advanceTimersByTimeAsync(5000);
    await mini.sync.settled();
    expect(recordOf(service, keys, seenSessionLabel(MINI.id, 's1'))!.seq).toBeGreaterThan(first);
    await laptop.sync.run();
    expect((await laptop.store.view()).s1).toBe(0);
  });

  it('reads an older computer\'s whole record, writes its own whole record flagged while one is there, and stops once none is', async () => {
    const { service, keys } = await account();
    const sessions = [session('s1', 10), session('s2', 20)];
    const laptop = computer(service, keys, LAPTOP, { local: sessions });
    await putWhole(service, keys, MINI, { s2: [20, 500] });
    await laptop.store.mark(['s1']);
    await laptop.sync.run();
    expect(await laptop.store.view()).toEqual({ s1: 10, s2: 20 });
    // What the older computer reads: the laptop's marks, whole.
    expect(openWhole(service, keys, LAPTOP)).toMatchObject({ split: true, marks: { s1: [10, 1000] } });
    expect(recordOf(service, keys, seenSessionLabel(LAPTOP.id, 's1'))).toBeDefined();

    // The Mac mini is updated: it flags its whole record. The laptop's whole record is no longer kept current.
    await putWhole(service, keys, MINI, { s2: [20, 500] }, true);
    await laptop.sync.run();
    const whole = recordOf(service, keys, seenLabel(LAPTOP.id))!.seq;
    laptop.at(80_000);
    await laptop.store.markUnread(['s1']);
    await laptop.sync.run();
    expect(recordOf(service, keys, seenLabel(LAPTOP.id))!.seq).toBe(whole);
    // The flagged record's marks are not taken over the records per session (it has none yet): the old marks stay.
    expect((await laptop.store.view()).s2).toBe(20);
  });

  it('rewrites its own whole record from before once, flagged, so nobody takes it for an older computer', async () => {
    const { service, keys } = await account();
    await putWhole(service, keys, LAPTOP, { s1: [10, 1] });
    const laptop = computer(service, keys, LAPTOP, { local: [session('s1', 10)] });
    await laptop.sync.run();
    expect(openWhole(service, keys, LAPTOP)?.split).toBe(true);
    const seq = recordOf(service, keys, seenLabel(LAPTOP.id))!.seq;
    await laptop.sync.run();
    expect(recordOf(service, keys, seenLabel(LAPTOP.id))!.seq).toBe(seq);
  });

  it('after a restart, sends only what differs and reads the list from where it was', async () => {
    const { service, keys } = await account();
    const sessions = [session('s1', 10), session('s2', 20)];
    const settings = new Map<string, string>([['seen-marks', '{}']]);
    const first = computer(service, keys, LAPTOP, { local: sessions, settings });
    await first.store.mark(['s1', 's2']);
    await first.sync.run();
    // The next read starts from after the writes.
    await first.sync.run();
    await first.sync.close();
    const calls = vi.spyOn(service, 'call');
    const again = computer(service, keys, LAPTOP, { local: sessions, settings });
    await again.sync.run();
    expect(calls.mock.calls.filter(([, method]) => method === 'PUT')).toHaveLength(0);
    expect(calls.mock.calls.filter(([, method, path]) => method === 'POST' && path === '/held/records/write')).toHaveLength(0);
    expect(calls.mock.calls.some(([, , path]) => String(path).includes('since=0'))).toBe(false);
  });

  it("deletes a session's record once its marks are no longer sent", async () => {
    const { service, keys } = await account();
    const keptOff: string[] = [];
    const sessions = [session('s1', 10), session('secret', 20, 'p-secret')];
    const mini = computer(service, keys, MINI, { local: sessions, keptOff });
    await mini.store.mark(['s1', 'secret']);
    await mini.sync.run();
    expect(recordOf(service, keys, seenSessionLabel(MINI.id, 'secret'))).toBeDefined();
    keptOff.push('p-secret');
    await mini.sync.run();
    expect(recordOf(service, keys, seenSessionLabel(MINI.id, 'secret'))).toBeUndefined();
    expect(recordOf(service, keys, seenSessionLabel(MINI.id, 's1'))).toBeDefined();
  });

  it('refuses a session record under another computer\'s id', async () => {
    const { service, keys } = await account();
    const laptop = computer(service, keys, LAPTOP, { local: [], remote: [session('s1', 10)] });
    const key = keys.ready()!;
    const id = tagOf(key.idKey, seenSessionLabel(MINI.id, 's1'));
    const { seenSessionRecordOf } = await import('@kestrel/agent-contract/sidebar');
    await service.call(MINI.id, 'PUT', `/held/records/${encodeURIComponent(id)}`, { generation: key.generation, session: null, project: null, list: tagOf(key.idKey, SEEN_LIST), body: sealRecord(key.adk, 'record', id, key.generation, seenSessionRecordOf(STRANGER, 's1', { s1: [10, 99] })) });
    await laptop.sync.run();
    expect(await laptop.store.view()).toEqual({});
  });

  it('a session record whose write may or may not have landed stays owed and goes on the next pass', async () => {
    const { service, keys } = await account();
    const mini = computer(service, keys, MINI, { local: [session('s1', 10)], settleMs: 0 });
    const call = service.call.bind(service);
    let unknown = true;
    service.call = (async (device: string, method: string, path: string, body?: unknown) => {
      if (unknown && method === 'POST' && path === '/held/records/write') {
        unknown = false;
        const records = (body as { records: { id: string }[] }).records;
        return { usage: null, results: records.map((r) => ({ id: r.id, error: { code: 'outcome-unknown', reason: 'why', message: 'Why.' } })) };
      }
      return call(device, method as never, path, body);
    }) as typeof service.call;
    await mini.store.mark(['s1']);
    await mini.sync.run();
    expect(recordOf(service, keys, seenSessionLabel(MINI.id, 's1'))).toBeUndefined();
    await mini.sync.run();
    expect(recordOf(service, keys, seenSessionLabel(MINI.id, 's1'))).toBeDefined();
  });

  it("a session's record deleted on its computer takes its marks off the others at once", async () => {
    const { service, keys } = await account();
    const keptOff: string[] = [];
    const sessions = [session('s1', 10), session('secret', 20, 'p-secret')];
    const mini = computer(service, keys, MINI, { local: sessions, keptOff });
    const laptop = computer(service, keys, LAPTOP, { local: [], remote: sessions });
    await mini.store.mark(['s1', 'secret']);
    await mini.sync.run();
    await laptop.sync.run();
    expect(await laptop.store.view()).toEqual({ s1: 10, secret: 20 });
    keptOff.push('p-secret');
    await mini.sync.run();
    await laptop.sync.run();
    expect(await laptop.store.view()).toEqual({ s1: 10 });
  });

  it("a computer's first flagged whole record replaces what its old one said, so a session it dropped as it switched goes", async () => {
    const { service, keys } = await account();
    const sessions = [session('s1', 10), session('s2', 20)];
    const laptop = computer(service, keys, LAPTOP, { local: [], remote: sessions });
    await putWhole(service, keys, MINI, { s1: [10, 500], s2: [20, 500] });
    await laptop.sync.run();
    expect(await laptop.store.view()).toEqual({ s1: 10, s2: 20 });
    // The Mac mini is updated with s2 kept off: its first snapshot flagged, and a record for s1 only.
    await putWhole(service, keys, MINI, { s1: [10, 500] }, true);
    await laptop.sync.run();
    expect(await laptop.store.view()).toEqual({ s1: 10 });
  });

  it('a deletion read together with the snapshot that first holds that session takes the session off', async () => {
    const { service, keys } = await account();
    const sessions = [session('s1', 10), session('s2', 20)];
    const laptop = computer(service, keys, LAPTOP, { local: [], remote: sessions });
    await putWhole(service, keys, MINI, { s1: [10, 500] });
    await laptop.sync.run();
    expect(await laptop.store.view()).toEqual({ s1: 10 });
    // Before the laptop reads again, the Mac mini switches (its snapshot holds s1 and s2, with a record each), then
    // drops s2: the laptop's next read has the snapshot and the deletion of s2's record together.
    const key = keys.ready()!;
    const { seenSessionRecordOf } = await import('@kestrel/agent-contract/sidebar');
    const s2 = tagOf(key.idKey, seenSessionLabel(MINI.id, 's2'));
    await service.call(MINI.id, 'PUT', `/held/records/${encodeURIComponent(s2)}`, { generation: key.generation, session: null, project: null, list: tagOf(key.idKey, SEEN_LIST), body: sealRecord(key.adk, 'record', s2, key.generation, seenSessionRecordOf(MINI, 's2', { s2: [20, 600] })) });
    await putWhole(service, keys, MINI, { s1: [10, 500], s2: [20, 600] }, true);
    await service.call(MINI.id, 'DELETE', `/held/records/${encodeURIComponent(s2)}`);
    await laptop.sync.run();
    expect(await laptop.store.view()).toEqual({ s1: 10 });
  });

  it('a deletion older than a whole record read with it does not take off a mark that record holds', async () => {
    const { service, keys } = await account();
    const s1 = session('s1', 10);
    const laptop = computer(service, keys, LAPTOP, { local: [], remote: [s1] });
    await laptop.sync.run();
    // The Mac mini had a record for s1 and deleted it, then went back to an older version and marked s1 again: its
    // whole record, unflagged and newer than the deletion. The laptop reads both together.
    const key = keys.ready()!;
    const { seenSessionRecordOf } = await import('@kestrel/agent-contract/sidebar');
    const id = tagOf(key.idKey, seenSessionLabel(MINI.id, 's1'));
    await service.call(MINI.id, 'PUT', `/held/records/${encodeURIComponent(id)}`, { generation: key.generation, session: null, project: null, list: tagOf(key.idKey, SEEN_LIST), body: sealRecord(key.adk, 'record', id, key.generation, seenSessionRecordOf(MINI, 's1', { s1: [10, 500] })) });
    await laptop.sync.run();
    expect(await laptop.store.view()).toEqual({ s1: 10 });
    await service.call(MINI.id, 'DELETE', `/held/records/${encodeURIComponent(id)}`);
    await putWhole(service, keys, MINI, { s1: [10, 700] });
    await laptop.sync.run();
    expect(await laptop.store.view()).toEqual({ s1: 10 });
  });

  it('on a whole read, a record per session older than the whole record from the same computer does not win over it', async () => {
    const { service, keys } = await account();
    const s1 = session('s1', 10);
    // The Mac mini left a record marking s1 read, then went back to an older version and marked s1 unread in its
    // whole record, written after. A laptop reading the account for the first time reads both.
    const key = keys.ready()!;
    const { seenSessionRecordOf } = await import('@kestrel/agent-contract/sidebar');
    const id = tagOf(key.idKey, seenSessionLabel(MINI.id, 's1'));
    await service.call(MINI.id, 'PUT', `/held/records/${encodeURIComponent(id)}`, { generation: key.generation, session: null, project: null, list: tagOf(key.idKey, SEEN_LIST), body: sealRecord(key.adk, 'record', id, key.generation, seenSessionRecordOf(MINI, 's1', { s1: [10, 500] })) });
    await putWhole(service, keys, MINI, { s1: [0, 700] });
    const laptop = computer(service, keys, LAPTOP, { local: [], remote: [s1] });
    await laptop.sync.run();
    expect(await laptop.store.view()).toEqual({ s1: 0 });
  });

  it('flags its own whole record again after going back to an older version and up again, with the same settings', async () => {
    const { service, keys } = await account();
    const settings = new Map<string, string>([['seen-marks', '{}']]);
    const sessions = [session('s1', 10)];
    await putWhole(service, keys, LAPTOP, { s1: [10, 1] });
    const upgraded = computer(service, keys, LAPTOP, { local: sessions, settings });
    await upgraded.sync.run();
    await upgraded.sync.run();
    expect(openWhole(service, keys, LAPTOP)?.split).toBe(true);
    await upgraded.sync.close();
    // The older version runs again on this computer: it writes the whole record unflagged, and knows nothing of the settings.
    await putWhole(service, keys, LAPTOP, { s1: [10, 800] });
    expect(openWhole(service, keys, LAPTOP)?.split).toBe(false);
    const again = computer(service, keys, LAPTOP, { local: sessions, settings });
    await again.sync.run();
    expect(openWhole(service, keys, LAPTOP)?.split).toBe(true);
  });

  it("a session dropped while its first record per session is still owed is not left on a peer by the switch snapshot", async () => {
    const { service, keys } = await account();
    const keptOff: string[] = [];
    const sessions = [session('s1', 10), session('s2', 20, 'p-other')];
    const mini = computer(service, keys, MINI, { local: [], remote: sessions });
    // The laptop wrote only its whole record before; the Mac mini knows it as older.
    await putWhole(service, keys, LAPTOP, { s1: [10, 1] });
    await mini.sync.run();
    const laptop = computer(service, keys, LAPTOP, { local: sessions, keptOff, settleMs: 0 });
    await laptop.store.mark(['s1', 's2']);
    // The laptop's first pass after updating: s2's record is refused, so it stays owed.
    const s2 = tagOf(keys.ready()!.idKey, seenSessionLabel(LAPTOP.id, 's2'));
    const call = service.call.bind(service);
    let refuse = true;
    service.call = (async (device: string, method: string, path: string, body?: unknown) => {
      if (refuse && method === 'POST' && path === '/held/records/write') {
        const records = (body as { records: { id: string }[] }).records;
        const results = [];
        for (const { id, ...rest } of records) {
          if (id === s2) results.push({ id, error: { code: 'record-too-big', reason: 'big', message: 'Too big.' } });
          else results.push({ id, record: ((await call(device, 'PUT', `/held/records/${encodeURIComponent(id)}`, rest)) as { record: unknown }).record });
        }
        return { usage: null, results };
      }
      return call(device, method as never, path, body);
    }) as typeof service.call;
    await laptop.sync.run();
    // s2 is owed: the whole record from before is left as it was.
    expect(openWhole(service, keys, LAPTOP)).toMatchObject({ split: false, marks: { s1: [10, 1] } });
    // Then s2's project is kept off there before its record ever went: nothing of it should stay on the Mac mini.
    refuse = false;
    keptOff.push('p-other');
    await laptop.sync.run();
    await mini.sync.run();
    expect(await mini.store.view()).not.toHaveProperty('s2');
    expect((await mini.store.view()).s1).toBe(10);
  });

  it('keeps the whole record an older computer reads until every record per session went, so it loses no mark', async () => {
    const { service, keys } = await account();
    const sessions = [session('s1', 10), session('s2', 20)];
    await putWhole(service, keys, LAPTOP, { s1: [10, 1], s2: [20, 1] });
    const settings = new Map<string, string>([['seen-marks', JSON.stringify({ s1: [10, 1], s2: [20, 1] })]]);
    const laptop = computer(service, keys, LAPTOP, { local: sessions, settleMs: 0, settings });
    const s2 = tagOf(keys.ready()!.idKey, seenSessionLabel(LAPTOP.id, 's2'));
    const call = service.call.bind(service);
    let refuse = true;
    service.call = (async (device: string, method: string, path: string, body?: unknown) => {
      if (refuse && method === 'POST' && path === '/held/records/write') {
        const results = [];
        for (const { id, ...rest } of (body as { records: { id: string }[] }).records) {
          if (id === s2) results.push({ id, error: { code: 'held-full', reason: 'full', message: 'Full.' } });
          else results.push({ id, record: ((await call(device, 'PUT', `/held/records/${encodeURIComponent(id)}`, rest)) as { record: unknown }).record });
        }
        return { usage: null, results };
      }
      return call(device, method as never, path, body);
    }) as typeof service.call;
    await laptop.sync.run();
    // An older computer reads only the whole record: both marks are still there.
    expect(openWhole(service, keys, LAPTOP)).toMatchObject({ split: false, marks: { s1: [10, 1], s2: [20, 1] } });
    refuse = false;
    await laptop.sync.run();
    expect(openWhole(service, keys, LAPTOP)).toMatchObject({ split: true, marks: { s1: [10, 1], s2: [20, 1] } });
  });

  it('once switched, the flagged record follows the records per session that went while another stays refused', async () => {
    const { service, keys } = await account();
    const keptOff: string[] = [];
    const sessions = [session('s1', 10, 'p-other'), session('s2', 20)];
    // An older computer is still on the account, so the laptop keeps its flagged whole record current for it.
    await putWhole(service, keys, MINI, {});
    await putWhole(service, keys, LAPTOP, { s1: [10, 1], s2: [20, 1] });
    const settings = new Map<string, string>([['seen-marks', JSON.stringify({ s1: [10, 1], s2: [20, 1] })]]);
    const laptop = computer(service, keys, LAPTOP, { local: sessions, keptOff, settleMs: 0, settings });
    await laptop.sync.run();
    expect(openWhole(service, keys, LAPTOP)).toMatchObject({ split: true, marks: { s1: [10, 1], s2: [20, 1] } });
    // From now on s2's record is refused for good; s1's project is kept off, so its record goes.
    const s2 = tagOf(keys.ready()!.idKey, seenSessionLabel(LAPTOP.id, 's2'));
    const call = service.call.bind(service);
    service.call = (async (device: string, method: string, path: string, body?: unknown) => {
      if (method === 'POST' && path === '/held/records/write') {
        const results = [];
        for (const { id, ...rest } of (body as { records: { id: string }[] }).records) {
          if (id === s2) results.push({ id, error: { code: 'held-full', reason: 'full', message: 'Full.' } });
          else results.push({ id, record: ((await call(device, 'PUT', `/held/records/${encodeURIComponent(id)}`, rest)) as { record: unknown }).record });
        }
        return { usage: null, results };
      }
      return call(device, method as never, path, body);
    }) as typeof service.call;
    laptop.at(5000);
    await laptop.store.markUnread(['s2']);
    keptOff.push('p-other');
    await laptop.sync.run();
    // The older computer sees s1 go; s2 keeps what was last sent for it.
    expect(openWhole(service, keys, LAPTOP)).toMatchObject({ split: true, marks: { s2: [20, 1] } });
    expect(openWhole(service, keys, LAPTOP)?.marks).not.toHaveProperty('s1');
  });

  it('once switched, a refusal from a service without the batch write is that record\'s alone too', async () => {
    const { service, keys } = await account();
    service.beforeBatchWrites = true;
    const keptOff: string[] = [];
    const sessions = [session('s1', 10, 'p-other'), session('s2', 20)];
    await putWhole(service, keys, MINI, {});
    await putWhole(service, keys, LAPTOP, { s1: [10, 1], s2: [20, 1] });
    const settings = new Map<string, string>([['seen-marks', JSON.stringify({ s1: [10, 1], s2: [20, 1] })]]);
    const laptop = computer(service, keys, LAPTOP, { local: sessions, keptOff, settleMs: 0, settings });
    await laptop.sync.run();
    expect(openWhole(service, keys, LAPTOP)).toMatchObject({ split: true, marks: { s1: [10, 1], s2: [20, 1] } });
    const s2 = `/held/records/${encodeURIComponent(tagOf(keys.ready()!.idKey, seenSessionLabel(LAPTOP.id, 's2')))}`;
    const call = service.call.bind(service);
    service.call = (async (device: string, method: string, path: string, body?: unknown) => {
      if (method === 'PUT' && path === s2) throw new ServiceRefusal(413, 'held-full', 'Your account holds as much as it can.');
      return call(device, method as never, path, body);
    }) as typeof service.call;
    laptop.at(5000);
    await laptop.store.markUnread(['s2']);
    keptOff.push('p-other');
    await laptop.sync.run();
    expect(recordOf(service, keys, seenSessionLabel(LAPTOP.id, 's1'))).toBeUndefined();
    expect(openWhole(service, keys, LAPTOP)).toMatchObject({ split: true, marks: { s2: [20, 1] } });
    expect(openWhole(service, keys, LAPTOP)?.marks).not.toHaveProperty('s1');
  });

  it('deletes a kept-off session\'s record ahead of a full batch of writes refused for a full account', async () => {
    const { service, keys } = await account();
    const keptOff: string[] = [];
    const many = Array.from({ length: 100 }, (_, i) => session(`n${i}`, 30));
    const sessions = [...many, session('gone', 10, 'p-other')];
    const laptop = computer(service, keys, LAPTOP, { local: sessions, keptOff, settleMs: 0 });
    await laptop.store.mark(['gone']);
    await laptop.sync.run();
    expect(recordOf(service, keys, seenSessionLabel(LAPTOP.id, 'gone'))).toBeDefined();
    // The account fills up: every write is refused. A hundred new marks, and 'gone' is kept off.
    const call = service.call.bind(service);
    service.call = (async (device: string, method: string, path: string, body?: unknown) => {
      if (method === 'POST' && path === '/held/records/write') {
        return { usage: null, results: (body as { records: { id: string }[] }).records.map(({ id }) => ({ id, error: { code: 'held-full', reason: 'full', message: 'Full.' } })) };
      }
      return call(device, method as never, path, body);
    }) as typeof service.call;
    laptop.at(5000);
    await laptop.store.mark(many.map((s) => s.id));
    keptOff.push('p-other');
    await laptop.sync.run();
    expect(recordOf(service, keys, seenSessionLabel(LAPTOP.id, 'gone'))).toBeUndefined();
  });

  it('sends the deletions before the writes, so a write request that fails keeps none from going and a freed room is used', async () => {
    const { service, keys } = await account();
    const keptOff: string[] = [];
    const laptop = computer(service, keys, LAPTOP, { local: [session('s1', 10), session('gone', 20, 'p-other')], keptOff, settleMs: 0 });
    await laptop.store.mark(['gone']);
    await laptop.sync.run();
    const order: string[] = [];
    const call = service.call.bind(service);
    let fail = true;
    service.call = (async (device: string, method: string, path: string, body?: unknown) => {
      if (method === 'DELETE' || (method === 'POST' && path === '/held/records/write')) order.push(method);
      if (fail && method === 'POST' && path === '/held/records/write') throw new Error('the service could not be reached');
      return call(device, method as never, path, body);
    }) as typeof service.call;
    laptop.at(5000);
    await laptop.store.mark(['s1']);
    keptOff.push('p-other');
    await laptop.sync.run().catch(() => undefined);
    expect(order).toEqual(['DELETE', 'POST']);
    expect(recordOf(service, keys, seenSessionLabel(LAPTOP.id, 'gone'))).toBeUndefined();
    fail = false;
    await laptop.sync.run();
    expect(recordOf(service, keys, seenSessionLabel(LAPTOP.id, 's1'))).toBeDefined();
  });

  it('notes a deletion before the writes, so a session shared again after a failed write request gets its record back', async () => {
    const { service, keys } = await account();
    const keptOff: string[] = [];
    const laptop = computer(service, keys, LAPTOP, { local: [session('s1', 10), session('gone', 20, 'p-other')], keptOff, settleMs: 0 });
    await laptop.store.mark(['gone']);
    await laptop.sync.run();
    const call = service.call.bind(service);
    let fail = true;
    service.call = (async (device: string, method: string, path: string, body?: unknown) => {
      if (fail && method === 'POST' && path === '/held/records/write') throw new Error('the service could not be reached');
      return call(device, method as never, path, body);
    }) as typeof service.call;
    laptop.at(5000);
    await laptop.store.mark(['s1']);
    keptOff.push('p-other');
    await laptop.sync.run().catch(() => undefined);
    expect(recordOf(service, keys, seenSessionLabel(LAPTOP.id, 'gone'))).toBeUndefined();
    // Its project is shared again before the next pass: its mark is as it was, and must be held again.
    keptOff.length = 0;
    fail = false;
    await laptop.sync.run();
    expect(recordOf(service, keys, seenSessionLabel(LAPTOP.id, 'gone'))).toBeDefined();
  });

  it('notes a deletion that went even when a later one fails to reach the service', async () => {
    const { service, keys } = await account();
    const keptOff: string[] = [];
    const laptop = computer(service, keys, LAPTOP, { local: [session('a', 10, 'p-a'), session('b', 20, 'p-b')], keptOff, settleMs: 0 });
    await laptop.store.mark(['a', 'b']);
    await laptop.sync.run();
    const b = `/held/records/${encodeURIComponent(tagOf(keys.ready()!.idKey, seenSessionLabel(LAPTOP.id, 'b')))}`;
    const call = service.call.bind(service);
    let fail = true;
    service.call = (async (device: string, method: string, path: string, body?: unknown) => {
      if (fail && method === 'DELETE' && path === b) throw new Error('the service could not be reached');
      return call(device, method as never, path, body);
    }) as typeof service.call;
    keptOff.push('p-a', 'p-b');
    await laptop.sync.run().catch(() => undefined);
    expect(recordOf(service, keys, seenSessionLabel(LAPTOP.id, 'a'))).toBeUndefined();
    // a's project is shared again before the next pass: its record must come back.
    keptOff.splice(0, keptOff.length, 'p-b');
    fail = false;
    await laptop.sync.run();
    expect(recordOf(service, keys, seenSessionLabel(LAPTOP.id, 'a'))).toBeDefined();
    expect(recordOf(service, keys, seenSessionLabel(LAPTOP.id, 'b'))).toBeUndefined();
  });
});

