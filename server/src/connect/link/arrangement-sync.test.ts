import { projectField, SET_ELSEWHERE } from '../../shared/account-arrangement.ts';
// The account's arrangement across its computers (arrangement-sync.ts, shared/arrangement.ts,
// shared/account-arrangement.ts, arrangement-store.ts) against the fake service: each computer holds its arrangement as
// one sealed record and takes in the others'. Groups, the group a session is in, tags, titles, pins, the sidebar's
// orders, colours and dismissals made on one show on the other; another computer's session is arranged here with
// nothing asked of it; what is kept off stays where it is and nothing of it is sent; a change made offline is sent when
// the link comes back; a burst is one write; a record from outside the keyring is refused; with no account nothing is
// read, stamped or written.
import { feedOf, hideMarks, keepMark } from '@kestrel/navigation';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoryPersistence } from '../../persistence/memory.ts';
import { ARRANGEMENT_LIST, arrangementLabel, arrangementRecordOf, asArrangementRecord, type Fields } from '@kestrel/agent-contract/sidebar';
import { DEFAULT_COLOURS, type ColourSettings } from '@kestrel/navigation';
import type { Machine } from '@kestrel/agent-contract/computers';
import { until } from '../../test-agent.ts';
import { Workspace } from '../../workspace.ts';
import { ARCHIVE_FAILED, ARCHIVE_TAKE_LIMIT_MS, ARCHIVE_TOO_SLOW, type ArchiveCarrier, type ArrangementPart } from '../../arrangement-store.ts';
import { archiveElsewhere } from '../../arrange-elsewhere.ts';
import { agreedOf, ARCHIVE_AGREED_MAX, ARCHIVES_COMPARED, tooManyAgreed, type ArchiveRefusal } from '@kestrel/agent-contract/sidebar';
import { MORE_UNDER_IT } from '@kestrel/navigation';
import { Refused } from '@kestrel/agent-contract/core';
import { openRecord, sealRecord, tagOf } from '../account-key.ts';
import { newIdentity } from '../keys.ts';
import { AccountKeys, type KeysTrust } from './account-keys.ts';
import { arrangementSource, ArrangementSync, RESTORE_RETRIES_MAX, RESTORE_RETRY_MS } from './arrangement-sync.ts';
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
  const later: { ms: number; run: () => void }[] = [];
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
  ws.arrangement.attach({ colours, dismissed, feedHidden: ws.feedHidden });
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
    // No real timer: a test runs what was asked for later by hand.
    later: (ms, run) => {
      const entry = { ms, run };
      later.push(entry);
      return () => void later.splice(later.indexOf(entry), 1);
    },
    ...(opts.clock ? { now: opts.clock } : {}),
  });
  closing.push(() => sync.close());
  const pins = async () => (await ws.pinsState()).pins.map((p) => `${p.kind}:${p.id}`);
  const session = async (id: string) => (await ws.state()).sessions.find((s) => s.id === id)!;
  return { ws, sync, pins, session, colours, dismissed, later, offline: (off: boolean) => (online = !off) };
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

  it('a project renamed or archived on one computer is renamed or archived on every computer that holds it; names each had before stay', async () => {
    const { service, keys } = await account();
    const mini = await computer(service, keys, MINI, 'shop-mini');
    const laptop = await computer(service, keys, LAPTOP, 'shop-laptop');
    // Named apart before either knew the account: each keeps its own.
    await mini.ws.renameProject('shop-mini', 'Mini shop');
    await both(mini, laptop);
    await mini.sync.run();
    const name = async (c: typeof mini, id: string) => (await c.ws.state()).projects.find((p) => p.id === id)?.name;
    expect([await name(mini, 'shop-mini'), await name(laptop, 'shop-laptop')]).toEqual(['Mini shop', 'Shop']);

    await laptop.ws.renameProject('shop-laptop', 'Storefront');
    await both(laptop, mini);
    expect(await name(mini, 'shop-mini')).toBe('Storefront');

    // Archived from a computer that only lists it, as http.ts does for a project held elsewhere.
    await laptop.ws.arrangement.setElsewhere({ [projectField(`account|${REPO}`, 'archived', SET_ELSEWHERE)]: true });
    await both(laptop, mini);
    expect((await mini.ws.state()).archived.projects.map((p) => p.id)).toContain('shop-mini');
    expect((await laptop.ws.state()).archived.projects.map((p) => p.id)).toContain('shop-laptop');
    // Each holder says it has it, once, and then it is settled: nothing new on another pass.
    await both(mini, laptop);
    const before = opened(service, keys);
    await both(mini, laptop);
    expect(opened(service, keys)).toEqual(before);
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

  it('a mixed-owner completion and its exact Undo reach the disconnected owner when it returns', async () => {
    const { service, keys } = await account();
    const mini = await computer(service, keys, MINI, 'shop-mini', { own: 'remote-child' });
    const laptop = await computer(service, keys, LAPTOP, 'shop-laptop', { own: 'local-parent' });
    await laptop.ws.setState('local-parent', 'done');
    await mini.ws.setState('remote-child', 'done');
    await laptop.ws.account.apply({
      heads: [{ machine: MINI, head: { id: 'remote-child', title: 'Remote child', runsOn: MINI.id, agent: 'claude',
        state: 'done', note: '', project: null, repos: [], filing: 'started', branch: null, request: null,
        createdAt: 1, updatedAt: 2, lastActivityAt: 2, messages: 0, chunks: 0, link: { parentId: 'local-parent', kind: 'delegate' } } }],
      gone: [], members: [MINI.id], whole: true, mark: null,
    });
    await both(mini, laptop);
    mini.offline(true);
    const changed = await laptop.ws.setSessionComplete('local-parent', true, undefined, 'finish');
    expect(changed).toEqual(['local-parent', 'remote-child']);
    await laptop.sync.run();
    mini.offline(false);
    await mini.sync.run();
    expect((await mini.session('remote-child')).markedComplete).toBe(true);
    await laptop.ws.setSessionComplete('local-parent', false, changed);
    await laptop.sync.run();
    await mini.sync.run();
    expect((await mini.session('remote-child')).markedComplete).toBeFalsy();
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
    // The rename asked for a pass after the settle time; run it now rather than wait for it.
    laptop.sync.flush();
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

  it('takes the incoming title over local state left by an outgoing account', async () => {
    const { mini, at, rename } = await renamedFromTheLaptop();
    at(1100);
    await rename();
    at(1200);
    await mini.ws.addSession({ id: 'from-old-account', title: 'Local only', agent: 'claude', startedIn: 'shop-mini' });
    await mini.ws.renameSession('shots', 'Title from outgoing account');
    await mini.sync.forget();
    expect(await mini.ws.arrangement.book()).toBeNull();
    await mini.sync.run();
    expect((await mini.session('shots')).title).toBe('Dark screenshots');
    expect((await mini.session('from-old-account')).title).toBe('Local only');
  });

  it('restores this computer’s incoming record before using local defaults at the same stamp', async () => {
    const { service, keys } = await account();
    const mini = await computer(service, keys, MINI, 'shop-mini');
    const key = keys.ready()!;
    const id = tagOf(key.idKey, arrangementLabel(MINI.id));
    const list = tagOf(key.idKey, ARRANGEMENT_LIST);
    await service.call(MINI.id, 'PUT', `/held/records/${encodeURIComponent(id)}`, {
      generation: key.generation, session: null, project: null, list,
      body: sealRecord(key.adk, 'record', id, key.generation, arrangementRecordOf(MINI, { 's|s1|title': [1, 'Earlier account title'] })),
    });
    await mini.sync.forget();
    await mini.sync.run();
    expect((await mini.session('s1')).title).toBe('Earlier account title');
  });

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

  it('a post hidden on one computer is hidden on the other, shown again there too, and dropped where its session runs once it is over', async () => {
    const { service, keys } = await account();
    const mini = await computer(service, keys, MINI, 'shop-mini', { own: 'mine' });
    const laptop = await computer(service, keys, LAPTOP, 'shop-laptop');
    await mini.ws.setState('mine', 'done');
    await mini.ws.setState('hidden', 'done');
    await mini.ws.seen.markUnread(['mine', 'hidden']);
    await both(mini, laptop);
    const pushed: unknown[] = [];
    laptop.ws.feedHidden.onShown((h) => pushed.push(h));
    const marks = async (id: string) => feedOf({ sessions: [await mini.session(id)], seen: {}, attention: new Map(), links: [], workstreams: [] }).results.flatMap(hideMarks);
    const mine = await marks('mine');
    await mini.ws.feedHidden.set([...mine, ...(await marks('hidden'))], true);
    await both(mini, laptop);
    expect(await laptop.ws.feedHidden.view()).toEqual({ [mine[0]!.id]: mine[0]!.rev });
    expect(pushed).toHaveLength(1);
    expect(Object.keys(await mini.ws.feedHidden.view())).toHaveLength(2);

    // Shown again from the computer that does not run it.
    await laptop.ws.feedHidden.set(mine, false);
    await both(laptop, mini);
    expect(Object.keys(await mini.ws.feedHidden.view())).toEqual(['hidden|result']);

    // Hidden from there, and over once its session is at work again: the computer that runs it drops the mark for both.
    await laptop.ws.feedHidden.set(mine, true);
    await both(laptop, mini);
    expect(Object.keys(await mini.ws.feedHidden.view())).toHaveLength(2);
    await mini.ws.setState('mine', 'running');
    await both(mini, laptop);
    expect(await laptop.ws.feedHidden.view()).toEqual({});
  });

  it('a next step read in Feed on the computer that does not run it is kept on both, but for a project kept off, until its session is gone', async () => {
    const { service, keys } = await account();
    const mini = await computer(service, keys, MINI, 'shop-mini', { own: 'mine' });
    const laptop = await computer(service, keys, LAPTOP, 'shop-laptop');
    await both(mini, laptop);
    const mark = keepMark('mine', 'n1');
    await laptop.ws.feedHidden.set([mark], true);
    await mini.ws.feedHidden.set([keepMark('hidden', 'n1')], true);
    await both(laptop, mini);
    expect(await mini.ws.feedHidden.view()).toEqual({ [mark.id]: mark.rev, 'hidden|kept': keepMark('hidden', 'n1').rev });
    expect(await laptop.ws.feedHidden.view()).toEqual({ [mark.id]: mark.rev });
    await mini.ws.deleteSession('mine');
    expect(Object.keys(await mini.ws.feedHidden.view())).toEqual(['hidden|kept']);
    await both(mini, laptop);
    expect(await laptop.ws.feedHidden.view()).toEqual({});
  });

  it('syncs independently changed sidebar pins and keeps them through a stale window save', async () => {
    const { service, keys } = await account();
    const mini = await computer(service, keys, MINI, 'shop-mini');
    const laptop = await computer(service, keys, LAPTOP, 'shop-laptop');
    await mini.ws.setUiState(JSON.stringify({ sidebar: { collapsed: ['menu-unpinned:updates'] } }));
    await both(mini, laptop);
    expect((await laptop.ws.arrangement.orders()).menuHidden).toEqual({ updates: true });

    await mini.ws.arrangement.setOrders(({ menuHidden }) => ({ menuHidden: { ...menuHidden, updates: false } }));
    await laptop.ws.arrangement.setOrders(({ menuHidden }) => ({ menuHidden: { ...menuHidden, jobs: true } }));
    await both(mini, laptop);
    await laptop.ws.saveWindowState({ tabs: null, remembered: null, sidebar: { order: [], collapsed: [], menuHidden: { updates: true }, width: 300 } }, true);
    expect((await mini.ws.arrangement.orders()).menuHidden).toEqual({ updates: false, jobs: true });
    expect((await laptop.ws.arrangement.orders()).menuHidden).toEqual({ updates: false, jobs: true });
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
    // settled() waits out a debounce too, and the fake timers stand still: what settles after the write is flushed.
    mini.sync.flush();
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
    const put = (writer: Machine, under: Machine, says: Machine) => {
      const id = tag(arrangementLabel(under.id));
      return service.call(writer.id, 'PUT', `/held/records/${encodeURIComponent(id)}`, { generation: key.generation, session: null, project: null, list: tag(ARRANGEMENT_LIST), body: sealRecord(key.adk, 'record', id, key.generation, arrangementRecordOf(says, { 's|s1|title': [Date.now() + 1e6, 'Forged'] })) });
    };
    await put(STRANGER, STRANGER, STRANGER);
    await put(MINI, STRANGER, STRANGER);
    await put(MINI, MINI, STRANGER);
    await put(MINI, MINI, LAPTOP);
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

// A session's archive is a field of the arrangement (issue 123). The Mac mini runs `top`, with `child` delegated under
// it; the laptop archives and restores them with nothing asked of the Mac mini (`archiveElsewhere`), and the Mac mini
// carries it out when it next reads the account, as the user's own archive would, or sets it back with the reason. One
// clock for both computers, every pass run by hand, no timer.
describe('a session’s archive, across the account (issue 123)', () => {
  const FIELD = 's|top|archived';

  /** The runtime's archive as `SessionRuntime.archiveSession` does it: the plan (refused while one is working), each archive script, the write. */
  function carrier(ws: Workspace, script: { fails: string | null; throws?: Error; restoreFails?: boolean } = { fails: null }): ArchiveCarrier {
    return {
      async archive(id, agreed) {
        if (script.throws) throw script.throws;
        const { ids } = await ws.archivePlan(id);
        if (agreed && ids.some((each) => !agreed.includes(each))) throw new Refused(MORE_UNDER_IT);
        if (script.fails) return { reason: script.fails };
        await ws.setArchived('session', id, true, { only: ids });
        return null;
      },
      async restore(id) {
        if (script.restoreFails) throw new Error('disk full');
        await ws.setArchived('session', id, false);
      },
    };
  }

  async function setUp() {
    let t = 1000;
    const clock = () => t;
    const { service, keys } = await account();
    const mini = await computer(service, keys, MINI, 'shop-mini', { own: 'top', clock });
    const laptop = await computer(service, keys, LAPTOP, 'shop-laptop', { own: 'lap', clock });
    await mini.ws.setState('top', 'done');
    const delegated = async () => {
      const { children } = await mini.ws.delegate('top', [{ projectId: 'shop-mini', brief: 'Child' }]);
      await mini.ws.setState(children[0]!.id, 'done');
      return children[0]!.id;
    };
    const child = await delegated();
    const script: { fails: string | null; throws?: Error; restoreFails?: boolean } = { fails: null };
    mini.ws.arrangement.attachArchives(carrier(mini.ws, script));
    const refusals: ArchiveRefusal[] = [];
    mini.ws.arrangement.onArchiveRefused((list) => refusals.push(...list));
    t = 2000;
    await both(mini, laptop);
    const at = (ms: number) => void (t = ms);
    /** Archives or restores from the laptop, the Mac mini away, and the laptop's pass sends it. */
    const fromLaptop = async (id: string, on: boolean) => {
      mini.offline(true);
      await archiveElsewhere(laptop.ws, id, on);
      await laptop.sync.run();
      mini.offline(false);
    };
    const archived = async () => (await mini.ws.state()).archived.sessions.map((s) => s.id).sort();
    const field = async (c: { ws: Workspace }, key = FIELD) => (await c.ws.arrangement.book())?.[key];
    return { service, keys, mini, laptop, child, delegated, script, refusals, at, fromLaptop, archived, field };
  }

  it('archived from the laptop while the Mac mini is away: it reads the account and archives it there, with the sessions under it', async () => {
    const { mini, laptop, child, at, fromLaptop, archived, field } = await setUp();
    at(3000);
    await fromLaptop('top', true);
    expect(await archived()).toEqual([]);
    at(4000);
    await mini.sync.run();
    expect(await archived()).toEqual([child, 'top'].sort());
    expect((await mini.ws.archivedWith()).get(child)).toBe('top');
    // What it did is what the account said: nothing new is stamped, and the field is the laptop's.
    expect(await field(mini)).toEqual([3000, true]);
    at(5000);
    await mini.sync.run();
    await laptop.sync.run();
    expect(await field(mini)).toEqual([3000, true]);
    expect(await field(laptop)).toEqual([3000, true]);
  });

  it('restored from the laptop before the Mac mini woke: nothing is archived there', async () => {
    const { mini, at, fromLaptop, archived, field } = await setUp();
    at(3000);
    await fromLaptop('top', true);
    at(3500);
    await fromLaptop('top', false);
    at(4000);
    await mini.sync.run();
    expect(await archived()).toEqual([]);
    expect(await field(mini)).toEqual([3500, null]);
  });

  it('restored from the laptop after: the Mac mini restores it with exactly what its archive took', async () => {
    const { mini, child, at, fromLaptop, archived, field } = await setUp();
    at(2500);
    await mini.ws.setArchived('session', 'top', true);
    await mini.sync.run();
    expect(await archived()).toEqual([child, 'top'].sort());
    expect(await field(mini)).toEqual([2500, true]);
    at(3000);
    await fromLaptop('top', false);
    at(4000);
    await mini.sync.run();
    expect(await archived()).toEqual([]);
  });

  it('a session under it still working: the Mac mini refuses, and the field is set back everywhere with the reason and the computer', async () => {
    const { mini, laptop, child, at, fromLaptop, archived, field, refusals } = await setUp();
    await mini.ws.setState(child, 'running');
    at(3000);
    await fromLaptop('top', true);
    at(4000);
    await mini.sync.run();
    expect(await archived()).toEqual([]);
    const back = { refused: '"Child" is still working. Stop it before archiving.', by: MINI.name };
    expect(await field(mini)).toEqual([4000, back]);
    expect(refusals).toEqual([{ sessionId: 'top', title: 'top', reason: back.refused, by: MINI.name, at: 4000 }]);
    await laptop.sync.run();
    expect(await field(laptop)).toEqual([4000, back]);
    // Never stamped again by a later pass of the Mac mini.
    at(6000);
    await mini.sync.run();
    await mini.sync.run(false);
    expect(await field(mini)).toEqual([4000, back]);
    expect(refusals).toHaveLength(1);
    // The later stamp wins: archived again from the laptop once it has finished, it is archived.
    await mini.ws.setState(child, 'done');
    at(7000);
    await fromLaptop('top', true);
    at(8000);
    await mini.sync.run();
    expect(await archived()).toEqual([child, 'top'].sort());
  });

  it('a failing archive script is a refusal: nothing is archived, and the field is set back with what failed', async () => {
    const { mini, at, fromLaptop, archived, field, script } = await setUp();
    script.fails = 'The archive script failed (exit 1). The session was not archived.';
    at(3000);
    await fromLaptop('top', true);
    at(4000);
    await mini.sync.run();
    expect(await archived()).toEqual([]);
    expect(await field(mini)).toEqual([4000, { refused: script.fails, by: MINI.name }]);
  });

  it('an unexpected failure is set back with a plain reason, never half taken', async () => {
    const { mini, at, fromLaptop, archived, field, script } = await setUp();
    script.throws = new Error('disk I/O error at /some/path');
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    at(3000);
    await fromLaptop('top', true);
    at(4000);
    await mini.sync.run();
    expect(await archived()).toEqual([]);
    expect(await field(mini)).toEqual([4000, { refused: ARCHIVE_FAILED, by: MINI.name }]);
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });

  it('an archive that does not finish never holds the pass: past the limit it is set back, and if it finishes later that is the later change', async () => {
    const { mini, laptop, child, at, fromLaptop, archived, field } = await setUp();
    // The archive scripts hang; the limit is this test's own wait, fired by hand.
    let finish = () => undefined as void;
    const hanging = new Promise<void>((resolve) => (finish = resolve));
    let asked = (_ms: number) => undefined as void;
    const timerAsked = new Promise<number>((resolve) => (asked = resolve));
    let fire = () => undefined as void;
    let running: Promise<null> = Promise.resolve(null);
    mini.ws.arrangement.attachArchives(
      {
        archive(id) {
          running = (async () => {
            const { ids } = await mini.ws.archivePlan(id);
            await hanging;
            await mini.ws.setArchived('session', id, true, { only: ids });
            return null;
          })();
          return running;
        },
        restore: (id) => mini.ws.setArchived('session', id, false),
      },
      { timer: (ms) => (asked(ms), { done: new Promise<void>((resolve) => (fire = resolve)), cancel: () => undefined }) },
    );
    at(3000);
    await fromLaptop('top', true);
    at(4000);
    const pass = mini.sync.run();
    expect(await timerAsked).toBe(ARCHIVE_TAKE_LIMIT_MS);
    at(4000 + ARCHIVE_TAKE_LIMIT_MS);
    fire();
    await pass;
    expect(await archived()).toEqual([]);
    expect(await field(mini)).toEqual([4000 + ARCHIVE_TAKE_LIMIT_MS, { refused: ARCHIVE_TOO_SLOW, by: MINI.name }]);
    // It finishes after all: archived here, and the next comparison stamps it as the later change.
    finish();
    await running;
    at(9_000_000);
    await mini.sync.run();
    await laptop.sync.run();
    expect(await archived()).toEqual([child, 'top'].sort());
    expect(await field(laptop)).toEqual([9_000_000, true]);
  });

  it('the Mac mini’s own archive after an earlier Restore from the laptop is the later change, and wins', async () => {
    const { mini, laptop, at, fromLaptop, field } = await setUp();
    at(3000);
    await fromLaptop('top', false);
    await mini.sync.run();
    at(5000);
    await mini.ws.setArchived('session', 'top', true);
    await mini.sync.run();
    await laptop.sync.run();
    expect(await field(mini)).toEqual([5000, true]);
    expect(await field(laptop)).toEqual([5000, true]);
  });

  it('a child that joined under it since goes along when it is idle', async () => {
    const { mini, child, delegated, at, fromLaptop, archived } = await setUp();
    at(3000);
    await fromLaptop('top', true);
    const joined = await delegated();
    at(4000);
    await mini.sync.run();
    expect(await archived()).toEqual([child, joined, 'top'].sort());
  });

  it('a child that joined under it since and is working refuses the whole archive, set back', async () => {
    const { mini, delegated, at, fromLaptop, archived, field } = await setUp();
    at(3000);
    await fromLaptop('top', true);
    const joined = await delegated();
    await mini.ws.setState(joined, 'running');
    at(4000);
    await mini.sync.run();
    expect(await archived()).toEqual([]);
    expect((await field(mini))?.[1]).toMatchObject({ by: MINI.name });
  });

  it('a child archived on its own stays archived when the top is restored', async () => {
    const { mini, child, at, fromLaptop, archived } = await setUp();
    at(2500);
    await mini.ws.setArchived('session', child, true, { only: [child] });
    await mini.sync.run();
    at(3000);
    await fromLaptop('top', true);
    at(4000);
    await mini.sync.run();
    expect(await archived()).toEqual([child, 'top'].sort());
    at(5000);
    await fromLaptop('top', false);
    at(6000);
    await mini.sync.run();
    expect(await archived()).toEqual([child]);
  });

  it('one under it restored alone from the laptop after the top was archived there: the Mac mini archives the top and keeps that one in sight', async () => {
    const { mini, child, at, fromLaptop, archived } = await setUp();
    at(3000);
    await fromLaptop('top', true);
    at(3500);
    await fromLaptop(child, false);
    at(4000);
    await mini.sync.run();
    expect(await archived()).toEqual(['top']);
  });

  it('an agent’s archive is for the sessions it was agreed for: one more under it there refuses it, set back; exactly those archives, and is not stamped again', async () => {
    const { mini, laptop, child, refusals, at, archived, field } = await setUp();
    at(3000);
    mini.offline(true);
    await archiveElsewhere(laptop.ws, 'top', true, ['top']);
    await laptop.sync.run();
    mini.offline(false);
    at(4000);
    await mini.sync.run();
    expect(await archived()).toEqual([]);
    expect(await field(mini)).toEqual([4000, { refused: MORE_UNDER_IT, by: 'Mac mini' }]);
    expect(refusals.map((r) => r.reason)).toEqual([MORE_UNDER_IT]);
    at(5000);
    mini.offline(true);
    await laptop.sync.run();
    await archiveElsewhere(laptop.ws, 'top', true, ['top', child]);
    await laptop.sync.run();
    mini.offline(false);
    at(6000);
    await mini.sync.run();
    expect(await archived()).toEqual([child, 'top'].sort());
    at(7000);
    await mini.sync.run();
    expect(await field(mini)).toEqual([5000, { agreed: ['top', child] }]);
  });

  it('an archive agreed for as many sessions as the limit is sent whole; one over it is refused with the limit and the count, and nothing is set', async () => {
    const { laptop, field } = await setUp();
    const ids = (n: number) => ['top', ...Array.from({ length: n - 1 }, (_, i) => `under-${i}`)];
    await expect(archiveElsewhere(laptop.ws, 'top', true, ids(ARCHIVE_AGREED_MAX + 1))).rejects.toThrow(tooManyAgreed(ARCHIVE_AGREED_MAX + 1));
    expect(await field(laptop)).toBeUndefined();
    await archiveElsewhere(laptop.ws, 'top', true, ids(ARCHIVE_AGREED_MAX));
    expect(agreedOf((await field(laptop))![1])).toEqual(ids(ARCHIVE_AGREED_MAX));
  });

  it('two archives waiting, of a session and of one under it: restoring the top afterwards leaves the one under it archived, its own field kept', async () => {
    const { mini, child, at, fromLaptop, archived, field } = await setUp();
    at(3000);
    await fromLaptop('top', true);
    at(3100);
    await fromLaptop(child, true);
    at(4000);
    await mini.sync.run();
    expect(await archived()).toEqual([child, 'top'].sort());
    expect((await mini.ws.archivedWith()).has(child)).toBe(false);
    at(5000);
    await fromLaptop('top', false);
    at(6000);
    await mini.sync.run();
    expect(await archived()).toEqual([child]);
    at(7000);
    await mini.sync.run();
    expect(await field(mini, `s|${child}|archived`)).toEqual([3100, true]);
  });

  it('a computer that archived a session before it took the account’s archives does not beat a Restore set meanwhile', async () => {
    const { mini, at, fromLaptop, archived, field, script } = await setUp();
    // As it was before the update: it carries nothing out, and its book has the session's fields but no archive of it.
    mini.ws.arrangement.attachArchives(null);
    const { [ARCHIVES_COMPARED]: _mark, ...before } = (await mini.ws.arrangement.book())!;
    await mini.ws.arrangement.saveBook(before);
    at(2500);
    await mini.ws.setArchived('session', 'top', true);
    await mini.sync.run();
    expect(await field(mini)).toBeUndefined();
    at(3000);
    await fromLaptop('top', false);
    // Updated, it compares its archives for the first time, after the Restore was set.
    at(4000);
    mini.ws.arrangement.attachArchives(carrier(mini.ws, script));
    await mini.sync.run();
    expect(await archived()).toEqual([]);
    expect(await field(mini)).toEqual([3000, null]);
  });

  it('a restore that could not be written is not answered with an archive: it stays the account’s and is done on the next pass', async () => {
    const { mini, laptop, child, script, at, fromLaptop, archived, field } = await setUp();
    at(2500);
    await mini.ws.setArchived('session', 'top', true);
    await mini.sync.run();
    at(3000);
    await fromLaptop('top', false);
    script.restoreFails = true;
    at(4000);
    await mini.sync.run();
    expect(await archived()).toEqual([child, 'top'].sort());
    expect(await field(mini)).toEqual([2500, true]);
    at(4500);
    await laptop.sync.run();
    expect(await field(laptop)).toEqual([3000, null]);
    // Nothing else prompts a pass on an idle computer: it asked to be run again, once, after the retry wait.
    expect(mini.later.map((l) => l.ms)).toEqual([RESTORE_RETRY_MS]);
    script.restoreFails = false;
    at(5000);
    mini.later.shift()!.run();
    await mini.sync.idle();
    expect(await archived()).toEqual([]);
    expect(await field(mini)).toEqual([3000, null]);
    expect(mini.later).toEqual([]);
  });

  it('a restore still owed is tried a bounded number of times in a row, and stays owed while the account cannot be read', async () => {
    const { mini, child, script, at, fromLaptop, archived } = await setUp();
    at(2500);
    await mini.ws.setArchived('session', 'top', true);
    await mini.sync.run();
    at(3000);
    await fromLaptop('top', false);
    script.restoreFails = true;
    at(4000);
    await mini.sync.run();
    for (let i = 1; i < RESTORE_RETRIES_MAX; i++) {
      expect(mini.later).toHaveLength(1);
      mini.later.shift()!.run();
      await mini.sync.idle();
    }
    // Used up: it waits for the next reading of the account, where it is still owed.
    expect(mini.later).toHaveLength(1);
    mini.later.shift()!.run();
    await mini.sync.idle();
    expect(mini.later).toEqual([]);
    expect(await archived()).toEqual([child, 'top'].sort());
    script.restoreFails = false;
    await mini.sync.run();
    expect(await archived()).toEqual([]);
  });

  it('a session kept off has no field, and is never archived by the account', async () => {
    const { service, keys, mini, at } = await setUp();
    at(3000);
    await mini.ws.setState('hidden', 'done');
    await mini.ws.seen.markUnread(['mine', 'hidden']);
    await mini.ws.setArchived('session', 'hidden', true);
    await mini.sync.run();
    expect(JSON.stringify(opened(service, keys))).not.toContain('hidden');
    expect((await mini.ws.arrangement.book())?.['s|hidden|archived']).toBeUndefined();
  });

  it('with no runtime attached nothing is carried out and nothing set back: the field is left as the account has it', async () => {
    const { mini, laptop, at, archived } = await setUp();
    at(3000);
    await archiveElsewhere(mini.ws, 'lap', true);
    await mini.sync.run();
    at(4000);
    await laptop.sync.run();
    at(5000);
    await laptop.sync.run();
    expect((await laptop.ws.state()).archived.sessions.map((s) => s.id)).toEqual([]);
    expect((await laptop.ws.arrangement.book())?.['s|lap|archived']).toEqual([3000, true]);
    expect(await archived()).toEqual([]);
  });

  it('with no account nothing is stamped, archived or set back', async () => {
    const ws = new Workspace(memoryPersistence());
    await ws.addSession({ id: 's1', title: 's1', agent: 'claude', startedIn: null });
    await ws.setState('s1', 'done');
    ws.arrangement.attachArchives(carrier(ws));
    const sync = new ArrangementSync({ source: arrangementSource(ws), api: () => null, key: () => null, keyFor: () => Buffer.alloc(32), desk: () => null, machines: () => [], keptOff: () => [], headsRead: () => true, settleMs: 0 });
    closing.push(() => sync.close());
    await ws.setArchived('session', 's1', true);
    await sync.run();
    expect(await ws.arrangement.book()).toBeNull();
  });
});
