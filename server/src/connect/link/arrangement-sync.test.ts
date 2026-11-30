// The account's arrangement across its computers (arrangement-sync.ts, shared/arrangement.ts,
// shared/account-arrangement.ts, arrangement-store.ts) against the fake service: each computer holds its arrangement as
// one sealed record and takes in the others'. Groups, the group a session is in, tags, titles, pins, the sidebar's
// orders, colours and dismissals made on one show on the other; another computer's session is arranged here with
// nothing asked of it; what is kept off stays where it is and nothing of it is sent; a change made offline is sent when
// the link comes back; a burst is one write; a record from outside the keyring is refused; with no account nothing is
// read, stamped or written.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoryPersistence } from '../../persistence/memory.ts';
import { ARRANGEMENT_LIST, arrangementLabel, arrangementRecordOf, asArrangementRecord, type Fields } from '../../shared/arrangement.ts';
import { DEFAULT_COLOURS, type ColourSettings } from '../../shared/colours.ts';
import type { Machine } from '../../shared/machines.ts';
import { until } from '../../test-agent.ts';
import { Workspace } from '../../workspace.ts';
import type { ArrangementPart } from '../../arrangement-store.ts';
import { openRecord, sealRecord, tagOf } from '../account-key.ts';
import { newIdentity } from '../keys.ts';
import { AccountKeys, type KeysTrust } from './account-keys.ts';
import { arrangementSource, ArrangementSync } from './arrangement-sync.ts';
import { FakeHeldService } from './connect-fakes.ts';
import { HeldApi } from './held-api.ts';

const LAPTOP: Machine = { id: 'laptop-1', name: 'MacBook Pro' };
const MINI: Machine = { id: 'mini-1', name: 'Mac mini' };
const STRANGER: Machine = { id: 'stranger-1', name: 'Somebody else' };
const REPO = 'github.com/acme/shop';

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

/** A part the runtime would own (colours, dismissals), held in memory. */
function part<T>(initial: T): ArrangementPart<T> & { value: () => T; set: (next: T) => void } {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    current: async () => value,
    take: async (next) => void (value = next),
    onChange: (l) => (listeners.add(l), () => void listeners.delete(l)),
    value: () => value,
    set: (next) => {
      value = next;
      for (const l of listeners) l();
    },
  };
}

/**
 * A computer of the account: a workspace with the shared sessions `s1` and `s2` in its project `project` (whose
 * repository is `REPO`), its own session `own`, a secret project kept off with a session and a group in it, a group
 * in the Sessions list; its colours and dismissals; and its arrangement's sync.
 */
async function computer(service: FakeHeldService, keys: AccountKeys, me: Machine, project: string, opts: { settleMs?: number; own?: string; clock?: () => number } = {}) {
  const ws = new Workspace(memoryPersistence(), opts.clock);
  await ws.addProject({ id: project, name: 'Shop', path: `/repos/${project}`, isGit: true });
  await ws.addProject({ id: 'secret', name: 'Secret', path: '/repos/secret', isGit: true });
  for (const id of ['s1', 's2']) await ws.addSession({ id, title: id, agent: 'claude', startedIn: project });
  if (opts.own) await ws.addSession({ id: opts.own, title: opts.own, agent: 'claude', startedIn: project });
  await ws.addSession({ id: 'hidden', title: 'Hidden', agent: 'claude', startedIn: 'secret' });
  await ws.addGroup('Plans', { id: 'g-secret', projectId: 'secret' });
  await ws.moveSession('hidden', 'g-secret');
  await ws.tagSession('hidden', 'classified');
  const colours = part<ColourSettings>({ ...DEFAULT_COLOURS, projects: { secret: 'pink' } });
  const dismissed = part<readonly string[]>([]);
  ws.arrangement.attach({ colours, dismissed });
  let online = true;
  const source = arrangementSource(ws);
  const sync = new ArrangementSync({
    source: {
      ...source,
      // No repository on disk in a test: the project's key is said here.
      places: async () => {
        const real = await source.places();
        return { ...real, projects: [{ id: project, repos: [REPO] }, { id: 'secret', repos: ['github.com/acme/secret'] }] };
      },
    },
    api: () => (online ? new HeldApi((m, p, b) => service.call(me.id, m, p, b)) : null),
    key: () => keys.ready(),
    keyFor: (g) => keys.keyFor(g),
    desk: () => me,
    machines: () => [LAPTOP, MINI].filter((m) => m.id !== me.id),
    keptOff: () => ['secret'],
    headsRead: () => false,
    settleMs: opts.settleMs ?? 60_000,
    ...(opts.clock ? { now: opts.clock } : {}),
  });
  closing.push(() => sync.close());
  const pins = async () => (await ws.pinsState()).pins.map((p) => `${p.kind}:${p.id}`);
  const session = async (id: string) => (await ws.state()).sessions.find((s) => s.id === id)!;
  return { ws, sync, pins, session, colours, dismissed, offline: (off: boolean) => (online = !off) };
}

