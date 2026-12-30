// The view a window is sent (account-view.ts, Workspace.view): this computer's sessions with the other
// computers' beside them, filed as their own machine filed them, under this computer's project of the
// same repository; `state()` never holds them; and the HTTP routes read a remote session and refuse to
// act on it, naming its machine.
import { MORE_UNDER_IT } from '@kestrel/navigation';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, test } from 'vitest';
import { awayProjectId, withRemote } from './account-view.ts';
import { parseScope, scopeKey } from '@kestrel/agent-contract/core';
import { createKestrelServer, type KestrelServer } from './http.ts';
import { memoryPersistence } from './persistence/memory.ts';
import { sqlitePersistence } from './persistence/sqlite.ts';
import type { AccountProject } from '@kestrel/agent-contract/connect';
import type { AccountHead } from '@kestrel/agent-contract/computers';
import { Workspace } from './workspace.ts';

const MINI = { id: 'mini-1', name: 'Mac mini' };
const head = (id: string, over: Partial<AccountHead> = {}): AccountHead => ({ id, runsOn: MINI.id, title: id.toUpperCase(), agent: 'claude', state: 'done', note: '', project: { id: 'p-there', name: 'Shop' }, repos: ['example.test/acme/shop'], filing: 'started', branch: 'kestrel/x', request: null, createdAt: 1, updatedAt: 2, lastActivityAt: 2, messages: 2, chunks: 1, ...over });

test('a retry after reopening SQLite returns the original mixed-owner receipt', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'kestrel-completion-')), 'sessions.db');
  const db = sqlitePersistence(path);
  const ws = new Workspace(db);
  await ws.addSession({ id: 'own', title: 'Parent', agent: 'claude', startedIn: null });
  await ws.setState('own', 'done');
  const heads = [head('far', { link: { parentId: 'own', kind: 'delegate' } }), head('earlier', { link: { parentId: 'far', kind: 'delegate' } })];
  await ws.account.apply({ heads: heads.map(head => ({ machine: MINI, head })), gone: [], members: [MINI.id], whole: true, mark: null });
  await ws.setSessionComplete('earlier', true);
  const write = db.transaction.bind(db);
  db.transaction = run => write(tx => run({
    ...tx,
    putSetting: (key, value) => {
      if (key === 'arrangement') throw new Error('Injected account write failure');
      return tx.putSetting(key, value);
    },
  }));
  await expect(ws.setSessionComplete('own', true, undefined, 'gesture')).rejects.toThrow('Injected account write failure');
  expect((await db.getSession('own'))?.markedComplete).toBeFalsy();
  expect((await ws.arrangement.book())?.['s|far|complete']).toBeUndefined();
  db.transaction = write;
  expect(await ws.setSessionComplete('own', true, undefined, 'gesture')).toEqual(['own', 'far']);
  await db.close();

  const reopened = sqlitePersistence(path);
  try {
    const again = new Workspace(reopened);
    const receipt = await again.setSessionComplete('own', true, undefined, 'gesture');
    expect(receipt).toEqual(['own', 'far']);
    await again.setSessionComplete('own', false, receipt);
    expect((await again.view()).sessions.filter(s => s.markedComplete).map(s => s.id)).toEqual(['earlier']);
  } finally {
    await reopened.close();
  }
});

describe.each([
  ['sqlite', () => sqlitePersistence(':memory:')],
  ['memory', () => memoryPersistence()],
])('the view a window is sent, on %s', (_name, makeDb) => {
  async function desk() {
    const ws = new Workspace(makeDb());
    await ws.addProject({ id: 'shop', name: 'Shop here', path: '/repos/shop', isGit: true });
    await ws.addSession({ id: 'own', title: 'Own', agent: 'claude', startedIn: 'shop' });
    const take = (heads: AccountHead[]) => ws.account.apply({ heads: heads.map((h) => ({ machine: MINI, head: h })), gone: [], members: [MINI.id], whole: true, mark: null });
    return { ws, take };
  }

  test('with no other computer it is the state itself', async () => {
    const { ws } = await desk();
    expect(await ws.view()).toBe(await ws.state());
  });

  test('another computer’s sessions are in the view with where they run, and never in the state', async () => {
    const { ws, take } = await desk();
    await take([head('r1', { state: 'running' })]);

    const view = await ws.view();
    expect(view.sessions.map((s) => [s.id, s.runsOn])).toEqual([['own', undefined], ['r1', MINI.id]]);
    expect(view.machines).toEqual([MINI]);
    expect(view.trees.ungrouped!.map((n) => n.sessionId)).toEqual(['own', 'r1']);
    expect((await ws.state()).sessions.map((s) => s.id)).toEqual(['own']);
    expect((await ws.state()).machines).toBeUndefined();
    // This computer's own session is the same object in both: an unchanged row is not redrawn.
    expect(view.sessions[0]).toBe((await ws.state()).sessions[0]);
  });

  test('completing a tree includes descendants on another computer, and reopening one leaves the others complete', async () => {
    const { ws, take } = await desk();
    await ws.setState('own', 'done', 'Finished');
    await take([head('r1', { state: 'attention', link: { parentId: 'own', kind: 'delegate' } }), head('r2', { link: { parentId: 'r1', kind: 'delegate' } })]);
    await expect(ws.setSessionComplete('own', true)).rejects.toThrow('Wait for the turn in “R1”');
    expect((await ws.view()).sessions.some((s) => s.markedComplete)).toBe(false);
    await take([head('r1', { link: { parentId: 'own', kind: 'delegate' } }), head('r2', { link: { parentId: 'r1', kind: 'delegate' } })]);
    await ws.setSessionComplete('r2', true);
    const changed = await ws.setSessionComplete('own', true);
    expect(changed.sort()).toEqual(['own', 'r1']);
    const completed = async () => (await ws.view()).sessions.filter(s => s.markedComplete).map(s => s.id).sort();
    expect(await completed()).toEqual(['own', 'r1', 'r2']);
    await ws.setSessionComplete('r1', false);
    expect(await completed()).toEqual(['own', 'r2']);
    await ws.setSessionComplete('own', false, changed);
    expect(await completed()).toEqual(['r2']);
  });

  test('concurrent account archive receipts cover only the visible subtree once', async () => {
    const { ws, take } = await desk();
    await take([head('r'), head('child', { link: { parentId: 'r', kind: 'delegate' } }), head('prior', { archived: true, link: { parentId: 'r', kind: 'delegate' } })]);
    const receipts = await Promise.all([ws.archiveAccountMember('r'), ws.archiveAccountMember('r')]);
    expect(receipts.flatMap(r => r.changed).sort()).toEqual(['child', 'r']);
    expect((await ws.arrangement.book())?.['s|r|archived']?.[1]).toBe(true);
    await ws.arrangement.setElsewhere({ 's|r|archived': null });
    expect((await ws.view()).archived.sessions.map(s => s.id)).toEqual(['prior']);
  });

  test('an account archive told of some sessions is refused when it would take another, and keeps the list for the computer that holds them', async () => {
    const { ws, take } = await desk();
    const child = (id: string) => head(id, { link: { parentId: 'r', kind: 'delegate' } });
    await take([head('r'), child('told'), child('late')]);
    await expect(ws.archiveAccountMember('r', ['r', 'told'])).rejects.toThrow(MORE_UNDER_IT);
    expect((await ws.arrangement.book())?.['s|r|archived']).toBeUndefined();
    const { changed } = await ws.archiveAccountMember('r', ['r', 'told', 'late']);
    expect(changed.sort()).toEqual(['late', 'r', 'told']);
    expect((await ws.arrangement.book())?.['s|r|archived']?.[1]).toEqual({ agreed: ['r', 'told', 'late'] });
  });

  test('the plan of an account archive reaches past a session out of sight with its group, and the archive agreed to it is taken', async () => {
    const { ws, take } = await desk();
    const under = (parentId: string) => ({ link: { parentId, kind: 'delegate' as const } });
    await take([head('r'), head('middle', { ...under('r'), archived: true, archivedWithContainer: true }), head('leaf', under('middle'))]);
    expect((await ws.view()).links).toEqual([]);
    const plans = await ws.archivePlans(['r', 'leaf', 'own']);
    expect(plans).toEqual({ r: ['r', 'leaf'], leaf: ['leaf'], own: ['own'] });
    expect((await ws.view()).sessions.map((s) => s.id)).toEqual(['own', 'r', 'leaf']);
    expect((await ws.archiveAccountMember('r', plans.r)).changed).toEqual(['r', 'leaf']);
    expect((await ws.view()).sessions.map((s) => s.id)).toEqual(['own']);
  });

  test('the view is computed once per change, and again when the replica changes', async () => {
    const { ws, take } = await desk();
    await take([head('r1')]);
    const first = await ws.view();
    expect(await ws.view()).toBe(first);
    await take([head('r1'), head('r2')]);
    expect((await ws.view()).sessions.map((s) => s.id)).toEqual(['own', 'r1', 'r2']);
  });

  test('a session another computer runs can be pinned, reordered and unpinned here (issue 76)', async () => {
    const { ws, take } = await desk();
    await take([head('r1'), head('r2')]);
    await ws.setPinned('session', 'r1', true);
    await ws.setPinned('session', 'own', true);
    expect((await ws.view()).pins.map((p) => p.id)).toEqual(['r1', 'own']);
    // The state holds this computer's own sessions only, so only its own pins are in sight there.
    expect((await ws.state()).pins.map((p) => p.id)).toEqual(['own']);
    await ws.setPinOrder([{ kind: 'session', id: 'own' }, { kind: 'session', id: 'r1' }]);
    expect((await ws.view()).pins.map((p) => p.id)).toEqual(['own', 'r1']);
    await ws.setPinned('session', 'r1', false);
    expect((await ws.view()).pins.map((p) => p.id)).toEqual(['own']);
  });

  test('unpinning a lead unpins every session under it on other computers, also through one that is out of sight', async () => {
    const { ws, take } = await desk();
    const under = (parentId: string) => ({ link: { parentId, kind: 'delegate' as const } });
    const archived = { archived: true, archivedWithContainer: true } as const;
    await take([
      head('part', under('own')), head('review', under('part')),
      // Archived there with its group: the window is sent no link through it.
      head('middle', { ...under('own'), ...archived }), head('leaf', under('middle')),
      // As its computer says it: the link is not drawn there, only who started it.
      head('merged', { archived: true, hiddenParent: 'own' }), head('late', { hiddenParent: 'merged' }),
      head('other'),
    ]);
    const all = ['own', 'part', 'review', 'leaf', 'late', 'other'];
    for (const id of all) await ws.setPinned('session', id, true);
    expect((await ws.view()).pins.map((p) => p.id)).toEqual(all);
    await ws.setPinned('session', 'own', false);
    expect((await ws.pinsState()).pins.map((p) => p.id)).toEqual(['other']);
    expect(Object.keys((await ws.pinsState()).unpinned).sort()).toEqual(['late', 'leaf', 'own', 'part', 'review'].map((id) => `session:${id}`));
  });

  test('unpinning a lead unpins the parts of a workstream a part of it leads on its own computer', async () => {
    const { ws, take } = await desk();
    const workstream = { id: 'w-there', name: 'Piece', objective: '', createdAt: 1, sessionIds: ['part', 'joined'], status: 'active' as const, archivedAt: 5 };
    await take([head('part', { link: { parentId: 'own', kind: 'delegate' }, workstream }), head('joined', { workstream })]);
    for (const id of ['own', 'joined']) await ws.setPinned('session', id, true);
    await ws.setPinned('session', 'own', false);
    expect((await ws.view()).pins).toEqual([]);
  });

  test('a session folded elsewhere since is not unpinned with the parent its older head names', async () => {
    const { ws, take } = await desk();
    await take([head('r1', { link: { parentId: 'own', kind: 'delegate', foldId: 'f1' } })]);
    for (const id of ['own', 'r1']) await ws.setPinned('session', id, true);
    await ws.setPinned('session', 'own', false);
    expect((await ws.view()).pins.map((p) => p.id)).toEqual(['r1']);
  });

  test('a pinned session gone from the replica is out of sight, and one no computer has is refused', async () => {
    const { ws, take } = await desk();
    await take([head('r1')]);
    await ws.setPinned('session', 'r1', true);
    await take([]);
    expect((await ws.view()).pins).toEqual([]);
    await expect(ws.setPinned('session', 'nowhere', true)).rejects.toThrow(/No such session/);
  });

  test('a remote session can be marked seen here', async () => {
    const { ws, take } = await desk();
    await take([head('r1')]);
    expect(Object.keys(await ws.seen.mark(['r1']))).toContain('r1');
  });
});