const records = (service: FakeHeldService, keys: AccountKeys) => {
  const list = tagOf(keys.ready()!.idKey, ARRANGEMENT_LIST);
  return [...service.records.values()].filter((r) => r.list === list);
};

/** Every record as it opens: what the service holds, read with the account's key. */
const opened = (service: FakeHeldService, keys: AccountKeys): Fields[] => records(service, keys).map((r) => asArrangementRecord(openRecord(keys.keyFor(r.generation), r.body, 'record', r.id, r.generation))!.fields);

/** Both computers pass, then once more the first, as their kicks would. */
const both = async (a: { sync: ArrangementSync }, b: { sync: ArrangementSync }) => {
  await a.sync.run();
  await b.sync.run();
  await a.sync.run();
};

describe('the arrangement, across the account (Matt, 2026-11-29: "one account, one view")', () => {
  it('a group made on one computer, with a session in it, is the same group on the other; renamed and deleted there too', async () => {
    const { service, keys } = await account();
    const mini = await computer(service, keys, MINI, 'shop-mini');
    const laptop = await computer(service, keys, LAPTOP, 'shop-laptop');
    await both(mini, laptop);
    const group = await mini.ws.addGroup('Launch');
    await mini.ws.moveSession('s1', group.id);
    await both(mini, laptop);
    expect((await laptop.ws.state()).groups.find((g) => g.id === group.id)?.name).toBe('Launch');
    expect((await laptop.session('s1')).groupId).toBe(group.id);

    await laptop.ws.renameGroup(group.id, 'Ship it');
    await both(laptop, mini);
    expect((await mini.ws.state()).groups.find((g) => g.id === group.id)?.name).toBe('Ship it');

    await mini.ws.deleteGroup(group.id);
    await both(mini, laptop);
    expect((await laptop.ws.state()).groups.some((g) => g.id === group.id)).toBe(false);
    expect((await laptop.session('s1')).groupId).toBeNull();
    // One record each, nobody writing over another's.
    expect(records(service, keys)).toHaveLength(2);
  });

  it('two groups of the same name made apart stay two groups', async () => {
    const { service, keys } = await account();
    const mini = await computer(service, keys, MINI, 'shop-mini');
    const laptop = await computer(service, keys, LAPTOP, 'shop-laptop');
    await mini.ws.addGroup('Launch');
    await laptop.ws.addGroup('Launch');
    await both(mini, laptop);
    await mini.sync.run();
    const names = async (c: typeof mini) => (await c.ws.state()).groups.map((g) => g.name).filter((n) => n === 'Launch');
    expect(await names(mini)).toEqual(['Launch', 'Launch']);
    expect(await names(laptop)).toEqual(['Launch', 'Launch']);
  });

  it('tags and a title set on one computer are the session’s on the other, the later change winning', async () => {
    const { service, keys } = await account();
    const mini = await computer(service, keys, MINI, 'shop-mini');
    const laptop = await computer(service, keys, LAPTOP, 'shop-laptop');
    await both(mini, laptop);
    await mini.ws.tagSession('s2', 'PLAT-12');
    await mini.ws.renameSession('s2', 'Fix the cart');
    await both(mini, laptop);
    expect((await laptop.session('s2')).tags).toEqual(['PLAT-12']);
    expect((await laptop.session('s2')).title).toBe('Fix the cart');
    await laptop.ws.untagSession('s2', 'plat-12');
    await both(laptop, mini);
    expect((await mini.session('s2')).tags).toEqual([]);
  });

  it('a session another computer runs is arranged here with nothing asked of it, and that computer takes it', async () => {
    const { service, keys } = await account();
    const mini = await computer(service, keys, MINI, 'shop-mini', { own: 'mini-only' });
    const laptop = await computer(service, keys, LAPTOP, 'shop-laptop');
    await both(mini, laptop);
    const group = await laptop.ws.addGroup('Elsewhere');
    // As the laptop's routes do for a session another computer runs (http.ts).
    await laptop.ws.arrangement.setElsewhere({ 's|mini-only|group': group.id, 's|mini-only|tags': ['far'], 's|mini-only|title': 'Named on the laptop' });
    mini.offline(true);
    await laptop.sync.run();
    mini.offline(false);
    await mini.sync.run();
    const there = await mini.session('mini-only');
    expect([there.groupId, there.tags, there.title]).toEqual([group.id, ['far'], 'Named on the laptop']);
  });

  it('a session arranged here while a pass is reading the account is not erased when that pass keeps its book', async () => {
    const { service, keys } = await account();
    const mini = await computer(service, keys, MINI, 'shop-mini', { own: 'mini-only' });
    const laptop = await computer(service, keys, LAPTOP, 'shop-laptop');
    await both(mini, laptop);
    // Something for the laptop's next pass to take from the account, so it writes its book.
    await mini.ws.tagSession('mini-only', 'far');
    await mini.sync.run();
    // The laptop's pass has read its book and is held on the service when the rename is made.
    const call = service.call.bind(service);
    let reached = () => undefined as void;
    let release = () => undefined as void;
    const asked = new Promise<void>((resolve) => (reached = resolve));
    const held = new Promise<void>((resolve) => (release = resolve));
    const spy = vi.spyOn(service, 'call').mockImplementation(async (...args) => {
      reached();
      await held;
      return call(...args);
    });
    const pass = laptop.sync.run();
    await asked;
    await laptop.ws.arrangement.setElsewhere({ 's|mini-only|title': 'Named on the laptop' });
    spy.mockRestore();
    release();
    await pass;
    await laptop.sync.settled();
    expect((await laptop.ws.arrangement.book())?.['s|mini-only|title']?.[1]).toBe('Named on the laptop');
    await laptop.sync.run();
    await mini.sync.run();
    expect((await mini.session('mini-only')).title).toBe('Named on the laptop');
  });

  // A session made on the Mac mini at 1000 and renamed from the laptop, with nothing asked of the Mac mini: a stamp says
  // when a value was set, not when a pass found it, so the rename wins whichever comes first. One clock for both
  // computers, every pass run by hand, and no timer (settleMs is a minute).
  async function renamedFromTheLaptop() {
    let t = 500;
    const clock = () => t;
    const { service, keys } = await account();
    const mini = await computer(service, keys, MINI, 'shop-mini', { clock });
    const laptop = await computer(service, keys, LAPTOP, 'shop-laptop', { clock });
    await both(mini, laptop);
    t = 1000;
    await mini.ws.addSession({ id: 'shots', title: 'Screenshots', agent: 'claude', startedIn: 'shop-mini' });
    const at = (ms: number) => void (t = ms);
    const rename = async () => {
      await laptop.ws.arrangement.setElsewhere({ 's|shots|title': 'Dark screenshots' });
      await laptop.sync.run();
    };
    return { mini, laptop, at, rename };
  }

  it('a rename from another computer wins over a title that computer stamped before it', async () => {
    const { mini, laptop, at, rename } = await renamedFromTheLaptop();
    at(1100);
    await mini.sync.run();
    expect((await mini.ws.arrangement.book())!['s|shots|title']).toEqual([1000, 'Screenshots']);
    at(1200);
    await rename();
    at(1300);
    await mini.sync.run();
    expect((await mini.session('shots')).title).toBe('Dark screenshots');
    await laptop.sync.run();
    expect((await laptop.ws.arrangement.book())!['s|shots|title']).toEqual([1200, 'Dark screenshots']);
  });

  it('a rename from another computer wins over a title that computer had all along but first stamps after it', async () => {
    const { mini, laptop, at, rename } = await renamedFromTheLaptop();
    at(1100);
    await rename();
    // The Mac mini's first pass since the session was made: it stamps the title as of when the session was made.
    at(1300);
    await mini.sync.run();
    expect((await mini.session('shots')).title).toBe('Dark screenshots');
    expect((await mini.ws.arrangement.book())!['s|shots|title']).toEqual([1100, 'Dark screenshots']);
    // A rename made on the Mac mini after that is found now, and is the later change.
    at(1400);
    await mini.ws.renameSession('shots', 'Light screenshots');
    await mini.sync.run();
    await laptop.sync.run();
    expect((await laptop.ws.arrangement.book())!['s|shots|title']).toEqual([1400, 'Light screenshots']);
  });

  it('pins travel as fields of it: a session, a project by its repository, a group, the order last set', async () => {
    const { service, keys } = await account();
    const mini = await computer(service, keys, MINI, 'shop-mini');
    const laptop = await computer(service, keys, LAPTOP, 'shop-laptop');
    const group = await mini.ws.addGroup('Launch');
    await mini.ws.setPinned('session', 's1', true);
    await mini.ws.setPinned('project', 'shop-mini', true);
    await mini.ws.setPinned('group', group.id, true);
    await both(mini, laptop);
    // Nobody ordered them by hand: by when each was pinned, which in a test may be the same moment.
    expect((await laptop.pins()).sort()).toEqual([`group:${group.id}`, 'project:shop-laptop', 'session:s1']);
    await laptop.ws.setPinOrder([{ kind: 'group', id: group.id }, { kind: 'session', id: 's1' }, { kind: 'project', id: 'shop-laptop' }]);
    await laptop.ws.setPinned('session', 's1', false);
    await both(laptop, mini);
    expect(await mini.pins()).toEqual([`group:${group.id}`, 'project:shop-mini']);
  });

  it('the sidebar’s orders, colours and dismissals are the account’s', async () => {
    const { service, keys } = await account();
    const mini = await computer(service, keys, MINI, 'shop-mini');
    const laptop = await computer(service, keys, LAPTOP, 'shop-laptop');
    await both(mini, laptop);
    const pushed: unknown[] = [];
    laptop.ws.arrangement.onOrders((o) => pushed.push(o));
    await mini.ws.setUiState(JSON.stringify({ sidebar: { order: ['s2', 's1'], projectOrder: ['secret', 'shop-mini'], tagOrder: ['plat-12'], sessionOrder: 'custom' } }));
    mini.colours.set({ ...mini.colours.value(), projects: { 'shop-mini': 'blue', secret: 'pink' } });
    mini.dismissed.set(['github.com/acme/shop/7', 'github.com/acme/secret/8']);
    await both(mini, laptop);
    const sidebar = JSON.parse((await laptop.ws.getUiState())!).sidebar;
    expect([sidebar.order, sidebar.projectOrder, sidebar.tagOrder, sidebar.sessionOrder]).toEqual([['s2', 's1'], ['shop-laptop'], ['plat-12'], 'custom']);
    expect(pushed).toHaveLength(1);
    expect(laptop.colours.value().projects).toEqual({ 'shop-laptop': 'blue', secret: 'pink' });
    expect(laptop.dismissed.value()).toEqual(['github.com/acme/shop/7']);
  });

  it('a window that saves its width keeps the account’s orders; one that dragged sends its own', async () => {
    const ws = new Workspace(memoryPersistence());
    await ws.setUiState(JSON.stringify({ sidebar: { order: ['b', 'a'] } }));
    expect((await ws.arrangement.sidebarToStore({ order: ['a', 'b'], collapsed: [], width: 300 }, false)).order).toEqual(['b', 'a']);
    expect((await ws.arrangement.sidebarToStore({ order: ['a', 'b'], collapsed: [], width: 300 }, true)).order).toEqual(['a', 'b']);
  });

  it('what is kept off stays on its computer, in its place, and nothing of it is sent', async () => {
    const { service, keys } = await account();
    const mini = await computer(service, keys, MINI, 'shop-mini');
    const laptop = await computer(service, keys, LAPTOP, 'shop-laptop');
    await mini.ws.setPinned('session', 'hidden', true);
    await mini.ws.setPinned('group', 'g-secret', true);
    await mini.ws.setPinned('session', 's1', true);
    await both(mini, laptop);
    await mini.sync.run();
    expect(await mini.pins()).toEqual(['session:hidden', 'group:g-secret', 'session:s1']);
    expect((await mini.session('hidden')).groupId).toBe('g-secret');
    expect((await mini.ws.state()).groups.some((g) => g.id === 'g-secret')).toBe(true);
    const sent = JSON.stringify(opened(service, keys));
    for (const word of ['hidden', 'Hidden', 'Plans', 'classified', 'secret', 'pink']) expect(sent).not.toContain(word);
  });

  it('a change made offline is stamped when it was made and sent when the link comes back', async () => {
    const { service, keys } = await account();
    const mini = await computer(service, keys, MINI, 'shop-mini');
    const laptop = await computer(service, keys, LAPTOP, 'shop-laptop');
    await both(mini, laptop);
    laptop.offline(true);
    await laptop.ws.renameSession('s1', 'Offline name');
    await laptop.sync.run(false);
    const stamped = (await laptop.ws.arrangement.book())!['s|s1|title']!;
    expect(stamped[1]).toBe('Offline name');
    // A later rename elsewhere still wins.
    await new Promise((r) => setTimeout(r, 5));
    await mini.ws.renameSession('s1', 'Later name');
    await mini.sync.run();
    laptop.offline(false);
    await both(laptop, mini);
    expect((await laptop.session('s1')).title).toBe('Later name');
  });

  it('a burst of changes is one write, after it settles', async () => {
    vi.useFakeTimers();
    const { service, keys } = await account();
    const mini = await computer(service, keys, MINI, 'shop-mini', { settleMs: 1000 });
    await mini.sync.run();
    const puts = vi.spyOn(service, 'call');
    await mini.ws.tagSession('s1', 'a');
    await mini.ws.tagSession('s1', 'b');
    await mini.ws.addGroup('Burst');
    const writes = () => puts.mock.calls.filter(([, method, path]) => method === 'PUT' && String(path).startsWith('/held/records/')).length;
    expect(writes()).toBe(0);
    await vi.advanceTimersByTimeAsync(1000);
    await mini.sync.settled();
    expect(writes()).toBe(1);
    vi.useRealTimers();
    await until(async () => records(service, keys).length === 1, 'the record is written');
  });

  it('refuses a record from outside the keyring, and one under another computer’s id', async () => {
    const { service, keys } = await account();
    const laptop = await computer(service, keys, LAPTOP, 'shop-laptop');
    const key = keys.ready()!;
    const tag = (label: string) => tagOf(key.idKey, label);
    const put = (writer: Machine, as: Machine) => {
      const id = tag(arrangementLabel(as.id));
      return service.call(writer.id, 'PUT', `/held/records/${encodeURIComponent(id)}`, { generation: key.generation, session: null, project: null, list: tag(ARRANGEMENT_LIST), body: sealRecord(key.adk, 'record', id, key.generation, arrangementRecordOf(as, { 's|s1|title': [Date.now() + 1e6, 'Forged'] })) });
    };
    await put(STRANGER, STRANGER);
    await put(STRANGER, MINI);
    await laptop.sync.run();
    expect((await laptop.session('s1')).title).toBe('s1');
  });

  it('with no account, nothing is read, stamped or written', async () => {
    const service = new FakeHeldService();
    const ws = new Workspace(memoryPersistence());
    await ws.addSession({ id: 's1', title: 's1', agent: 'claude', startedIn: null });
    const calls = vi.spyOn(service, 'call');
    const sync = new ArrangementSync({ source: arrangementSource(ws), api: () => null, key: () => null, keyFor: () => Buffer.alloc(32), desk: () => null, machines: () => [], keptOff: () => [], headsRead: () => true, settleMs: 0 });
    closing.push(() => sync.close());
    await ws.tagSession('s1', 'x');
    await sync.run();
    expect(calls).not.toHaveBeenCalled();
    expect(await ws.arrangement.book()).toBeNull();
  });
});