describe('putting remote sessions beside this computer’s own', () => {
  const state = async () => {
    const ws = new Workspace(memoryPersistence());
    await ws.addProject({ id: 'shop', name: 'Shop here', path: '/repos/shop', isGit: true });
    await ws.addProject({ id: 'docs', name: 'Docs', path: '/repos/docs', isGit: true });
    await ws.addSession({ id: 'own', title: 'Own', agent: 'claude', startedIn: 'shop' });
    return ws.state();
  };
  const keys = new Map([['shop', ['example.test/acme/shop']], ['docs', ['example.test/acme/docs']]]);

  test('a session is listed under this computer’s project of the same repository, filed as its machine filed it', async () => {
    const view = withRemote(await state(), [head('r1', { filing: 'landed' }), head('r2', { filing: 'pending' })], [MINI], keys);
    const [r1, r2] = view.sessions.slice(1);
    expect(r1).toMatchObject({ startedIn: 'shop', landedIn: 'shop', filing: { projectId: 'shop', status: 'landed' }, worktreePath: null, branch: 'kestrel/x' });
    expect(r2).toMatchObject({ startedIn: 'shop', landedIn: null, filing: { projectId: 'shop', status: 'pending' } });
    expect(view.projects.map((p) => p.id)).toEqual(['shop', 'docs']);
  });

  test('a project this computer does not have is listed once, with its sessions, and marked away', async () => {
    const elsewhere = { project: { id: 'p9', name: 'Billing' }, repos: ['example.test/acme/billing'] };
    const view = withRemote(await state(), [head('r1', elsewhere), head('r2', { ...elsewhere, runsOn: 'studio-1', project: { id: 'other-id', name: 'Billing' } })], [MINI, { id: 'studio-1', name: 'Studio' }], keys);
    const id = awayProjectId(head('r1', elsewhere));
    expect(view.projects.slice(2)).toEqual([{ id, name: 'Billing', folders: [], defaultFolderId: null, away: true, elsewhere: { machines: [{ ...MINI, projectId: 'p9' }, { id: 'studio-1', name: 'Studio', projectId: 'other-id' }], repos: ['example.test/acme/billing'], folders: [] } }]);
    expect(view.sessions.slice(1).map((s) => s.filing.projectId)).toEqual([id, id]);
    expect(view.machines?.map((m) => m.name)).toEqual(['Mac mini', 'Studio']);
  });

  test('a plain folder belongs to its machine, and a session with no project is unscoped', async () => {
    const view = withRemote(await state(), [head('r1', { repos: [], project: { id: 'p9', name: 'Notes' } }), head('r2', { repos: [], project: null, filing: 'unscoped' })], [MINI], keys);
    expect(view.projects.at(-1)).toMatchObject({ id: `machine|${MINI.id}|p9`, name: 'Notes', away: true });
    expect(view.sessions.at(-1)).toMatchObject({ startedIn: null, filing: { projectId: null, status: 'unscoped' } });
  });

  const record = (id: string, over: Partial<AccountProject> = {}): AccountProject => ({ id, machine: MINI, name: 'Billing', repos: ['example.test/acme/billing'], folders: [{ name: 'billing', isGit: true, path: '~/Code/billing' }], ...over });
  const STUDIO = { id: 'studio-1', name: 'Studio' };

  test('a project another computer has with no session is listed, and its sessions join it when they come', async () => {
    const before = await state();
    const alone = withRemote(before, [], [], keys, [record('p9')]);
    expect(alone.projects.slice(2)).toEqual([{ id: 'account|example.test/acme/billing', name: 'Billing', folders: [], defaultFolderId: null, away: true, elsewhere: { machines: [{ ...MINI, projectId: 'p9' }], repos: ['example.test/acme/billing'], folders: [{ name: 'billing', isGit: true, path: '~/Code/billing' }] } }]);
    // Nothing else changed: the sessions and their trees are this computer's own objects.
    expect(alone.sessions).toBe(before.sessions);
    expect(alone.trees).toBe(before.trees);
    const withSession = withRemote(before, [head('r1', { project: { id: 'p9', name: 'Billing' }, repos: ['example.test/acme/billing'] })], [MINI], keys, [record('p9')]);
    expect(withSession.projects).toHaveLength(3);
    expect(withSession.sessions.at(-1)?.filing.projectId).toBe('account|example.test/acme/billing');
  });

  test('one repository is one project: this computer’s own when it has it, else one for every computer that has it', async () => {
    const mine = withRemote(await state(), [], [], keys, [record('p-shop', { name: 'Shop there', repos: ['example.test/acme/shop'] })]);
    expect(mine.projects.map((p) => [p.id, p.name])).toEqual([['shop', 'Shop here'], ['docs', 'Docs']]);
    // Two computers' clones, one listing the repository second: still one project, naming both computers.
    const both = withRemote(await state(), [], [], keys, [record('p9'), record('q9', { machine: STUDIO, repos: ['example.test/acme/tools', 'example.test/acme/billing'] })]);
    expect(both.projects.slice(2).map((p) => [p.id, p.elsewhere?.machines.map((m) => m.name), p.elsewhere?.repos])).toEqual([['account|example.test/acme/billing', ['Mac mini', 'Studio'], ['example.test/acme/billing', 'example.test/acme/tools']]]);
  });

  test('a project of this computer that another computer has too says so, with its id there; one it alone has does not', async () => {
    const before = await state();
    const view = withRemote(before, [], [], keys, [record('p-shop', { name: 'Shop there', repos: ['example.test/acme/shop'] }), record('q-shop', { machine: STUDIO, repos: ['example.test/acme/shop'] })]);
    expect(view.projects[0]?.alsoOn).toEqual([{ ...MINI, projectId: 'p-shop' }, { ...STUDIO, projectId: 'q-shop' }]);
    // Docs is this computer's alone: the same object as before.
    expect(view.projects[1]).toBe(before.projects[1]);
  });

  test('a plain folder is listed as only its computer’s, one per computer, with its sessions', async () => {
    const plain = (machine: typeof MINI) => record('p-notes', { machine, name: 'Notes', repos: [], folders: [{ name: 'notes', isGit: false }] });
    const view = withRemote(await state(), [head('r1', { repos: [], project: { id: 'p-notes', name: 'Notes' } })], [MINI], keys, [plain(MINI), plain(STUDIO)]);
    expect(view.projects.slice(2).map((p) => [p.id, p.elsewhere?.machines.map((m) => m.name), p.elsewhere?.repos])).toEqual([
      [`machine|${MINI.id}|p-notes`, ['Mac mini'], []],
      [`machine|${STUDIO.id}|p-notes`, ['Studio'], []],
    ]);
    expect(view.sessions.at(-1)?.filing.projectId).toBe(`machine|${MINI.id}|p-notes`);
  });

  test('a project not here is known by an id its page’s panes can be keyed by', async () => {
    const view = withRemote(await state(), [], [], keys, [record('p9'), record('p-notes', { repos: [] })]);
    for (const p of view.projects.filter((x) => x.away)) expect(parseScope(scopeKey({ kind: 'project', id: p.id }))).toEqual({ kind: 'project', id: p.id });
  });

  test('a project this computer archived claims its repository: another computer’s record of it is not listed', async () => {
    const ws = new Workspace(memoryPersistence());
    await ws.addProject({ id: 'billing', name: 'Billing here', path: '/repos/billing', isGit: true });
    await ws.setArchived('project', 'billing', true);
    const view = withRemote(await ws.state(), [], [], new Map([['billing', ['example.test/acme/billing']]]), [record('p9')]);
    expect(view.projects.filter((p) => p.away)).toEqual([]);
  });

  test('a session its machine hid stays hidden, and one this computer has is its own', async () => {
    const view = withRemote(await state(), [head('r1', { filing: 'hidden' }), head('own', { title: 'Forged' })], [MINI], keys);
    expect(view.sessions.map((s) => [s.id, s.title, s.filing.status])).toEqual([['own', 'Own', 'started'], ['r1', 'R1', 'hidden']]);
  });
});

// A session's archive is the account's (issue 123): drawn by the field where the account says one, else by its head,
// and the sessions under it go with it.
describe('another computer’s session archived, as the account says', () => {
  const state = async () => {
    const ws = new Workspace(memoryPersistence());
    await ws.addProject({ id: 'shop', name: 'Shop here', path: '/repos/shop', isGit: true });
    return ws.state();
  };
  const keys = new Map([['shop', ['example.test/acme/shop']]]);
  const ids = (list: readonly { id: string }[]) => list.map((s) => s.id);

  test('archived from another device before its computer acted: it and the sessions under it are out of sight at once', async () => {
    const heads = [head('top'), head('child', { link: { parentId: 'top', kind: 'delegate' } }), head('handed', { link: { parentId: 'top', kind: 'handoff' } })];
    const before = withRemote(await state(), heads, [MINI], keys, [], { 's|top|archived': [10, null], 's|child|archived': [10, null] });
    expect(ids(before.sessions)).toEqual(['top', 'child', 'handed']);
    const view = withRemote(await state(), heads, [MINI], keys, [], { 's|top|archived': [20, true], 's|child|archived': [10, null] });
    expect(ids(view.sessions)).toEqual(['handed']);
    expect(ids(view.archived.sessions)).toEqual(['top', 'child']);
    // Out of sight, it is no one's child or parent in the drawing.
    expect(view.links.some((l) => l.childId === 'child')).toBe(false);
    expect(view.trees.ungrouped!.map((n) => n.sessionId)).toEqual(['handed']);
  });

  test('restored before its computer acted: the sessions its archive took come back with it, one archived on its own stays archived', async () => {
    const heads = [head('top', { archived: true }), head('child', { archived: true, archivedWith: 'top' }), head('alone', { archived: true })];
    const fields = { 's|top|archived': [20, true], 's|alone|archived': [10, true], 's|child|archived': [5, null] } as const;
    expect(ids(withRemote(await state(), heads, [MINI], keys, [], fields).archived.sessions)).toEqual(['top', 'child', 'alone']);
    const view = withRemote(await state(), heads, [MINI], keys, [], { ...fields, 's|top|archived': [30, null] });
    expect(ids(view.sessions)).toEqual(['top', 'child']);
    expect(ids(view.archived.sessions)).toEqual(['alone']);
  });

  test('a head from a 0.0.34 computer says nothing of which archive took it: its own `archived` decides, even with its top restored', async () => {
    const heads = [head('top', { archived: true }), head('child', { archived: true })];
    const view = withRemote(await state(), heads, [MINI], keys, [], { 's|top|archived': [30, null] });
    expect(ids(view.sessions)).toEqual(['top']);
    expect(ids(view.archived.sessions)).toEqual(['child']);
  });

  test('set back by its computer: in sight, as before; with no field at all, as its head says', async () => {
    const back = { refused: '"Child" is still working. Stop it before archiving.', by: 'Mac mini' };
    expect(ids(withRemote(await state(), [head('top')], [MINI], keys, [], { 's|top|archived': [30, back] }).sessions)).toEqual(['top']);
    expect(ids(withRemote(await state(), [head('a', { archived: true }), head('b')], [MINI], keys).archived.sessions)).toEqual(['a']);
  });
});

describe('a remote session over HTTP', () => {
  const TOKEN = 'test-token';
  let app: KestrelServer;
  afterEach(() => app.close());

  async function served() {
    const ws = new Workspace(memoryPersistence());
    await ws.addSession({ id: 'own', title: 'Own', agent: 'claude', startedIn: null });
    await ws.account.apply({ heads: [{ machine: MINI, head: head('r1') }], gone: [], members: [MINI.id], whole: true, mark: null });
    await ws.account.putChunks('r1', [{ n: 0, messages: [{ author: 'you', time: '', text: 'hello' }, { author: 'agent', time: '', text: 'hi' }] }], 1, 'stamp');
    const policy = { token: TOKEN, allowedOrigins: ['http://localhost:5173'], port: 0 };
    app = createKestrelServer(ws, policy);
    await app.listen();
    policy.port = (app.server.address() as AddressInfo).port;
    const call = (method: string, path: string, body?: unknown) => fetch(`http://127.0.0.1:${policy.port}${path}`, { method, headers: { Authorization: `Bearer ${TOKEN}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { ws, call };
  }

  test('the state a window reads lists it, and its conversation is this computer’s kept copy', async () => {
    const { call } = await served();
    const state = await (await call('GET', '/api/state')).json();
    expect(state.sessions.map((s: { id: string }) => s.id)).toEqual(['own', 'r1']);
    const detail = await (await call('GET', '/api/sessions/r1')).json();
    expect(detail.session).toMatchObject({ id: 'r1', runsOn: MINI.id });
    expect(detail.messages.map((m: { text: string }) => m.text)).toEqual(['hello', 'hi']);
    expect(detail.remote).toEqual({ machine: MINI, current: false, reachable: false, asOf: null });
  });

  test.each([
    ['DELETE', '/api/sessions/r1', undefined],
    ['POST', '/api/sessions/r1/reply', { text: 'x' }],
    ['POST', '/api/sessions/r1/stop', undefined],
    ['POST', '/api/sessions/r1/fork', {}],
    ['GET', '/api/sessions/r1/files', undefined],
    ['GET', '/api/sessions/r1/git', undefined],
  ])('%s %s is refused with no agent runtime to carry it, saying why', async (method, path, body) => {
    const { ws, call } = await served();
    const answer = await call(method, path, body);
    expect(answer.status).toBe(409);
    expect(await answer.json()).toEqual({ error: 'Kestrel has no agent runtime running here, so it cannot reach the computer that runs this session.' });
    expect((await ws.view()).sessions.map((s) => s.title)).toEqual(['Own', 'R1']);
  });

  test('it is archived and restored here, with nothing asked of its computer: its archive is the account’s (issue 123)', async () => {
    const { ws, call } = await served();
    expect((await call('POST', '/api/archive', { kind: 'session', id: 'r1' })).status).toBe(204);
    expect((await ws.view()).archived.sessions.map((s) => s.id)).toEqual(['r1']);
    expect((await call('POST', '/api/archive', { kind: 'session', id: 'r1', archived: false })).status).toBe(204);
    expect((await ws.view()).sessions.map((s) => s.title)).toEqual(['Own', 'R1']);
  });

  test('it is renamed, tagged and moved into a group here, with nothing asked of its computer (the arrangement)', async () => {
    const { ws, call } = await served();
    const group = await ws.addGroup('Launch');
    expect((await call('PATCH', '/api/sessions/r1', { title: 'Named here' })).status).toBe(204);
    expect(await (await call('POST', '/api/sessions/r1/tags', { tag: 'PLAT-1' })).json()).toEqual({ tags: ['PLAT-1'] });
    expect(await (await call('POST', '/api/sessions/r1/move', { groupId: group.id })).json()).toEqual({ moved: ['r1'] });
    const view = await ws.view();
    const r1 = view.sessions.find((s) => s.id === 'r1')!;
    expect([r1.title, r1.tags, r1.groupId]).toEqual(['Named here', ['PLAT-1'], group.id]);
    expect(view.trees[group.id]!.map((n) => n.sessionId)).toEqual(['r1']);
    expect(view.trees.ungrouped!.map((n) => n.sessionId)).toEqual(['own']);
    expect(await (await call('DELETE', '/api/sessions/r1/tags/plat-1')).json()).toEqual({ tags: [] });
    expect((await call('POST', '/api/sessions/r1/move', { groupId: 'nope' })).status).toBe(400);
    // Archived with its group: out of sight with it.
    await ws.setArchived('group', group.id, true);
    expect((await ws.view()).archived.sessions.map((s) => s.id)).toContain('r1');
  });

  test('a project only another computer has is renamed and archived here as the account’s, and its sessions start on a computer that holds it', async () => {
    const { ws, call } = await served();
    await ws.accountProjects.apply({ projects: [{ record: 'rec-1', project: { id: 'p9', machine: MINI, name: 'Billing', repos: ['example.test/acme/billing'], folders: [] } }], gone: [], members: [MINI.id], whole: true, mark: null });
    const id = 'account|example.test/acme/billing';
    const state = await (await call('GET', '/api/state')).json();
    expect(state.projects.map((p: { id: string; away?: boolean }) => [p.id, p.away])).toContainEqual([id, true]);
    // No computer of the account can be reached here (no Kestrel Connect): said with what to do.
    const start = await call('POST', '/api/sessions', { agent: 'claude', projectId: id, prompt: 'hello' });
    expect(start.status).toBe(409);
    expect((await start.json()).error).toMatch(/^Billing is not on this (Mac|computer)\./);
    expect((await call('PATCH', `/api/projects/${encodeURIComponent(id)}`, { name: '  ' })).status).toBe(400);
    expect((await call('PATCH', `/api/projects/${encodeURIComponent(id)}`, { name: 'Invoices' })).status).toBe(204);
    expect((await ws.view()).projects.find((p) => p.id === id)?.name).toBe('Invoices');
    expect((await call('POST', '/api/archive', { kind: 'project', id })).status).toBe(204);
    const archived = await ws.view();
    expect(archived.projects.some((p) => p.id === id)).toBe(false);
    expect(archived.archived.projects.map((p) => [p.id, p.name])).toEqual([[id, 'Invoices']]);
    expect((await call('POST', '/api/archive', { kind: 'project', id, archived: false })).status).toBe(204);
    expect((await ws.view()).projects.find((p) => p.id === id)?.name).toBe('Invoices');
  });

  test('this computer’s own session is not touched by any of it', async () => {
    const { call } = await served();
    expect((await call('PATCH', '/api/sessions/own', { title: 'Renamed' })).status).toBe(204);
  });
});
