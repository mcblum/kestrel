import { storeRecordBytes, STORE_PAGE_BYTES_MAX, type StoreValue } from '@kestrel/agent-contract/factories';
import { FactoryStore } from './factories/store.ts';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { MAX_HANDOFFS_IN_A_ROW, Workspace } from './workspace.ts';
import { DEFAULT_LIMITS } from './limits.ts';
import { buildTree, rootOf, subtreeIds, Refused } from '@kestrel/agent-contract/core';
import { memoryPersistence } from './persistence/memory.ts';
import { sqlitePersistence } from './persistence/sqlite.ts';
import type { Persistence, StoredDetail } from './persistence/types.ts';
import type { ImportedSession } from './workspace.ts';
import type { ChatMessage } from '@kestrel/agent-contract/core';
import { importedIds, inImported, isImported } from '@kestrel/agent-contract/sessions';
import { sanitizeArchived } from './shared/archive.ts';
import { activityAt, moreRecent, recencyOf } from '@kestrel/agent-contract/sidebar';
import { McpServerStore, MCP_SERVERS_KEY } from './mcp-servers/store.ts';
import { PROJECT_INSTRUCTIONS_MAX } from '@kestrel/agent-contract/projects';
import { memorySecrets } from './mcp-servers/secrets.ts';
import { sessionServers } from './mcp-servers/session.ts';
import { triesOf } from '@kestrel/bearings';
import { parseWorkflow } from '@kestrel/agent-contract/workflows';
import { workflowStep, newRun } from '@kestrel/agent-contract/workflows';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';
import type { ArtifactRecord } from '@kestrel/agent-contract/artifacts';

// The same behaviour must hold on every provider behind the facade.
describe.each([
  ['sqlite', () => sqlitePersistence(':memory:')],
  ['memory', () => memoryPersistence()],
])('workspace on %s', (_name, makeDb) => {
  let db: Persistence;
  let ws: Workspace;
  let tick: number;

  beforeEach(async () => {
    tick = 1000;
    db = makeDb();
    ws = new Workspace(db, () => tick++);
    for (const id of ['bellbird', 'platform', 'docs']) await ws.addProject({ id, name: id, path: `/repos/${id}`, isGit: true });
  });

  const add = (id: string, startedIn: string | null, extra: object = {}) => ws.addSession({ id, title: id.toUpperCase(), agent: 'claude', startedIn, ...extra });
  const filings = async () => Object.fromEntries((await ws.state()).sessions.map((s) => [s.id, s.filing]));

  test('pages factory data with consistent filtering, limits and local write expectations', async () => {
    const store = new FactoryStore(db, () => tick);
    const first = await store.put('factory', 'tickets', 'ABC-1', { seen: false, title: 'First' }, 'User');
    const later = await store.put('factory', 'tickets', 'ABC-2', { seen: false, title: 'Second' }, 'User');
    await store.put('factory', 'tickets', 'ABC-3', { seen: 0, title: 'Third' }, 'User');
    await store.put('factory', 'tickets', 'ABC-4', { title: 'Fourth' }, 'User');
    await store.put('other', 'tickets', 'ABC-5', { seen: false }, 'User');
    expect(await store.list('factory', 'tickets', { filter: { field: 'seen', equals: false }, sort: 'title', limit: 1, offset: 1 })).toEqual([later]);
    expect((await store.list('factory', 'tickets', { filter: { field: 'seen', set: false } })).map((record) => record.id)).toEqual(['ABC-4']);
    const writes = await Promise.allSettled([
      store.put('factory', 'tickets', 'ABC-1', { seen: true }, 'Stage', first.changedAt),
      store.put('factory', 'tickets', 'ABC-1', { seen: true }, 'Stage', first.changedAt),
    ]);
    expect(writes.map((result) => result.status)).toEqual(['fulfilled', 'rejected']);
    expect(await store.get('factory', 'tickets', 'ABC-1')).toEqual({ ...first, fields: { seen: true, title: 'First' }, changedAt: first.changedAt + 1, writer: 'Stage' });
    expect((await store.list('factory', 'tickets', { changedSince: first.changedAt })).map((record) => record.id)).toEqual(['ABC-1']);
    expect(await store.collections('factory')).toEqual([{ name: 'tickets', count: 4, changedAt: first.changedAt + 1 }]);
    await expect(store.list('factory', 'tickets', { limit: 201 })).rejects.toThrow('page size');
    const saved = await store.get('factory', 'tickets', 'ABC-1');
    expect(saved).not.toBeNull();
    if (!saved) throw new Error('The updated record is missing.');
    const usage = await db.storeUsage('factory', 'tickets');
    expect(usage).toMatchObject({ collections: 1, records: 4, collectionRecords: 4 });
    await expect(db.transaction(async (tx) => {
      await tx.deleteStoreRecords('factory', 'tickets');
      throw new Error('Undo the delete.');
    })).rejects.toThrow('Undo the delete.');
    expect(await db.storeUsage('factory', 'tickets')).toEqual(usage);
    expect(await store.delete('factory', 'tickets', 'ABC-1')).toBe(1);
    expect(await db.storeUsage('factory', 'tickets')).toEqual({ ...usage, bytes: usage.bytes - storeRecordBytes(saved), records: 3, collectionRecords: 3 });
    expect(await store.delete('factory', 'tickets')).toBe(3);
    expect(await store.collections('factory')).toEqual([]);
    expect(await store.get('other', 'tickets', 'ABC-5')).not.toBeNull();
  });

  test('writes many factory records in one call, naming the refused ones and writing the rest', async () => {
    const store = new FactoryStore(db, () => tick);
    const first = await store.put('factory', 'tickets', 'ABC-1', { title: 'First' }, 'User');
    const result = await store.putMany('factory', 'tickets', [
      { id: 'ABC-1', fields: { seen: true }, expect: first.changedAt },
      { id: 'ABC-2', fields: { title: 'Second' } },
      { id: 'ABC-3', fields: { token: 'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123456789' } },
      { id: 'bad id!', fields: { title: 'Bad' } },
      { id: 'ABC-4', fields: { title: 'Stale' }, expect: 1 },
      { id: 'ABC-2', fields: { seen: false } },
    ], 'Script');
    expect(result.written.map(({ id }) => id)).toEqual(['ABC-1', 'ABC-2', 'ABC-2']);
    expect(result.refused).toEqual([
      { id: 'ABC-3', reason: expect.stringContaining('looks like a key') },
      { id: 'bad id!', reason: expect.stringContaining('names') },
      { id: 'ABC-4', reason: expect.stringContaining('changed since you read it') },
    ]);
    expect(await store.get('factory', 'tickets', 'ABC-1')).toMatchObject({ fields: { title: 'First', seen: true }, writer: 'Script' });
    expect(await store.get('factory', 'tickets', 'ABC-2')).toMatchObject({ fields: { title: 'Second', seen: false } });
    expect(await store.get('factory', 'tickets', 'ABC-3')).toBeNull();
    expect(await db.storeUsage('factory', 'tickets')).toMatchObject({ records: 2, collectionRecords: 2 });
    await expect(store.putMany('factory', 'tickets', [], 'Script')).rejects.toThrow('from 1 to 500');
  });

  test('a record of a batch that is not a record refuses only itself, named by its id or its place', async () => {
    const store = new FactoryStore(db, () => tick);
    const result = await store.putMany('factory', 'tickets', [
      { id: 'ABC-1', fields: { title: 'Good' } },
      { id: 'ABC-2', fields: { title: 'Both' }, remove: ['title'] },
      { id: 'ABC-3', remove: ['nested'] },
      { fields: { title: 'No id' } },
      null,
      { id: 'ABC-4', fields: { title: 'Also good' }, extra: 1 },
      { id: 'ABC-5', fields: { tags: ['a', 'b'], nested: { deep: [null] } } },
    ], 'Script');
    expect(result.written.map(({ id }) => id)).toEqual(['ABC-1', 'ABC-5']);
    expect(result.refused).toEqual([
      { id: 'ABC-2', reason: expect.stringContaining('both sets and removes') },
      { id: 'ABC-3', reason: expect.stringContaining('There is no record') },
      { id: '(record 4)', reason: expect.stringContaining('Not a record: id') },
      { id: '(record 5)', reason: expect.stringContaining('Not a record') },
      { id: 'ABC-4', reason: expect.stringContaining('Not a record') },
    ]);
    expect(await db.storeUsage('factory', 'tickets')).toMatchObject({ records: 2 });
  });

  test('keeps the ids of unconfirmed sync writes per factory and epoch until they are cleared', async () => {
    const store = new FactoryStore(db, () => tick);
    expect(await store.unsettledWrites()).toEqual({});
    await store.noteUnsettled('factory', undefined, ['a', 'b']);
    await store.noteUnsettled('factory', undefined, ['b', 'c']);
    await store.noteUnsettled('factory', 7, ['d']);
    await store.noteUnsettled('other', 3, []);
    await store.noteUnsettled('other', 3, ['e']);
    expect(await store.unsettledWrites()).toEqual({ factory: [{ ids: ['a', 'b', 'c'] }, { epoch: 7, ids: ['d'] }], other: [{ epoch: 3, ids: ['e'] }] });
    await store.clearUnsettled('factory', { epoch: undefined });
    expect(await store.unsettledWrites()).toEqual({ factory: [{ epoch: 7, ids: ['d'] }], other: [{ epoch: 3, ids: ['e'] }] });
    await store.clearUnsettled('factory');
    await store.clearUnsettled('other', { epoch: 3 });
    expect(await store.unsettledWrites()).toEqual({});
    expect(await db.getSetting('factory-store-unsettled')).toBeNull();
  });

  test('counts and pages factory records compactly, with only the fields asked for', async () => {
    const store = new FactoryStore(db, () => tick);
    await store.putMany('factory', 'tickets', Array.from({ length: 5 }, (_, i) => ({ id: `T-${i}`, fields: { seen: i % 2 === 0, title: `Ticket ${i}`, body: 'x'.repeat(500) } })), 'User');
    expect(await store.operate('factory', { op: 'list', collection: 'tickets', count: true }, 'User', 'local')).toEqual({ location: 'local', count: 5 });
    expect(await store.operate('factory', { op: 'list', collection: 'tickets', count: true, filter: { field: 'seen', equals: true } }, 'User', 'local'))
      .toEqual({ location: 'local', count: 3 });
    const page = await store.operate('factory', { op: 'list', collection: 'tickets', fields: ['title'], limit: 2 }, 'User', 'local') as { records: unknown[] };
    expect(page).toEqual({ location: 'local', next: 2, records: [
      { id: 'T-0', changedAt: expect.any(Number), fields: { title: 'Ticket 0' } },
      { id: 'T-1', changedAt: expect.any(Number), fields: { title: 'Ticket 1' } },
    ] });
    expect(await store.operate('factory', { op: 'list', collection: 'tickets', fields: [], limit: 1 }, 'User', 'local'))
      .toEqual({ location: 'local', next: 1, records: [{ id: 'T-0', changedAt: expect.any(Number), fields: {} }] });
    const synced = await store.operate('factory', { op: 'list', collection: 'tickets', fields: [], limit: 2 }, 'User', 'account');
    expect(synced).toEqual({ location: 'account', next: 2, records: expect.any(Array), notSynced: [
      { id: 'T-0', reason: 'Waiting to sync with Kestrel Connect.' }, { id: 'T-1', reason: 'Waiting to sync with Kestrel Connect.' },
    ] });
  });

  test('keeps nested values, tells null from a removed field, and filters and sorts by a top-level field', async () => {
    const store = new FactoryStore(db, () => tick);
    const put = (id: string, fields: Record<string, StoreValue>, remove?: string[]) => store.put('factory', 'tickets', id, fields, 'User', undefined, undefined, remove);
    const ids = async (query: Parameters<FactoryStore['list']>[2]) => (await store.list('factory', 'tickets', query)).map(({ id }) => id);
    const plan = { steps: [{ n: 1, text: 'é "quoted"' }, null], owner: { name: 'A', id: 2 } };
    await put('A', { v: plan, old: 1 });
    await put('B', { v: null });
    await put('C', { other: 1 });
    await put('D', { v: [2, 'x'] });
    await put('E', { v: 'text' });
    await put('F', { v: 7 });
    await put('G', { v: true });
    expect((await store.get('factory', 'tickets', 'A'))?.fields).toEqual({ v: plan, old: 1 });
    const reordered = { owner: { id: 2, name: 'A' }, steps: [{ text: 'é "quoted"', n: 1 }, null] };
    expect(await ids({ filter: { field: 'v', equals: reordered } })).toEqual(['A']);
    expect(await ids({ filter: { field: 'v', equals: { ...reordered, more: 1 } } })).toEqual([]);
    expect(await ids({ filter: { field: 'v', equals: [2, 'x'] } })).toEqual(['D']);
    expect(await ids({ filter: { field: 'v', equals: ['x', 2] } })).toEqual([]);
    expect(await ids({ filter: { field: 'v', equals: null } })).toEqual(['B']);
    expect(await ids({ filter: { field: 'v', set: false } })).toEqual(['C']);
    expect(await store.count('factory', 'tickets', { filter: { field: 'v', set: true } })).toBe(6);
    const sorted = ['B', 'C', 'G', 'F', 'D', 'E', 'A'];
    expect(await ids({ sort: 'v' })).toEqual(sorted);
    expect(await ids({ sort: 'v', descending: true })).toEqual([...sorted].reverse());
    expect([...await ids({ sort: 'v', limit: 3 }), ...await ids({ sort: 'v', limit: 4, offset: 3 })]).toEqual(sorted);

    const before = await store.get('factory', 'tickets', 'A');
    const after = await put('A', { extra: { a: [] } }, ['old', 'never-there']);
    expect(after).toMatchObject({ madeAt: before!.madeAt });
    expect(after.fields).toEqual({ v: plan, extra: { a: [] } });
    expect(after.changedAt).toBeGreaterThan(before!.changedAt);
    expect(await store.get('factory', 'tickets', 'A')).toEqual(after);
    expect(await ids({ filter: { field: 'old', set: true } })).toEqual([]);
    await expect(put('A', { v: 1 }, ['v'])).rejects.toThrow('both sets and removes "v"');
    await expect(store.put('factory', 'tickets', 'Z', undefined, 'User', undefined, undefined, ['v'])).rejects.toThrow('no record "Z"');
    await expect(store.put('factory', 'tickets', 'A', undefined, 'User', before!.changedAt, undefined, ['v'])).rejects.toThrow('changed since you read it');
  });

  test('ends a factory page of large records by size and says where the next begins', async () => {
    const store = new FactoryStore(db, () => tick);
    const body = { text: 'x'.repeat(60_000) };
    for (let i = 0; i < 10; i++) await store.put('factory', 'tickets', `T-${i}`, { body, i }, 'User');
    type Page = { records: { id: string }[]; next?: number };
    const seen: string[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const page = await store.operate('factory', { op: 'list', collection: 'tickets', offset, sort: 'i' }, 'User', 'local') as Page;
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(STORE_PAGE_BYTES_MAX + 1_000);
      seen.push(...page.records.map(({ id }) => id));
      offset = page.next;
    }
    expect(seen).toEqual(Array.from({ length: 10 }, (_, i) => `T-${i}`));
    const compact = await store.operate('factory', { op: 'list', collection: 'tickets', fields: ['i'] }, 'User', 'local') as Page;
    expect(compact.records).toHaveLength(10);
    expect(compact).not.toHaveProperty('next');
    await expect(store.putMany('factory', 'tickets', Array.from({ length: 80 }, (_, i) => ({ id: `M-${i}`, fields: { body } })), 'User')).rejects.toThrow('4 MB');
  });

  test('reads a page near the end of a 10,000-record factory collection', async () => {
    const store = new FactoryStore(db, () => tick);
    await db.transaction(async (tx) => {
      for (let i = 0; i < 10_000; i++) {
        await tx.putStoreRecord('factory', 'tickets', {
          id: `ABC-${i}`, fields: { rank: 9_999 - i }, madeAt: i + 1, changedAt: i + 1, writer: 'User',
        });
      }
    });
    const page = await store.list('factory', 'tickets', { sort: 'rank', offset: 9_995, limit: 200 });
    expect(page.map((record) => record.id)).toEqual(['ABC-4', 'ABC-3', 'ABC-2', 'ABC-1', 'ABC-0']);
    await expect(store.put('factory', 'tickets', 'NEW', {}, 'User')).rejects.toThrow('Delete records you no longer need from this collection');
    expect(await store.collections('factory')).toEqual([{ name: 'tickets', count: 10_000, changedAt: 10_000 }]);
  });

  test('stores a workflow whole, reads it back, lists the newest first and deletes it', async () => {
    const parsed = parseWorkflow({ name: 'Fix', stages: { build: { does: { role: 'build' }, prompt: 'Build it.', to: [{ stage: 'ok' }] }, ok: { does: { gate: true }, prompt: 'Good?', to: [{ stage: 'end', when: 'Yes' }] } } }, { roles: BUILT_IN_ROLES, agents: [] });
    if (!parsed.ok) throw new Error(parsed.problem);
    const base = newRun({ id: 'w1', workflow: { id: 'f1', version: 2, name: 'Fix' }, def: parsed.workflow, machine: 'm1', lead: null, project: 'bellbird', input: { kind: 'session', text: 'Broken.', session: null } }, 5);
    const going = workflowStep(workflowStep(base, { type: 'started' }, 6).run, { type: 'session', stage: 'build', session: 's1' }, 7).run;
    await db.putRun(going);
    await db.putRun({ ...base, id: 'w0', updatedAt: 1 });
    expect(await db.getRun('w1')).toEqual(going);
    expect((await db.listRuns()).map((w) => w.id)).toEqual(['w1', 'w0']);
    await db.deleteRuns(['w0']);
    expect((await db.listRuns()).map((w) => w.id)).toEqual(['w1']);
    expect(await db.getRun('w0')).toBeNull();
  });

  test('stores an arrival whole, reads it back, lists the newest first and deletes it', async () => {
    const a = { id: 'a-1', factory: 'f1', key: 'hook|h|frame|1', source: { kind: 'hook' as const, name: 'Alerts', input: 'i1', label: 'the address Alerts' }, text: 'Down.', data: { n: 1 }, repository: null, at: 10, updatedAt: 11, machine: 'm1', decision: 'pending' as const, by: null, reason: null, routes: [], runs: [] };
    await db.putArrival(a);
    await db.putArrival({ ...a, id: 'a-0', at: 5 });
    expect(await db.getArrival('a-1')).toEqual(a);
    expect((await db.listArrivals()).map((x) => x.id)).toEqual(['a-1', 'a-0']);
    await db.deleteArrivals(['a-0']);
    expect((await db.listArrivals()).map((x) => x.id)).toEqual(['a-1']);
    expect(await db.getArrival('a-0')).toBeNull();
  });

  test('keeps the user\'s words a session was given with its stored detail, and never hands them to a window', async () => {
    await add('child', 'bellbird');
    const userSaid = { messages: [{ text: 'Make it calmer.', images: [{ id: 'img-1', name: 'a.png', mediaType: 'image/png', size: 4, kind: 'image' as const }] }], left: 2 };
    await ws.setDetail('child', { messages: [], userSaid });
    expect((await ws.storedDetail('child'))?.userSaid).toEqual(userSaid);
    expect(await ws.detail('child')).not.toHaveProperty('userSaid');
    expect(JSON.stringify(await ws.state())).not.toContain('Make it calmer.');
  });

  test('marking complete persists across the delegation tree and reopening affects only that conversation', async () => {
    await add('root', 'bellbird');
    await add('other', 'bellbird');
    const child = (await ws.delegate('root', [{ projectId: 'platform', brief: 'Part' }])).children[0]!;
    const leaf = (await ws.delegate(child.id, [{ projectId: 'docs', brief: 'Nested' }])).children[0]!;
    for (const id of ['root', child.id, leaf.id]) await ws.setState(id, 'done', 'Finished');
    await ws.setSessionComplete(leaf.id, true);
    const changed = await ws.setSessionComplete('root', true);
    expect(changed.sort()).toEqual(['root', child.id].sort());
    ws = new Workspace(db);
    const completed = async () => (await ws.view()).sessions.filter((s) => s.markedComplete).map((s) => s.id).sort();
    expect(await completed()).toEqual(['root', child.id, leaf.id].sort());
    await ws.setSessionComplete(child.id, false);
    expect(await completed()).toEqual(['root', leaf.id].sort());
    await ws.setSessionComplete('root', false, changed);
    expect(await completed()).toEqual([leaf.id]);
  });

  test('bulk completion validates the selection before changing it and reports overlapping descendants once', async () => {
    await add('root', 'bellbird');
    await add('other', 'bellbird');
    const child = (await ws.delegate('root', [{ projectId: 'platform', brief: 'Part' }])).children[0]!;
    await expect(ws.setSessionComplete(['root', 'missing'], true)).rejects.toThrow('No such session');
    expect((await db.getSession('root'))?.markedComplete).toBeFalsy();
    const selection = ['root', child.id, 'other', 'root'];
    for (const id of ['root', 'other']) await ws.setState(id, 'done', 'Finished');
    await expect(ws.setSessionComplete(selection, true)).rejects.toThrow('Wait for the turn');
    expect((await db.getSession('root'))?.markedComplete).toBeFalsy();
    await ws.setState(child.id, 'attention', 'Approval needed');
    await expect(ws.setSessionComplete(selection, true)).rejects.toThrow('Wait for the turn');
    await ws.setState(child.id, 'done', 'Finished');
    expect((await ws.setSessionComplete(selection, true)).sort()).toEqual(['root', child.id, 'other'].sort());
    expect(await ws.setSessionComplete(selection, true)).toEqual([]);
  });

  test('records a successful completion once and keeps it through resuming, stopping and filing', async () => {
    await add('garden', 'bellbird');
    await ws.setState('garden', 'done', 'Stopped', { activity: true });
    expect((await db.getSession('garden'))!.completedAt).toBeUndefined();
    await ws.setState('garden', 'running', 'Working', { activity: true });
    await ws.setState('garden', 'done', 'Finished', { activity: true, completed: true });
    const completedAt = (await db.getSession('garden'))!.completedAt;
    expect(completedAt).toBeTypeOf('number');
    await ws.setState('garden', 'running', 'Working', { activity: true });
    await ws.setState('garden', 'done', 'Finished again', { activity: true, completed: true });
    await db.updateSession('garden', { title: 'Renamed', updatedAt: tick++ });
    expect((await db.getSession('garden'))!.completedAt).toBe(completedAt);
  });

  test("a session from Set up this computer's Ask the agent keeps its mark; no other session has one", async () => {
    await add('setup', null, { purpose: 'setup' });
    await add('plain', null);
    expect((await db.getSession('setup'))!.purpose).toBe('setup');
    expect((await db.getSession('plain'))!.purpose).toBeUndefined();
  });

  test('a sidebar keeps what it is about, is filed hidden outside every tree, and goes with its session', async () => {
    await add('main', 'bellbird');
    const of = { sessionId: 'main', at: 'card', key: 'finding:card:f1', name: 'Finding #1', summary: 'It drops the draft.' };
    const detail = { messages: [], files: [], agentOutput: '', kestrelTools: 'unknown' as const };
    const aside = await ws.addAside('main', { title: 'Sidebar: Finding #1', agent: 'claude', startedIn: 'bellbird', aside: of }, detail);
    expect((await db.getSession(aside.id))!.aside).toEqual({ ...of, order: 1 });
    expect((await db.getSession('main'))!.aside).toBeUndefined();
    const state = await ws.state();
    expect(state.sessions.find((s) => s.id === aside.id)!.filing.status).toBe('hidden');
    expect(state.links).toEqual([]);
    await ws.deleteSession('main');
    expect(await db.getSession(aside.id)).toBeNull();
  });

  test('a review session keeps its mark, and it reaches the state the UI is sent', async () => {
    const review = { key: 'github.com/acme/app/7', host: 'github' as const, number: 7, sha: 'a'.repeat(40), url: 'https://github.com/acme/app/pull/7' };
    await add('reviewing', 'bellbird', { review });
    await add('plain', 'bellbird');
    expect((await db.getSession('reviewing'))!.review).toEqual(review);
    expect((await db.getSession('plain'))!.review).toBeUndefined();
    await ws.setState('reviewing', 'done', 'Finished', { activity: true, completed: true });
    const sent = (await ws.state()).sessions;
    expect(sent.find((s) => s.id === 'reviewing')!.review).toEqual(review);
    expect(sent.find((s) => s.id === 'plain')!.review).toBeUndefined();
  });

  describe('groups', () => {
    test('a manual group spans projects and is not marked automatic', async () => {
      const g = await ws.addGroup('November launch');
      await add('a', 'bellbird', { groupId: g.id });
      await add('b', 'platform', { groupId: g.id });
      expect(await db.listGroups()).toEqual([{ id: g.id, name: 'November launch', auto: false, createdAt: g.createdAt, projectId: null }]);
      expect((await ws.state()).trees[g.id]!.map((n) => n.sessionId)).toEqual(['a', 'b']);
    });

    test('deleting a group keeps its sessions and links, ungrouped', async () => {
      const group = await ws.addGroup('Launch');
      await add('o', null, { groupId: group.id });
      await ws.delegate('o', [{ projectId: 'platform', brief: 'p' }]);
      await ws.deleteGroup(group.id);
      expect(await db.listGroups()).toEqual([]);
      expect((await db.listSessions()).every((s) => s.groupId === null)).toBe(true);
      expect(await db.listLinks()).toHaveLength(1);
    });

    test('a group is renamed with the name trimmed, and an empty name or an unknown group is refused', async () => {
      const group = await ws.addGroup('Launch');
      await ws.renameGroup(group.id, '  Checkout latency  ');
      expect((await db.listGroups())[0]).toMatchObject({ name: 'Checkout latency', auto: false });
      await expect(ws.renameGroup(group.id, '   ')).rejects.toThrow(Refused);
      await expect(ws.renameGroup('missing', 'x')).rejects.toThrow(Refused);
    });
  });

  describe('groups in a project', () => {
    test('a project’s group is stored with its project and holds that project’s sessions', async () => {
      const g = await ws.addGroup('Polish', { projectId: 'bellbird' });
      expect((await db.listGroups())[0]).toMatchObject({ name: 'Polish', projectId: 'bellbird' });
      await add('a', 'bellbird', { groupId: g.id });
      expect((await ws.state()).trees[g.id]!.map((n) => n.sessionId)).toEqual(['a']);
      await expect(ws.addGroup('X', { projectId: 'missing' })).rejects.toThrow(/No such project/);
    });

    test('refuses, saying why, a session from another project, started or moved there', async () => {
      const g = await ws.addGroup('Polish', { projectId: 'bellbird' });
      await expect(add('b', 'platform', { groupId: g.id })).rejects.toThrow(/group in another project/);
      await add('c', 'platform');
      await expect(ws.moveSession('c', g.id)).rejects.toThrow(/“C” belongs to platform, and “Polish” is a group in bellbird/);
      expect((await db.getSession('c'))!.groupId).toBeNull();
    });

    test('a session moves into and out of its project’s group, back to the project’s list', async () => {
      const g = await ws.addGroup('Polish', { projectId: 'bellbird' });
      await add('a', 'bellbird');
      await ws.moveSession('a', g.id);
      expect((await db.getSession('a'))!.groupId).toBe(g.id);
      await ws.moveSession('a', null);
      expect((await db.getSession('a'))!.groupId).toBeNull();
    });

    test('deleting a project’s group puts its sessions back in the project’s list', async () => {
      const g = await ws.addGroup('Polish', { projectId: 'bellbird' });
      await add('a', 'bellbird', { groupId: g.id });
      await ws.deleteGroup(g.id);
      expect((await db.getSession('a'))!.groupId).toBeNull();
    });

    test('a Sessions-list group moves into a project only when everything in it belongs there', async () => {
      const g = await ws.addGroup('Launch');
      await add('a', 'bellbird', { groupId: g.id });
      await add('b', 'platform', { groupId: g.id });
      await expect(ws.moveGroupToProject(g.id, 'bellbird')).rejects.toThrow(/holds “B”, which belongs to another project/);
      await ws.moveSession('b', null);
      await ws.moveGroupToProject(g.id, 'bellbird');
      expect((await db.listGroups())[0]!.projectId).toBe('bellbird');
      await expect(ws.moveGroupToProject(g.id, 'platform')).rejects.toThrow(/stays in its project/);
    });

    test('a hand-off child joins its parent’s group only when the group can hold it, or the group asked for', async () => {
      const own = await ws.addGroup('Polish', { projectId: 'bellbird' });
      await add('p', 'bellbird', { groupId: own.id });
      const away = await ws.handoff('p', { projectId: 'platform', summary: 's', markParentDone: false });
      expect(away.groupId).toBeNull();
      const there = await ws.addGroup('Infra', { projectId: 'platform' });
      const into = await ws.handoff('p', { projectId: 'platform', summary: 's2', groupId: there.id, markParentDone: false });
      expect(into.groupId).toBe(there.id);
      await expect(ws.handoff('p', { projectId: 'docs', summary: 's3', groupId: there.id })).rejects.toThrow(/another project/);
    });

    test('removing a project removes its empty groups, and archiving it hides them', async () => {
      const g = await ws.addGroup('Polish', { projectId: 'docs' });
      await ws.setArchived('project', 'docs', true);
      expect((await ws.state()).groups.map((x) => x.id)).not.toContain(g.id);
      await ws.setArchived('project', 'docs', false);
      expect((await ws.state()).groups.map((x) => x.id)).toContain(g.id);
      await ws.removeProject('docs');
      expect(await db.listGroups()).toEqual([]);
    });
  });

  describe('handoff', () => {
    test('starts a linked child in the target project and keeps the parent as done', async () => {
      await add('p', 'bellbird');
      const child = await ws.handoff('p', { projectId: 'platform', summary: 'Fix stale index writes' });
      expect(child).toMatchObject({ startedIn: 'platform', landedIn: null, agent: 'claude', state: 'running' });
      expect((await db.getSession('p'))!.state).toBe('done');
      expect(await db.listLinks()).toMatchObject([{ parentId: 'p', childId: child.id, kind: 'handoff' }]);
    });

    test('keeps the parent in its project and files the child as pending, then under where work lands', async () => {
      await add('p', 'bellbird');
      const child = await ws.handoff('p', { projectId: 'platform', summary: 'C' });
      expect((await filings()).p).toMatchObject({ projectId: 'bellbird', status: 'started' });
      // A parent with no project is listed in no project, as before.
      await add('router', null);
      await ws.handoff('router', { projectId: 'platform', summary: 'R' });
      expect((await filings()).router).toMatchObject({ projectId: null, status: 'hidden' });
      expect((await filings())[child.id]).toMatchObject({ projectId: 'platform', status: 'pending' });
      await ws.setLandedIn(child.id, 'docs');
      expect((await filings())[child.id]).toMatchObject({ projectId: 'docs', status: 'landed' });
    });

    test('the child joins its parent group and uses the caller agent unless one is given', async () => {
      const g = await ws.addGroup('Launch');
      await add('p', 'bellbird', { groupId: g.id, agent: 'codex' });
      expect(await ws.handoff('p', { projectId: 'platform', summary: 'same agent' })).toMatchObject({ groupId: g.id, agent: 'codex' });
      await add('q', 'bellbird', { agent: 'codex' });
      expect(await ws.handoff('q', { projectId: 'docs', summary: 'other agent', agent: 'opencode' })).toMatchObject({ groupId: null, agent: 'opencode' });
    });

    test('refuses an unknown project with a reason the agent can act on, and writes nothing', async () => {
      await add('p', null);
      await expect(ws.handoff('p', { projectId: 'nope', summary: 'x' })).rejects.toThrow(/list_projects/);
      expect(await db.listSessions()).toHaveLength(1);
      expect((await db.getSession('p'))!.state).toBe('running');
    });
  });

  describe('delegate', () => {
    test('starts one linked child per task and moves nothing: no group is made', async () => {
      await ws.addSession({ id: 'o', title: 'Checkout is slow', agent: 'claude', startedIn: null });
      const { children } = await ws.delegate('o', [
        { projectId: 'platform', brief: 'Cache pricing' },
        { projectId: 'bellbird', brief: 'Debounce cart', agent: 'codex' },
      ]);
      expect(await db.listGroups()).toEqual([]);
      expect((await db.getSession('o'))!.groupId).toBeNull();
      expect(children.map((c) => [c.startedIn, c.agent, c.groupId])).toEqual([
        ['platform', 'claude', null],
        ['bellbird', 'codex', null],
      ]);
      expect((await db.listLinks()).map((l) => [l.parentId, l.childId, l.kind])).toEqual(children.map((c) => ['o', c.id, 'delegate']));
    });

    test('a child begins in the orchestrator’s group when that group can hold it', async () => {
      const launch = await ws.addGroup('Launch');
      await add('o', null, { groupId: launch.id });
      const { children } = await ws.delegate('o', [{ projectId: 'platform', brief: 'a' }, { projectId: 'docs', brief: 'b' }]);
      expect(children.map((c) => c.groupId)).toEqual([launch.id, launch.id]);
      const tree = (await ws.state()).trees[launch.id]!;
      expect(tree).toHaveLength(1);
      expect(tree[0]!.children.map((c) => [c.sessionId, c.via])).toEqual(children.map((c) => [c.id, 'delegate']));
      // A project's group takes only its own project's sessions.
      const own = await ws.addGroup('Sprint', { projectId: 'bellbird' });
      await add('p', 'bellbird', { groupId: own.id });
      const split = await ws.delegate('p', [{ projectId: 'bellbird', brief: 'c' }, { projectId: 'docs', brief: 'd' }]);
      expect(split.children.map((c) => c.groupId)).toEqual([own.id, null]);
    });

    describe('workstreams', () => {
      test('a split across projects makes a workstream pointing at the orchestrator and its children', async () => {
        await ws.addSession({ id: 'o', title: 'Checkout is slow', agent: 'claude', startedIn: 'bellbird' });
        const { workstream, created, children } = await ws.delegate('o', [{ projectId: 'platform', brief: 'Cache pricing' }], { name: '  Checkout  latency ', objective: ' Make checkout fast again. ' });
        expect(created).toBe(true);
        expect(workstream).toMatchObject({ name: 'Checkout latency', objective: 'Make checkout fast again.', sessionIds: ['o', children[0]!.id] });
        expect((await ws.state()).workstreams).toEqual([workstream]);
        // Nothing moved: both are still filed in their own projects.
        expect((await db.listSessions()).map((s) => [s.startedIn, s.groupId])).toEqual([['bellbird', null], ['platform', null]]);
      });

      test('archiving takes it out of the sidebar list and touches no session; restoring brings it back as it was', async () => {
        await ws.addSession({ id: 'o', title: 'Checkout is slow', agent: 'claude', startedIn: 'bellbird' });
        const { workstream, children } = await ws.delegate('o', [{ projectId: 'platform', brief: 'Cache pricing' }]);
        await ws.setState('o', 'done');
        await ws.setState(children[0]!.id, 'done');
        const before = await db.listSessions();
        await ws.setWorkstreamStatus(workstream!.id, 'complete');
        await ws.archiveWorkstream(workstream!.id);
        const archived = await ws.state();
        expect(archived.workstreams).toEqual([]);
        expect(archived.archivedWorkstreams.map((w) => [w.id, w.status, typeof w.archivedAt])).toEqual([[workstream!.id, 'complete', 'number']]);
        // Its sessions keep their places and their link.
        expect(await db.listSessions()).toEqual(before);
        expect(archived.sessions.map((x) => x.id).sort()).toEqual(['o', children[0]!.id].sort());
        expect(archived.links).toHaveLength(1);
        await ws.restoreWorkstream(workstream!.id);
        const restored = await ws.state();
        expect(restored.archivedWorkstreams).toEqual([]);
        expect(restored.workstreams.map((w) => [w.id, w.status, w.archivedAt])).toEqual([[workstream!.id, 'complete', null]]);
      });

      test('an archived workstream stays listed when its sessions are archived too, and restoring it with them brings all back', async () => {
        await ws.addSession({ id: 'o', title: 'Checkout is slow', agent: 'claude', startedIn: 'bellbird' });
        const { workstream, children } = await ws.delegate('o', [{ projectId: 'platform', brief: 'Cache pricing' }]);
        const child = children[0]!.id;
        await ws.setState('o', 'done');
        await ws.setState(child, 'done');
        await ws.archiveWorkstream(workstream!.id);
        await ws.setArchived('session', 'o', true);
        await ws.setArchived('session', child, true);
        const hidden = await ws.state();
        expect(hidden.sessions).toEqual([]);
        expect(hidden.archivedWorkstreams.map((w) => [w.id, w.sessionIds])).toEqual([[workstream!.id, ['o', child]]]);
        // Restored alone it has no session in sight, so it is in neither list; its sessions stay archived.
        await ws.restoreWorkstream(workstream!.id);
        const alone = await ws.state();
        expect([alone.workstreams, alone.archivedWorkstreams, alone.sessions]).toEqual([[], [], []]);
        await ws.archiveWorkstream(workstream!.id);
        await ws.restoreWorkstream(workstream!.id, { withSessions: true });
        const back = await ws.state();
        expect(back.workstreams.map((w) => [w.id, w.sessionIds])).toEqual([[workstream!.id, ['o', child]]]);
        expect(back.sessions.map((x) => x.id).sort()).toEqual(['o', child].sort());
        expect(back.archived.sessions).toEqual([]);
        await expect(ws.restoreWorkstream('nope', { withSessions: true })).rejects.toThrow(/No such workstream/);
      });

      test('a new message from the user in one of its sessions restores it and makes it active; nothing else does', async () => {
        await ws.addSession({ id: 'o', title: 'Checkout is slow', agent: 'claude', startedIn: 'bellbird' });
        await ws.addSession({ id: 'elsewhere', title: 'Unrelated', agent: 'claude', startedIn: 'docs' });
        const { workstream, children } = await ws.delegate('o', [{ projectId: 'platform', brief: 'Cache pricing' }]);
        // Nothing to resume while it is active and in the sidebar.
        expect(await ws.resumeWorkstreamOf('o')).toBe(false);
        await ws.setState('o', 'done');
        await ws.setState(children[0]!.id, 'interrupted');
        await ws.setWorkstreamStatus(workstream!.id, 'complete');
        await ws.archiveWorkstream(workstream!.id);
        // A session that is not in it changes nothing.
        expect(await ws.resumeWorkstreamOf('elsewhere')).toBe(false);
        expect((await ws.state()).archivedWorkstreams).toHaveLength(1);
        // A worker session's message brings it back, as the lead's would.
        expect(await ws.resumeWorkstreamOf(children[0]!.id)).toBe(true);
        const state = await ws.state();
        expect(state.archivedWorkstreams).toEqual([]);
        expect(state.workstreams.map((w) => [w.status, w.archivedAt])).toEqual([['active', null]]);
      });

      test('archiving waits until none of its sessions is working or waiting on the user, naming them (Matt, 2026-11-19)', async () => {
        await ws.addSession({ id: 'o', title: 'Checkout is slow', agent: 'claude', startedIn: 'bellbird' });
        const { workstream, children } = await ws.delegate('o', [{ projectId: 'platform', brief: 'Cache pricing' }]);
        const child = children[0]!.id;
        await ws.setState('o', 'done');
        await ws.setState(child, 'attention');
        await expect(ws.archiveWorkstream(workstream!.id)).rejects.toThrow('“Cache pricing” is still working or waiting on you');
        expect((await ws.state()).archivedWorkstreams).toEqual([]);
        // Stopped is not open work: an unfinished workstream can still be put away.
        await ws.setState(child, 'interrupted');
        await ws.archiveWorkstream(workstream!.id);
        expect((await ws.state()).archivedWorkstreams.map((w) => w.id)).toEqual([workstream!.id]);
      });

      test('a session archived by itself does not hold its workstream back', async () => {
        await ws.addSession({ id: 'o', title: 'Checkout is slow', agent: 'claude', startedIn: 'bellbird' });
        const { workstream, children } = await ws.delegate('o', [{ projectId: 'platform', brief: 'Cache pricing' }]);
        await ws.setState(children[0]!.id, 'done');
        await ws.setArchived('session', children[0]!.id, true);
        await expect(ws.archiveWorkstream(workstream!.id)).rejects.toThrow('“Checkout is slow” is still working');
        await ws.setState('o', 'done');
        await ws.setArchived('session', 'o', true);
        await ws.archiveWorkstream(workstream!.id);
        expect((await ws.state()).archivedWorkstreams.map((w) => w.id)).toEqual([workstream!.id]);
      });

      test('refuses to complete, archive or restore a workstream that does not exist', async () => {
        await expect(ws.archiveWorkstream('nope')).rejects.toThrow(/No such workstream/);
        await expect(ws.restoreWorkstream('nope')).rejects.toThrow(/No such workstream/);
        await expect(ws.setWorkstreamStatus('nope', 'complete')).rejects.toThrow(/No such workstream/);
      });

      test('is named after the orchestrator when the agent gives no name', async () => {
        await ws.addSession({ id: 'o', title: 'Checkout is slow', agent: 'claude', startedIn: null });
        expect((await ws.delegate('o', [{ projectId: 'docs', brief: 'x' }])).workstream).toMatchObject({ name: 'Checkout is slow', objective: '' });
      });

      test('a split inside the orchestrator’s own project makes none', async () => {
        await add('o', 'platform');
        expect(await ws.delegate('o', [{ projectId: 'platform', brief: 'Check the readme' }])).toMatchObject({ workstream: null, created: false });
        expect((await ws.state()).workstreams).toEqual([]);
      });

      test('a new workstream takes in what the orchestrator had already delegated, and theirs', async () => {
        await add('o', 'bellbird');
        const own = await ws.delegate('o', [{ projectId: 'bellbird', brief: 'a' }, { projectId: 'bellbird', brief: 'b' }]);
        const below = await ws.delegate(own.children[0]!.id, [{ projectId: 'bellbird', brief: 'c' }]);
        expect((await ws.state()).workstreams).toEqual([]);

        const across = await ws.delegate('o', [{ projectId: 'platform', brief: 'd' }]);

        expect(across.created).toBe(true);
        expect(across.workstream!.sessionIds).toEqual(['o', own.children[0]!.id, below.children[0]!.id, own.children[1]!.id, across.children[0]!.id]);
      });

      test('an earlier delegate that leads a workstream of its own stays in that one', async () => {
        await add('o', 'bellbird');
        const own = await ws.delegate('o', [{ projectId: 'bellbird', brief: 'a' }]);
        const theirs = await ws.delegate(own.children[0]!.id, [{ projectId: 'docs', brief: 'b' }]);

        const across = await ws.delegate('o', [{ projectId: 'platform', brief: 'c' }]);

        expect(across.workstream!.sessionIds).toEqual(['o', across.children[0]!.id]);
        expect((await ws.state()).workstreams.find((w) => w.id === theirs.workstream!.id)!.sessionIds).toEqual([own.children[0]!.id, theirs.children[0]!.id]);
      });

      test('a workstream made before that rule gets its lead’s earlier delegates once, and a removed one stays removed', async () => {
        await add('o', 'bellbird');
        const across = await ws.delegate('o', [{ projectId: 'platform', brief: 'a' }]);
        const own = await ws.delegate('o', [{ projectId: 'bellbird', brief: 'b' }]);
        const id = across.workstream!.id;
        // As it was stored before: the own-project delegate was never taken in.
        await ws.removeFromWorkstream(id, own.children[0]!.id);

        await ws.adoptEarlierDelegates();

        const members = async () => (await ws.state()).workstreams.find((w) => w.id === id)!.sessionIds;
        expect(await members()).toEqual(['o', across.children[0]!.id, own.children[0]!.id]);
        await ws.removeFromWorkstream(id, own.children[0]!.id);
        await ws.adoptEarlierDelegates();
        expect(await members()).toEqual(['o', across.children[0]!.id]);
      });

      test('further delegation joins the workstream the orchestrator is in, own-project work included', async () => {
        await add('o', 'bellbird');
        const first = await ws.delegate('o', [{ projectId: 'platform', brief: 'a' }]);
        const second = await ws.delegate('o', [{ projectId: 'bellbird', brief: 'b' }]);
        expect(second).toMatchObject({ created: false, workstream: { id: first.workstream!.id } });
        expect((await ws.state()).workstreams).toEqual([{ ...first.workstream!, sessionIds: ['o', first.children[0]!.id, second.children[0]!.id] }]);
        // A child that delegates is in it too, so its own children join the same one.
        const third = await ws.delegate(first.children[0]!.id, [{ projectId: 'docs', brief: 'c' }]);
        expect(third.workstream!.id).toBe(first.workstream!.id);
        expect((await ws.state()).workstreams).toHaveLength(1);
      });

      test('renaming, describing, removing a reference and deleting touch only the workstream', async () => {
        await add('o', 'bellbird');
        const { workstream, children } = await ws.delegate('o', [{ projectId: 'platform', brief: 'a' }]);
        const id = workstream!.id;
        await ws.renameWorkstream(id, ' Invoices ');
        await ws.setWorkstreamObjective(id, 'Export invoices.');
        expect((await ws.state()).workstreams[0]).toMatchObject({ name: 'Invoices', objective: 'Export invoices.' });
        await expect(ws.renameWorkstream(id, '  ')).rejects.toThrow(/needs a name/);
        await expect(ws.renameWorkstream('missing', 'x')).rejects.toThrow(Refused);
        expect(await ws.removeFromWorkstream(id, children[0]!.id)).toEqual({ index: 1, ended: [] });
        expect((await ws.state()).workstreams[0]!.sessionIds).toEqual(['o']);
        await expect(ws.removeFromWorkstream(id, children[0]!.id)).rejects.toThrow(/not in/);
        // The lead stays: the workstream is deleted instead. The sessions and the link stay either way.
        await expect(ws.removeFromWorkstream(id, 'o')).rejects.toThrow(/leads this workstream/);
        expect(await db.listSessions()).toHaveLength(2);
        expect(await db.listLinks()).toHaveLength(1);
      });

      test('Undo puts a removed session back where it was, never ahead of the lead', async () => {
        await add('o', 'bellbird');
        const { workstream, children } = await ws.delegate('o', [{ projectId: 'platform', brief: 'a' }, { projectId: 'docs', brief: 'b' }, { projectId: 'docs', brief: 'c' }]);
        const id = workstream!.id;
        const [a, b, c] = children.map((s) => s.id);
        const { index } = await ws.removeFromWorkstream(id, b!);
        await ws.addBackToWorkstream(id, b!, index);
        expect((await ws.state()).workstreams[0]!.sessionIds).toEqual(['o', a, b, c]);
        await expect(ws.addBackToWorkstream(id, b!, 2)).rejects.toThrow(/already in/);
        await ws.removeFromWorkstream(id, a!);
        await ws.addBackToWorkstream(id, a!, 0);
        expect((await ws.state()).workstreams[0]!.sessionIds).toEqual(['o', a, b, c]);
        await expect(ws.addBackToWorkstream('missing', a!, 1)).rejects.toThrow(Refused);
      });

      test('deleting a workstream keeps its sessions, and a deleted or archived session leaves it', async () => {
        await add('o', 'bellbird');
        const { workstream, children } = await ws.delegate('o', [{ projectId: 'platform', brief: 'a' }, { projectId: 'docs', brief: 'b' }]);
        await ws.setState(children[0]!.id, 'done');
        await ws.setState(children[1]!.id, 'done');
        await ws.setArchived('session', children[0]!.id, true);
        expect((await ws.state()).workstreams[0]!.sessionIds).toEqual(['o', children[1]!.id]);
        await ws.deleteSession(children[1]!.id);
        expect((await db.listWorkstreams())[0]!.sessionIds).toEqual(['o', children[0]!.id]);
        await ws.deleteWorkstream(workstream!.id);
        expect((await ws.state()).workstreams).toEqual([]);
        expect(await db.listSessions()).toHaveLength(2);
      });
    });

    describe('waits between sessions of a workstream', () => {
      /** A lead and two delegates in three projects: one workstream of three. */
      const three = async () => {
        await add('o', 'bellbird');
        const { workstream, children } = await ws.delegate('o', [{ projectId: 'platform', brief: 'a' }, { projectId: 'docs', brief: 'b' }]);
        const [a, b] = children.map((c) => c.id) as [string, string];
        const wait = { workstreamId: workstream!.id, waiterId: a, targetId: b, reason: 'the export endpoint' };
        return { workstream: workstream!, a, b, wait };
      };

      test('a declared wait is in the state, and declaring it again replaces the reason', async () => {
        const { a, b, wait } = await three();
        await ws.putWait(wait);
        expect((await ws.state()).waits).toEqual([{ ...wait, createdAt: expect.any(Number) }]);
        await ws.putWait({ ...wait, reason: 'the schema too' });
        expect((await ws.state()).waits).toEqual([{ ...wait, reason: 'the schema too', createdAt: expect.any(Number) }]);
        expect(await ws.dropWait(a, b)).toBe(true);
        expect(await ws.dropWait(a, b)).toBe(false);
        expect((await ws.state()).waits).toEqual([]);
      });

      test('is still there for a new workspace on the same store', async () => {
        const { wait } = await three();
        await ws.putWait(wait);
        expect((await new Workspace(db).state()).waits).toEqual([{ ...wait, createdAt: expect.any(Number) }]);
      });

      test('leaving the workstream drops the waits of that session, either side, in the same change', async () => {
        const { workstream, a, b, wait } = await three();
        await ws.putWait(wait);
        await ws.putWait({ ...wait, waiterId: 'o', targetId: a });
        await ws.removeFromWorkstream(workstream.id, b);
        expect((await ws.state()).waits).toMatchObject([{ waiterId: 'o', targetId: a }]);
        await ws.removeFromWorkstream(workstream.id, a);
        expect(await db.listWaits()).toEqual([]);
      });

      test('deleting either session, or the workstream, drops its waits', async () => {
        const { workstream, a, b, wait } = await three();
        await ws.putWait(wait);
        await ws.putWait({ ...wait, waiterId: b, targetId: 'o' });
        await ws.deleteSession(a);
        expect((await db.listWaits()).map((w) => [w.waiterId, w.targetId])).toEqual([[b, 'o']]);
        await ws.deleteWorkstream(workstream.id);
        expect(await db.listWaits()).toEqual([]);
      });

      test('archiving the workstream keeps its waits; an archived session’s waits are kept but not shown', async () => {
        const { workstream, a, b, wait } = await three();
        await ws.putWait(wait);
        const stored = { ...wait, createdAt: expect.any(Number) };
        await Promise.all(['o', a, b].map((id) => ws.setState(id, 'done')));
        await ws.archiveWorkstream(workstream.id);
        expect((await ws.state()).waits).toEqual([stored]);
        await ws.setState(a, 'done');
        await ws.setArchived('session', a, true);
        expect((await ws.state()).waits).toEqual([]);
        expect(await db.listWaits()).toEqual([stored]);
        await ws.setArchived('session', a, false);
        expect((await ws.state()).waits).toEqual([stored]);
      });
    });

    test('the orchestrator is filed by the ordinary rule', async () => {
      await add('o', null);
      await ws.delegate('o', [{ projectId: 'platform', brief: 'p' }]);
      expect((await filings()).o!.status).toBe('unscoped');
    });

    test('refuses more children than the limit and leaves no group behind', async () => {
      await add('o', null);
      const tasks = Array.from({ length: DEFAULT_LIMITS.maxChildrenPerDelegate + 1 }, (_, i) => ({ projectId: 'docs', brief: `t${i}` }));
      await expect(ws.delegate('o', tasks)).rejects.toThrow(Refused);
      expect(await db.listGroups()).toEqual([]);
    });

    test('refuses a tree deeper than the limit', async () => {
      await add('o', null);
      const level1 = (await ws.delegate('o', [{ projectId: 'platform', brief: 'l1' }])).children[0]!;
      const level2 = (await ws.delegate(level1.id, [{ projectId: 'docs', brief: 'l2' }])).children[0]!;
      await expect(ws.delegate(level2.id, [{ projectId: 'bellbird', brief: 'l3' }])).rejects.toThrow(/levels deep/);
    });

    test('a handoff is not a level of the tree: the task moved, and the new session is nobody’s child (Matt, 2026-11-20)', async () => {
      await add('o', null);
      const level1 = (await ws.delegate('o', [{ projectId: 'platform', brief: 'l1' }])).children[0]!;
      const level2 = (await ws.delegate(level1.id, [{ projectId: 'docs', brief: 'l2' }])).children[0]!;
      // At the deepest level a delegation is refused, a handoff is not.
      const moved = await ws.handoff(level2.id, { projectId: 'bellbird', summary: 'moved' });
      const { links } = await ws.state();
      expect(subtreeIds('o', links)).not.toContain(moved.id);
      expect(rootOf(moved.id, links)).toBe(moved.id);
      // So it starts a tree of its own, with its own levels.
      await expect(ws.delegate(moved.id, [{ projectId: 'docs', brief: 'fresh' }])).resolves.toBeDefined();
    });

    test('a task cannot be handed off forever', async () => {
      await add('o', null);
      let at = 'o';
      for (let i = 0; i < MAX_HANDOFFS_IN_A_ROW; i++) at = (await ws.handoff(at, { projectId: 'docs', summary: `h${i}` })).id;
      await expect(ws.handoff(at, { projectId: 'docs', summary: 'one more' })).rejects.toThrow(/handed off 5 times in a row/);
    });

    test('checks against the limits in force, which the user sets (Matt, 2026-11-19)', async () => {
      await add('o', null);
      await ws.limits.set({ maxChildrenPerDelegate: 2, maxDepth: 3, maxLiveSessionsPerTree: 4 });
      await expect(ws.delegate('o', [1, 2, 3].map((i) => ({ projectId: 'docs', brief: `t${i}` })))).rejects.toThrow('delegate takes at most 2 tasks; got 3');
      // A third level is now allowed, a fourth is not.
      const level1 = (await ws.delegate('o', [{ projectId: 'platform', brief: 'l1' }])).children[0]!;
      const level2 = (await ws.delegate(level1.id, [{ projectId: 'docs', brief: 'l2' }])).children[0]!;
      const level3 = (await ws.delegate(level2.id, [{ projectId: 'bellbird', brief: 'l3' }])).children[0]!;
      await expect(ws.delegate(level3.id, [{ projectId: 'docs', brief: 'l4' }])).rejects.toThrow('at most 3 levels deep');
      // o, l1, l2 and l3 are live: a fifth is refused, a spawn included.
      await expect(ws.spawn('o', { projectId: 'docs', title: 'x' })).rejects.toThrow('at most 4 live sessions; this one has 4');
      await ws.limits.reset();
      expect(await ws.limits.current()).toEqual(DEFAULT_LIMITS);
    });

    test('refuses more live sessions in one tree than the limit', async () => {
      await add('o', null);
      const many = (n: number) => Array.from({ length: n }, (_, i) => ({ projectId: 'docs', brief: `t${i}` }));
      const first = (await ws.delegate('o', many(5))).children; // 6 live: o + 5
      await ws.delegate(first[0]!.id, many(4)); // 10 live
      await expect(ws.delegate(first[1]!.id, many(1))).rejects.toThrow(/live sessions/);
    });
  });

  describe('moving sessions between groups', () => {
    const setup = async () => {
      const group = await ws.addGroup('Split');
      await add('o', null, { groupId: group.id });
      const { children } = await ws.delegate('o', [
        { projectId: 'platform', brief: 'c1' },
        { projectId: 'bellbird', brief: 'c2' },
      ]);
      const other = await ws.addGroup('Other');
      return { group, other, c1: children[0]!, c2: children[1]! };
    };

    test('dragging an orchestrator moves its whole subtree', async () => {
      const { other, c1, c2 } = await setup();
      const moved = await ws.moveSession('o', other.id);
      expect([...moved].sort()).toEqual(['o', c1.id, c2.id].sort());
      expect((await db.listSessions()).every((s) => s.groupId === other.id)).toBe(true);
    });

    test('dragging a child moves only that child, which then shows at the top level with a from mark', async () => {
      const { group, other, c1, c2 } = await setup();
      expect(await ws.moveSession(c1.id, other.id)).toEqual([c1.id]);
      const trees = (await ws.state()).trees;
      expect(trees[other.id]).toEqual([{ sessionId: c1.id, via: null, movedFrom: 'o', children: [] }]);
      expect(trees[group.id]![0]!.children.map((c) => c.sessionId)).toEqual([c2.id]);
    });

    test('a move never changes links', async () => {
      const { other, c1 } = await setup();
      const before = await db.listLinks();
      await ws.moveSession(c1.id, other.id);
      await ws.moveSession('o', null);
      expect(await db.listLinks()).toEqual(before);
    });

    test('an orchestrator leaves behind children that were already moved elsewhere', async () => {
      const { other, c1, c2 } = await setup();
      await ws.moveSession(c1.id, other.id);
      await ws.moveSession('o', null);
      const where = Object.fromEntries((await db.listSessions()).map((s) => [s.id, s.groupId]));
      expect(where).toEqual({ o: null, [c1.id]: other.id, [c2.id]: null });
    });

    test('refuses a move to a folder that does not exist', async () => {
      await setup();
      await expect(ws.moveSession('o', 'missing')).rejects.toThrow(Refused);
    });
  });

  describe('trail', () => {
    test('lists ancestors, the session, then its children, with how each was reached', async () => {
      await add('p', 'bellbird');
      const mid = await ws.handoff('p', { projectId: 'platform', summary: 'Mid' });
      const leaf = await ws.handoff(mid.id, { projectId: 'docs', summary: 'Leaf' });
      const trail = (await ws.detail(mid.id))!.trail;
      expect(trail.map((t) => [t.sessionId, t.via, t.current])).toEqual([
        ['p', null, false],
        [mid.id, 'handoff', true],
        [leaf.id, 'handoff', false],
      ]);
      // A parent that changed nothing stays listed in the project it was started in.
      expect(trail[0]).toMatchObject({ filingStatus: 'started', projectName: 'bellbird', state: 'done' });
    });
  });

  describe('restart', () => {
    test('running sessions are marked interrupted; others are left alone', async () => {
      await add('r', null, { state: 'running' });
      await add('a', null, { state: 'attention' });
      await add('d', null, { state: 'done' });
      expect(await ws.markRunningInterrupted()).toBe(1);
      expect(Object.fromEntries((await db.listSessions()).map((s) => [s.id, s.state]))).toEqual({ r: 'interrupted', a: 'attention', d: 'done' });
    });

    test('a worktree can be attached after the session exists', async () => {
      await add('s', 'bellbird');
      await ws.attachWorktree('s', { path: '/wt/s', branch: 'kestrel/s' });
      expect(await db.getSession('s')).toMatchObject({ worktreePath: '/wt/s', branch: 'kestrel/s', worktreeDiscarded: false });
    });

    test('a branch renamed inside the worktree is recorded, and is not activity', async () => {
      await add('s', 'bellbird', { worktreePath: '/wt/s', branch: 'kestrel/s' });
      const before = (await db.getSession('s'))!.updatedAt;
      await ws.setBranch('s', 'fix/the-real-name');
      expect(await db.getSession('s')).toMatchObject({ branch: 'fix/the-real-name', worktreePath: '/wt/s', updatedAt: before });
    });

    test('landedIn survives the worktree being discarded', async () => {
      await add('s', 'bellbird', { worktreePath: '/wt/s', landedIn: 'bellbird' });
      await ws.discardWorktree('s');
      expect((await filings()).s).toEqual({ projectId: 'bellbird', status: 'landed', discarded: true });
    });
  });

  describe('latest activity', () => {
    const activity = async (id: string) => (await db.getSession(id))?.lastActivityAt;

    test('starts when the session is created and moves only with activity', async () => {
      await add('s', 'bellbird');
      const created = await activity('s');
      expect(created).toBe((await db.getSession('s'))!.createdAt);
      await ws.setState('s', 'running', 'Reading files');
      await ws.renameSession('s', 'Renamed');
      await ws.tagSession('s', 'launch');
      await ws.setPinned('session', 's', true);
      await ws.moveSession('s', (await ws.addGroup('G')).id);
      await ws.setLandedIn('s', 'bellbird');
      await ws.attachWorktree('s', { path: '/wt/s', branch: 'kestrel/s' });
      await ws.discardWorktree('s');
      expect(await activity('s')).toBe(created);
      await ws.setState('s', 'done', 'Finished', { activity: true });
      const after = await db.getSession('s');
      expect(after!.lastActivityAt).toBe(after!.updatedAt);
      expect(after!.lastActivityAt).toBeGreaterThan(created!);
    });
  });

  describe('state cache', () => {
    test('readers share one derived state until something changes', async () => {
      await add('a', 'bellbird');
      const [first, second] = await Promise.all([ws.state(), ws.state()]);
      expect(second).toBe(first);
      expect(await ws.state()).toBe(first);
      await ws.setState('a', 'done');
      const after = await ws.state();
      expect(after).not.toBe(first);
      expect(after.sessions[0]!.state).toBe('done');
    });

    test('a read that started before a write never becomes the cached state', async () => {
      await add('a', 'bellbird');
      const stale = ws.state();
      await ws.setState('a', 'done');
      await stale;
      expect((await ws.state()).sessions[0]!.state).toBe('done');
    });

    test('listeners hear about committed writes and not about refused ones', async () => {
      let changes = 0;
      ws.onChange(() => changes++);
      await add('a', 'bellbird');
      await expect(ws.handoff('a', { projectId: 'nope', summary: 'x' })).rejects.toThrow(Refused);
      expect(changes).toBe(1);
    });
  });

  describe('persistence facade', () => {
    test('a failed transaction keeps nothing it wrote', async () => {
      await expect(
        db.transaction(async (tx) => {
          await tx.insertGroup({ id: 'g', name: 'G', auto: false, createdAt: 1 });
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');
      expect(await db.listGroups()).toEqual([]);
    });

    test('calls made while a transaction is open wait for it instead of joining it', async () => {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const order: string[] = [];
      const tx = db.transaction(async (t) => {
        await t.insertGroup({ id: 'g1', name: 'in tx', auto: false, createdAt: 1 });
        await gate;
        order.push('tx done');
        throw new Error('rolled back');
      });
      const outside = db.insertGroup({ id: 'g2', name: 'outside', auto: false, createdAt: 2 }).then(() => order.push('outside done'));
      release();
      await expect(tx).rejects.toThrow('rolled back');
      await outside;
      expect(order).toEqual(['tx done', 'outside done']);
      expect((await db.listGroups()).map((g) => g.id)).toEqual(['g2']);
    });

    test('a session can have only one parent', async () => {
      await add('a', null);
      await add('b', null);
      await add('c', null);
      await db.insertLink({ id: 'l1', parentId: 'a', childId: 'c', kind: 'handoff' });
      await expect(db.insertLink({ id: 'l2', parentId: 'b', childId: 'c', kind: 'handoff' })).rejects.toThrow();
    });
  });

  describe('the replica tables', () => {
    const head = (id: string, runsOn: string, createdAt: number) => ({ id, runsOn, title: id, agent: 'claude' as const, state: 'done' as const, note: '', project: null, repos: [], filing: 'unscoped' as const, branch: null, request: null, createdAt, updatedAt: createdAt, lastActivityAt: createdAt, messages: 0, chunks: 0 });
    const chunk = (n: number) => ({ n, messages: [{ author: 'agent' as const, time: '', text: `chunk ${n}` }] });

    test('heads are listed oldest first and replaced by id', async () => {
      await db.putAccountSessions([head('b', 'mini', 2), head('a', 'mini', 1)]);
      await db.putAccountSessions([{ ...head('a', 'mini', 1), title: 'renamed' }]);
      expect((await db.listAccountSessions()).map((h) => [h.id, h.title])).toEqual([['a', 'renamed'], ['b', 'b']]);
    });

    test('a conversation is read a range of chunks at a time, and goes with its head', async () => {
      await db.putAccountSessions([head('a', 'mini', 1)]);
      await db.putAccountDetails('a', [chunk(2), chunk(0), chunk(1), chunk(3)]);
      await db.putAccountDetails('a', [{ n: 1, messages: [{ author: 'agent', time: '', text: 'again' }] }]);
      expect((await db.listAccountDetails('a', 1, 3)).map((c) => [c.n, c.messages[0]!.text])).toEqual([[1, 'again'], [2, 'chunk 2']]);
      await db.deleteAccountDetails('a', 2);
      expect((await db.listAccountDetails('a', 0, 10)).map((c) => c.n)).toEqual([0, 1]);
      await db.deleteAccountSessions(['a']);
      expect(await db.listAccountDetails('a', 0, 10)).toEqual([]);
    });

    test('records are kept by key, and a failed transaction keeps none of it', async () => {
      await db.putAccountRecord('machine|mini', 'one');
      await db.putAccountRecord('machine|mini', 'two');
      await expect(
        db.transaction(async (tx) => {
          await tx.putAccountSessions([head('a', 'mini', 1)]);
          await tx.deleteAccountRecord('machine|mini');
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');
      expect(await db.listAccountSessions()).toEqual([]);
      expect(await db.listAccountRecords()).toEqual([{ key: 'machine|mini', value: 'two' }]);
    });

    test('they are no part of this computer’s own sessions', async () => {
      await db.putAccountSessions([{ ...head('a', 'mini', 1), state: 'running' }]);
      expect(await db.listSessions()).toEqual([]);
      expect(await db.markRunningInterrupted()).toBe(0);
      expect((await ws.state()).sessions).toEqual([]);
    });
  });

  describe("Bearings' records", () => {
    const moment = (session: string, key: string, at: number) => ({ id: `${session}:${key}:0`, session, project: null, at, ref: { from: key, at: key, place: 0 }, kind: 'change' as const, text: 'Did it.', quote: 'Did' });
    const spend = (day: string, model: string, asks: number) => ({ day, kind: 'read' as const, agent: 'claude' as const, model, asks, failed: 0, unreported: 0, passedOver: 0, input: asks * 10, cacheRead: 1, cacheWrite: 2, output: 3, moments: 1 });

    test("a session's moments are one row with its mark, replaced whole, and listed newest first within a bound", async () => {
      await add('old', 'bellbird');
      await add('new', 'platform');
      expect(await db.getMoments('old')).toBeNull();
      expect(await db.putMoments('old', { mark: 'm1', through: 10, moments: [moment('old', 'm1', 100)] })).toBe(true);
      expect(await db.putMoments('new', { mark: 'm9', through: 20, moments: [moment('new', 'm9', 900)] })).toBe(true);
      expect(await db.putMoments('old', { mark: 'm2', through: 30, moments: [moment('old', 'm1', 100), moment('old', 'm2', 200)], failed: { at: 31, agent: 'claude', reason: 'down' } })).toBe(true);
      expect(await db.getMoments('old')).toEqual({ mark: 'm2', through: 30, moments: [moment('old', 'm1', 100), moment('old', 'm2', 200)], failed: { at: 31, agent: 'claude', reason: 'down' } });
      expect((await db.listMoments(10)).map((r) => r.sessionId)).toEqual(['new', 'old']);
      expect((await db.listMoments(1)).map((r) => r.sessionId)).toEqual(['new']);
      expect(await db.listMomentMarks()).toEqual([{ sessionId: 'new', mark: 'm9', through: 20 }, { sessionId: 'old', mark: 'm2', through: 30 }]);
    });

    test('a review post stays pending across an older moment write and goes away with its session', async () => {
      await add('r', 'platform');
      const before = await db.getSession('r');
      await ws.setDetail('r', { messages: [] }, 10);
      await db.putMoments('r', { mark: 'card', through: 10, moments: [] });
      await ws.setDetail('r', { messages: [] }, 10);
      await db.putMoments('r', { mark: 'card', through: 10, moments: [] });
      expect(await db.listMomentMarks()).toEqual([{ sessionId: 'r', mark: 'card', through: 10, reviewPostedAt: 11 }]);
      expect(await db.getSession('r')).toEqual(before);
      await ws.deleteSession('r');
      expect(await db.listMomentMarks()).toEqual([]);
    });

    test("how many times the stretch past the mark was tried travels in the session's record, and an older record has none", async () => {
      await add('s', 'bellbird');
      await db.putMoments('s', { mark: 'm1', through: 10, moments: [] });
      expect(triesOf(await db.getMoments('s'))).toBe(0);
      await db.putMoments('s', { mark: 'm1', through: 10, moments: [], tries: 1 });
      expect(await db.getMoments('s')).toEqual({ mark: 'm1', through: 10, moments: [], tries: 1 });
      expect(triesOf((await db.listMoments(10))[0]!.record)).toBe(1);
      expect(await db.listMomentMarks()).toEqual([{ sessionId: 's', mark: 'm1', through: 10 }]);
      await db.putMoments('s', { mark: 'm2', through: 20, moments: [] });
      expect(triesOf(await db.getMoments('s'))).toBe(0);
    });

    test('moments are not stored for a session that is not there, and go with a deleted session', async () => {
      expect(await db.putMoments('nobody', { mark: null, through: 0, moments: [] })).toBe(false);
      expect(await db.getMoments('nobody')).toBeNull();
      await add('gone', 'bellbird');
      await db.putMoments('gone', { mark: 'm1', through: 1, moments: [moment('gone', 'm1', 1)] });
      await ws.deleteSession('gone');
      expect(await db.getMoments('gone')).toBeNull();
      expect(await db.listMomentMarks()).toEqual([]);
    });

    test('the tally is a row a day, kind, agent and model, listed from a day on, and old days are deleted', async () => {
      await db.putSpend(spend('2026-11-29', 'haiku', 1));
      await db.putSpend(spend('2026-11-30', 'haiku', 2));
      await db.putSpend(spend('2026-11-30', 'haiku', 3));
      await db.putSpend(spend('2026-11-30', 'sonnet', 4));
      expect((await db.listSpend('2026-11-30')).map((r) => [r.day, r.model, r.asks])).toEqual([['2026-11-30', 'haiku', 3], ['2026-11-30', 'sonnet', 4]]);
      expect((await db.listSpend('2026-01-01'))[0]).toEqual(spend('2026-11-29', 'haiku', 1));
      await db.deleteSpendBefore('2026-11-30');
      expect((await db.listSpend('2000-01-01')).map((r) => r.day)).toEqual(['2026-11-30', '2026-11-30']);
    });

    test('the settings are one record, and a failed transaction keeps none of what it wrote', async () => {
      expect(await db.getBearingsSettings()).toBeNull();
      await db.putBearingsSettings('{"on":true}');
      await add('s', 'bellbird');
      await expect(
        db.transaction(async (tx) => {
          await tx.putBearingsSettings('{"on":false}');
          await tx.putMoments('s', { mark: 'x', through: 1, moments: [] });
          await tx.putSpend(spend('2026-11-30', 'haiku', 1));
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');
      expect(await db.getBearingsSettings()).toBe('{"on":true}');
      expect(await db.getMoments('s')).toBeNull();
      expect(await db.listSpend('2000-01-01')).toEqual([]);
    });
  });

  describe('writes of several steps', () => {
    /** The same store with some calls replaced, inside transactions as well as outside. */
    const replacing = (base: Persistence, calls: Partial<Persistence>): Persistence =>
      new Proxy(base, {
        get(target, name, receiver) {
          if (name === 'transaction') return <T>(fn: (tx: Persistence) => Promise<T>) => target.transaction((tx) => fn(replacing(tx, calls)));
          const own = calls[name as keyof Persistence];
          return own ?? Reflect.get(target, name, receiver);
        },
      });
    const boom = async (): Promise<never> => {
      throw new Error('boom');
    };

    test('a move into a project stores the project and the carried conversation together, or neither', async () => {
      await add('s', null);
      await ws.setDetail('s', { agentSessionId: 'before', settings: { model: '', permission: 'readonly' } });
      const to = { projectId: 'bellbird', folderId: 'f1', ranBy: { id: 'agent', version: 2 }, worktree: { path: '/wt/s', branch: 'kestrel/s' } };
      const moved = { agentSessionId: 'copied', settings: { model: '', permission: 'ask' as const } };
      // Stopped between the two: the session has not moved, and its stored conversation is the one it had.
      await expect(new Workspace(replacing(db, { putDetail: boom })).moveToProject('s', to, moved)).rejects.toThrow('boom');
      expect((await db.getSession('s'))?.startedIn).toBeNull();
      expect((await ws.storedDetail('s'))?.agentSessionId).toBe('before');
      // Done: both are the new ones.
      await ws.moveToProject('s', to, moved);
      expect(await db.getSession('s')).toMatchObject({ startedIn: 'bellbird', ranBy: to.ranBy, worktreePath: '/wt/s', branch: 'kestrel/s' });
      expect(await ws.storedDetail('s')).toMatchObject({ agentSessionId: 'copied', settings: { permission: 'ask' } });
    });

    test('deleting a session keeps it whole when a later step fails', async () => {
      await add('s', 'bellbird');
      await ws.setPinned('session', 's', true);
      await expect(new Workspace(replacing(db, { deletePin: boom })).deleteSession('s')).rejects.toThrow('boom');
      expect(await db.getSession('s')).not.toBeNull();
      expect(await db.listPins()).toHaveLength(1);
    });

    test('deleting a group keeps it, its sessions in it and its pin when a later step fails', async () => {
      const g = await ws.addGroup('Launch');
      await add('a', 'bellbird', { groupId: g.id });
      await ws.setPinned('group', g.id, true);
      await expect(new Workspace(replacing(db, { deletePin: boom })).deleteGroup(g.id)).rejects.toThrow('boom');
      expect((await db.listGroups()).map((x) => x.id)).toEqual([g.id]);
      expect((await db.getSession('a'))!.groupId).toBe(g.id);
      expect(await db.listPins()).toHaveLength(1);
    });

    test('removing a group can also unpin its sessions while keeping other pins', async () => {
      const group = await ws.addGroup('Launch');
      await add('a', 'bellbird', { groupId: group.id });
      await add('b', 'bellbird');
      await ws.setPinned('session', 'a', true);
      await ws.setPinned('session', 'b', true);
      await ws.setPinned('group', group.id, true);
      await ws.deleteGroup(group.id, true);
      expect(await db.getSession('a')).toMatchObject({ groupId: null });
      expect((await db.listPins()).map(pin => pin.id)).toEqual(['b']);
    });

    test('deleting a group takes it off the archive with its pin, and its sessions show again, ungrouped', async () => {
      const g = await ws.addGroup('Launch');
      await add('a', 'bellbird', { groupId: g.id });
      await ws.setState('a', 'done');
      await ws.setArchived('group', g.id, true);
      await ws.deleteGroup(g.id);
      const state = await ws.state();
      expect(state.sessions.map((s) => [s.id, s.groupId])).toEqual([['a', null]]);
      expect(state.archived.groups).toEqual([]);
      expect(await db.getSetting('archived')).not.toContain(g.id);
    });

    test('archiving keeps the pin when saving the archive fails', async () => {
      await add('s', 'bellbird');
      await ws.setState('s', 'done');
      await ws.setPinned('session', 's', true);
      await expect(new Workspace(replacing(db, { putSetting: boom })).setArchived('session', 's', true)).rejects.toThrow('boom');
      expect(await db.listPins()).toHaveLength(1);
      expect((await ws.state()).archived.sessions).toEqual([]);
    });

    test('archiving a session takes the sessions under it along, pins and all, and restoring it brings them back', async () => {
      await add('o', 'bellbird');
      const { children } = await ws.delegate('o', [{ projectId: 'bellbird', brief: 'Part one' }]);
      const child = children[0]!.id;
      await add('other', 'bellbird');
      for (const id of ['o', child, 'other']) await ws.setState(id, 'done');
      await ws.setPinned('session', child, true);
      await ws.setArchived('session', 'o', true);
      const gone = await ws.state();
      expect(gone.sessions.map((s) => s.id)).toEqual(['other']);
      expect(gone.archived.sessions.map((s) => s.id).sort()).toEqual(['o', child].sort());
      expect(await db.listPins()).toEqual([]);
      await ws.setArchived('session', 'o', false);
      const back = await ws.state();
      expect(back.archived.sessions).toEqual([]);
      expect(back.sessions.map((s) => s.id).sort()).toEqual(['o', child, 'other'].sort());
    });

    test('restoring a session leaves one under it that was archived by itself before', async () => {
      await add('o', 'bellbird');
      const { children } = await ws.delegate('o', [{ projectId: 'bellbird', brief: 'Part one' }, { projectId: 'bellbird', brief: 'Part two' }]);
      const [first, second] = children.map((c) => c.id) as [string, string];
      for (const id of ['o', first, second]) await ws.setState(id, 'done');
      await ws.setArchived('session', first, true);
      await ws.setArchived('session', 'o', true);
      expect((await ws.state()).sessions).toEqual([]);
      await ws.setArchived('session', 'o', false);
      const back = await ws.state();
      expect(back.sessions.map((s) => s.id).sort()).toEqual(['o', second].sort());
      expect(back.archived.sessions.map((s) => s.id)).toEqual([first]);
    });

    test('the archive plan reaches past a delegate that is out of sight and leaves that one as it is, and `only` archives no more than it names', async () => {
      await add('o', 'bellbird');
      const { children } = await ws.delegate('o', [{ projectId: 'bellbird', brief: 'Middle' }]);
      const middle = children[0]!.id;
      const grandchild = (await ws.delegate(middle, [{ projectId: 'bellbird', brief: 'Leaf' }])).children[0]!.id;
      for (const id of ['o', middle, grandchild]) await ws.setState(id, 'done');
      // The middle one goes out of sight with its group; the leaf stays in sight elsewhere.
      const hidden = await ws.addGroup('Put away');
      await ws.moveSession(middle, hidden.id);
      await ws.moveSession(grandchild, null);
      await ws.setArchived('group', hidden.id, true);
      expect((await ws.state()).sessions.map((s) => s.id).sort()).toEqual(['o', grandchild].sort());
      // The middle one is hidden with its group: it is walked through, and gets no flag (or script) of its own.
      expect((await ws.archivePlan('o')).ids.sort()).toEqual(['o', grandchild].sort());
      expect((await ws.archivePlan('o', { alone: true })).ids).toEqual(['o']);
      // A window is not sent the links through the middle one, so it reads the plan, once for all it picked.
      expect((await ws.view()).links).toEqual([]);
      expect(await ws.archivePlans(['o', grandchild])).toEqual({ o: ['o', grandchild], [grandchild]: [grandchild] });
      // The merged session's clean-up archives it alone.
      await ws.setArchived('session', 'o', true, { only: ['o'] });
      expect((await ws.state()).sessions.map((s) => s.id)).toEqual([grandchild]);
      expect((await ws.archivePlan(grandchild)).ids).toEqual([grandchild]);
      // Archived again in full, the leaf goes too; the middle one still comes back with its group alone.
      await ws.setArchived('session', 'o', false);
      await ws.setArchived('session', 'o', true);
      expect((await ws.state()).sessions).toEqual([]);
      expect(JSON.parse((await db.getSetting('archived'))!).sessions.sort()).toEqual(['o', grandchild].sort());
      await ws.setArchived('group', hidden.id, false);
      expect((await ws.state()).sessions.map((s) => s.id)).toEqual([middle]);
    });

    test('a session is not archived while one under it is still working, and nothing is', async () => {
      await add('o', 'bellbird');
      const { children } = await ws.delegate('o', [{ projectId: 'bellbird', brief: 'Part one' }]);
      await ws.setState('o', 'done');
      await ws.setState(children[0]!.id, 'running');
      await expect(ws.setArchived('session', 'o', true)).rejects.toThrow(/is still working\. Stop it before archiving/);
      await expect(ws.archivePlan('o')).rejects.toThrow(/is still working\. Stop it before archiving/);
      expect((await ws.state()).archived.sessions).toEqual([]);
    });

    test('unpinning a session unpins the sessions under it, and leaves other pins alone', async () => {
      await add('o', 'bellbird');
      const { children } = await ws.delegate('o', [{ projectId: 'bellbird', brief: 'Part one' }]);
      await add('other', 'bellbird');
      for (const id of ['o', children[0]!.id, 'other']) await ws.setPinned('session', id, true);
      await ws.setPinned('session', 'o', false);
      expect((await db.listPins()).map((p) => p.id)).toEqual(['other']);
    });

    test('unpinning a lead pinned before its workstream existed clears member and nested pins', async () => {
      await add('o', 'bellbird');
      await add('unrelated', 'bellbird');
      await ws.setPinned('session', 'o', true);
      const { children, workstream } = await ws.delegate('o', [{ projectId: 'platform', brief: 'Across projects' }]);
      expect(workstream?.sessionIds[0]).toBe('o');
      const child = children[0]!.id;
      const nested = (await ws.delegate(child, [{ projectId: 'platform', brief: 'Nested' }])).children[0]!.id;
      const transferred = await ws.handoff(child, { projectId: 'bellbird', summary: 'Transferred' });
      await ws.addBackToWorkstream(workstream!.id, transferred.id, 3);
      for (const id of [child, nested, transferred.id, 'unrelated']) await ws.setPinned('session', id, true);
      await ws.setPinned('session', 'o', false);
      expect((await db.listPins()).map((p) => p.id)).toEqual(['unrelated']);
    });

    test('pinning refuses an unknown item and unpinning one not pinned changes nothing', async () => {
      let changes = 0;
      ws.onChange(() => changes++);
      await expect(ws.setPinned('project', 'nope', true)).rejects.toThrow(/No such project/);
      await expect(ws.setPinned('group', 'nope', true)).rejects.toThrow(/No such group/);
      await ws.setPinned('session', 'nope', false);
      expect(changes).toBe(0);
      await ws.setPinned('project', 'docs', true);
      expect(await db.listPins()).toMatchObject([{ kind: 'project', id: 'docs' }]);
    });

    test('deleting a workstream that does not exist is refused', async () => {
      await expect(ws.deleteWorkstream('nope')).rejects.toThrow(/No such workstream/);
    });

    test('resuming a workstream deleted meanwhile reports no change', async () => {
      await add('o', 'bellbird');
      const { workstream, children } = await ws.delegate('o', [{ projectId: 'platform', brief: 'a' }]);
      await Promise.all(['o', children[0]!.id].map((id) => ws.setState(id, 'done')));
      await ws.archiveWorkstream(workstream!.id);
      const seen = await db.listWorkstreams();
      await ws.deleteWorkstream(workstream!.id);
      const stale = new Workspace(replacing(db, { listWorkstreams: async () => seen }));
      let changes = 0;
      stale.onChange(() => changes++);
      expect(await stale.resumeWorkstreamOf(children[0]!.id)).toBe(false);
      expect(changes).toBe(0);
    });
  });

  test('the account’s arrangement is kept and taken through the facade: the book, groups, membership, tags, titles and orders (Matt, 2026-11-29)', async () => {
    await add('garden', 'bellbird');
    await add('lawn', 'bellbird');
    expect(await ws.arrangement.book()).toBeNull();
    await ws.arrangement.setElsewhere({ 's|away|title': 'On the laptop' });
    expect((await ws.arrangement.book())!['s|away|title']![1]).toBe('On the laptop');

    const group = { id: 'g-release', name: 'Release', auto: false, createdAt: 5, projectId: 'bellbird', archived: true };
    await ws.arrangement.take({
      groups: { put: [group], remove: [] },
      sessions: [{ id: 'garden', groupId: 'g-release', tags: ['release'], title: 'Checkout' }, { id: 'nowhere', title: 'x' }],
      orders: { order: ['lawn', 'g-release'], projectOrder: ['docs', 'bellbird'] },
      colours: null,
      dismissed: null,
      archives: [],
    });
    const state = await ws.state();
    expect(state.archived.groups.map((g) => g.id)).toEqual(['g-release']);
    expect(state.archived.sessions.find((s) => s.id === 'garden')).toMatchObject({ groupId: 'g-release', tags: ['release'], title: 'Checkout' });
    expect(await ws.arrangement.orders()).toMatchObject({ order: ['lawn', 'g-release'], projectOrder: ['docs', 'bellbird'] });
    expect((await ws.arrangement.local()).groups).toEqual([group]);

    await ws.arrangement.take({ groups: { put: [], remove: ['g-release'] }, sessions: [], orders: null, colours: null, dismissed: null, archives: [] });
    expect((await ws.state()).groups).toEqual([]);
    expect((await ws.arrangement.local()).sessions.find((s) => s.id === 'garden')!.groupId).toBeNull();
  });
});

describe('buildTree', () => {
  test('never drops a row when links form a cycle', () => {
    const links = [
      { id: '1', parentId: 'a', childId: 'b', kind: 'handoff' as const },
      { id: '2', parentId: 'b', childId: 'a', kind: 'handoff' as const },
    ];
    const flat = (nodes: ReturnType<typeof buildTree>): string[] => nodes.flatMap((n) => [n.sessionId, ...flat(n.children)]);
    expect(flat(buildTree(['a', 'b'], links)).sort()).toEqual(['a', 'b']);
  });
});

// An imported session (docs/designs/import.md, section 5), the same on every provider.
describe.each([
  ['sqlite', () => sqlitePersistence(':memory:')],
  ['memory', () => memoryPersistence()],
])('imported sessions on %s', (_name, makeDb) => {
  const DAY = 86_400_000;
  const NOW = 400 * DAY;
  const CARRIED = { agentSessionId: 'copy-1', settings: { model: '', permission: 'ask' as const }, worktree: null };
  let db: Persistence;
  let ws: Workspace;

  beforeEach(async () => {
    db = makeDb();
    ws = new Workspace(db, () => NOW);
    await ws.addProject({ id: 'shop', name: 'Shop', path: '/repos/shop', isGit: true });
  });

  const detail = (text: string): StoredDetail => ({ messages: [{ id: 'u1', author: 'you', time: '', text }], files: [], agentOutput: '', kestrelTools: 'unknown' });
  const imported = (sourceId: string, extra: Partial<ImportedSession> = {}): ImportedSession => ({
    agent: 'claude',
    title: `Found ${sourceId}`,
    startedIn: 'shop',
    startedFolderId: null,
    createdAt: 10 * DAY,
    lastActivityAt: 12 * DAY,
    importedFrom: { origin: 'Claude Code', id: sourceId, at: NOW, importId: 'imp-1' },
    archived: false,
    detail: detail(`what ${sourceId} asked`),
    ...extra,
  });
  const snapshot = async () => ({
    sessions: await db.listSessions(),
    details: await Promise.all((await db.listSessions()).map((s) => db.getDetail(s.id))),
    pins: await db.listPins(),
    // What is archived, as it reads: an empty list written back is the same as none.
    archived: sanitizeArchived(JSON.parse((await db.getSetting('archived')) ?? 'null')),
  });

  test('keeps where it came from, its own dates, its conversation, and no agent conversation', async () => {
    const session = (await ws.addImported(imported('src-1')))!;
    const stored = (await db.getSession(session.id))!;
    expect(stored.importedFrom).toEqual({ origin: 'Claude Code', id: 'src-1', at: NOW, importId: 'imp-1' });
    expect(stored).toMatchObject({ agent: 'claude', title: 'Found src-1', state: 'done', startedIn: 'shop', landedIn: null, worktreePath: null, branch: null, createdAt: 10 * DAY, lastActivityAt: 12 * DAY });
    const conversation = (await db.getDetail(session.id))!;
    expect(conversation.messages.map((m) => m.text)).toEqual(['what src-1 asked']);
    expect(conversation.agentSessionId).toBeUndefined();
    expect(await db.importedSession('claude', 'src-1')).toEqual(stored);
    expect(await db.importedSession('codex', 'src-1')).toBeNull();
  });

  test('a compaction’s markers go at the top of the conversation once, with the mark that it was looked at (design section 3)', async () => {
    const session = (await ws.addImported(imported('src-1')))!;
    const marker: ChatMessage = { id: 'compacted-s1', author: 'agent', time: '', text: '', compacted: { agent: 'claude' } };
    expect(await ws.addCompactionMarkers(session.id, [marker], NOW + 5)).toBe(true);
    expect((await db.getSession(session.id))!.importedFrom).toMatchObject({ compactionChecked: NOW + 5 });
    expect((await db.getDetail(session.id))!.messages.map((m) => m.id)).toEqual(['compacted-s1', 'u1']);
    // Looked at already: nothing more, whoever asks.
    expect(await ws.addCompactionMarkers(session.id, [{ ...marker, id: 'compacted-s2' }], NOW + 9)).toBe(false);
    expect((await db.getDetail(session.id))!.messages.map((m) => m.id)).toEqual(['compacted-s1', 'u1']);
    expect((await db.getSession(session.id))!.importedFrom!.compactionChecked).toBe(NOW + 5);
    // Not compacted: only the mark.
    const plain = (await ws.addImported(imported('src-2')))!;
    expect(await ws.addCompactionMarkers(plain.id, [], NOW + 6)).toBe(false);
    expect((await db.getSession(plain.id))!.importedFrom!.compactionChecked).toBe(NOW + 6);
    expect((await db.getDetail(plain.id))!.messages.map((m) => m.id)).toEqual(['u1']);
    // Marked at import: kept as it is.
    const checked = (await ws.addImported(imported('src-3', { importedFrom: { origin: 'Claude Code', id: 'src-3', at: NOW, importId: 'imp-1', compactionChecked: NOW } })))!;
    expect((await db.getSession(checked.id))!.importedFrom!.compactionChecked).toBe(NOW);
    expect(await ws.addCompactionMarkers('mine', [marker], NOW)).toBe(false);
  });

  test('keeps the source’s folder, branch and star, which the imported rows and the card show', async () => {
    const source = { origin: 'Codex' as const, id: 'src-9', folder: '/repos/shop/app', branch: 'apple-sign-in', starred: true as const, at: NOW, importId: 'imp-1' };
    const session = (await ws.addImported(imported('src-9', { agent: 'codex', importedFrom: source })))!;
    expect((await db.getSession(session.id))!.importedFrom).toEqual(source);
    // None of them: nothing is stored for them, and nothing reads back.
    const plain = (await ws.addImported(imported('src-10')))!;
    expect((await db.getSession(plain.id))!.importedFrom).toEqual({ origin: 'Claude Code', id: 'src-10', at: NOW, importId: 'imp-1' });
  });

  test('importing twice makes one session, and the store refuses a second of the same agent and source id', async () => {
    expect(await ws.addImported(imported('src-1'))).not.toBeNull();
    expect(await ws.addImported(imported('src-1', { title: 'Again', importedFrom: { origin: 'Claude Desktop', id: 'src-1', at: NOW, importId: 'imp-2' } }))).toBeNull();
    expect((await db.listSessions()).filter((s) => s.importedFrom)).toHaveLength(1);
    const twin = { ...(await db.importedSession('claude', 'src-1'))!, id: 'other' };
    await expect(db.insertSession(twin)).rejects.toThrow();
    // The same source id from another agent is another session.
    expect(await ws.addImported(imported('src-1', { agent: 'codex' }))).not.toBeNull();
  });

  test('sorts by its own dates under the recency rule: below a session active since, above one active before', async () => {
    await ws.addSession({ id: 'today', title: 'Today', agent: 'claude', startedIn: 'shop', state: 'done' });
    const old = (await ws.addImported(imported('src-old', { lastActivityAt: 12 * DAY })))!;
    const state = await ws.state();
    const order = [...state.sessions].sort((a, b) => moreRecent(recencyOf(a), recencyOf(b))).map((s) => s.id);
    expect(order).toEqual(['today', old.id]);
    // Its activity is the source's, not the import's.
    expect(activityAt(state.sessions.find((s) => s.id === old.id)!)).toBe(12 * DAY);
  });

  test('filing lists it under its project as started, never landed; with no project, unscoped', async () => {
    const inShop = (await ws.addImported(imported('src-1')))!;
    const nowhere = (await ws.addImported(imported('src-2', { startedIn: null })))!;
    const state = await ws.state();
    expect(state.sessions.find((s) => s.id === inShop.id)!.filing).toEqual({ projectId: 'shop', status: 'started', discarded: false });
    expect(state.sessions.find((s) => s.id === nowhere.id)!.filing).toEqual({ projectId: null, status: 'unscoped', discarded: false });
  });

  test('arrives archived when the source says so', async () => {
    const session = (await ws.addImported(imported('src-1', { archived: true })))!;
    const state = await ws.state();
    expect(state.sessions.some((s) => s.id === session.id)).toBe(false);
    expect(state.archived.sessions.map((s) => s.id)).toEqual([session.id]);
  });

  test('with no project is drawn under IMPORTED until it is continued, and only once; continuing it is for good', async () => {
    const session = (await ws.addImported(imported('src-1', { startedIn: null })))!;
    // Matched to a project at import: under that project from the start (Matt, 2026-11-29).
    const matched = (await ws.addImported(imported('src-2')))!;
    await ws.addSession({ id: 'mine', title: 'Mine', agent: 'claude', startedIn: 'shop' });
    let view = (await ws.state()).sessions.find((s) => s.id === session.id)!;
    expect(inImported(view)).toBe(true);
    expect(inImported((await ws.state()).sessions.find((s) => s.id === matched.id)!)).toBe(false);
    expect([...importedIds((await ws.state()).sessions)]).toEqual([session.id]);
    await ws.markImportContinued(session.id, CARRIED);
    view = (await ws.state()).sessions.find((s) => s.id === session.id)!;
    expect(inImported(view)).toBe(false);
    expect(isImported(view)).toBe(true);
    expect(view.importedFrom!.continuedAt).toBe(NOW);
    expect(importedIds((await ws.state()).sessions).size).toBe(0);
    // A later call is refused and changes nothing.
    await expect(ws.markImportContinued(session.id, { ...CARRIED, agentSessionId: 'other' })).rejects.toThrow(/carried on in Kestrel already/);
    expect((await db.getSession(session.id))!.importedFrom!.continuedAt).toBe(NOW);
    expect((await db.getDetail(session.id))!.agentSessionId).toBe('copy-1');
  });

  test('continuing stores the copy, the mode, the worktree and continuedAt in one write, keeping the conversation', async () => {
    const session = (await ws.addImported(imported('src-1')))!;
    const before = (await db.getDetail(session.id))!;
    expect(before.agentSessionId).toBeUndefined();
    await ws.markImportContinued(session.id, { ...CARRIED, worktree: { path: '/wt/shop-1', branch: 'kestrel/x-1' } });
    const after = (await db.getDetail(session.id))!;
    expect(after.messages).toEqual(before.messages);
    expect(after.agentSessionId).toBe('copy-1');
    expect(after.settings).toEqual(CARRIED.settings);
    expect(await db.getSession(session.id)).toMatchObject({ worktreePath: '/wt/shop-1', branch: 'kestrel/x-1' });
    await ws.addSession({ id: 'mine', title: 'Mine', agent: 'claude', startedIn: 'shop' });
    await expect(ws.markImportContinued('mine', CARRIED)).rejects.toThrow(/was not imported/);
  });

  test('Undo leaves the store as it was, and takes nothing of another import', async () => {
    await ws.addSession({ id: 'mine', title: 'Mine', agent: 'claude', startedIn: 'shop' });
    const other = (await ws.addImported(imported('src-0', { importedFrom: { origin: 'Codex', id: 'src-0', at: NOW, importId: 'imp-0' }, agent: 'codex' })))!;
    const before = await snapshot();
    const a = (await ws.addImported(imported('src-1')))!;
    const b = (await ws.addImported(imported('src-2', { archived: true })))!;
    await ws.setPinned('session', a.id, true);
    expect(await ws.removeImport('imp-1')).toEqual({ removed: [a.id, b.id], kept: [] });
    expect(await snapshot()).toEqual(before);
    expect((await ws.state()).sessions.map((s) => s.id).sort()).toEqual(['mine', other.id].sort());
    // Importing them again after Undo brings them in again.
    expect(await ws.addImported(imported('src-1'))).not.toBeNull();
  });

  test('Undo keeps one that was continued: it is an ordinary session now', async () => {
    const a = (await ws.addImported(imported('src-1')))!;
    const b = (await ws.addImported(imported('src-2')))!;
    await ws.markImportContinued(b.id, CARRIED);
    expect(await ws.removeImport('imp-1')).toEqual({ removed: [a.id], kept: [b.id] });
    expect(await db.getSession(b.id)).not.toBeNull();
  });

  test('filing takes one out of IMPORTED, or out of the project it was matched to, into a project or with no project', async () => {
    await ws.addProject({ id: 'docs', name: 'Docs', path: '/repos/docs', isGit: true });
    const matched = (await ws.addImported(imported('src-1')))!;
    const loose = (await ws.addImported(imported('src-2', { startedIn: null })))!;
    // Being matched by its folder is not filing, but it is a project: only the loose one is under IMPORTED.
    expect([...importedIds((await ws.state()).sessions)]).toEqual([loose.id]);
    expect((await db.getSession(matched.id))!.importedFrom!.filedAt).toBeUndefined();
    const before = await ws.fileImported([matched.id, loose.id], 'docs');
    expect(before).toEqual([
      { id: matched.id, projectId: 'shop', folderId: null, filedAt: null },
      { id: loose.id, projectId: null, folderId: null, filedAt: null },
    ]);
    const state = await ws.state();
    const filed = state.sessions.find((s) => s.id === loose.id)!;
    expect(filed.importedFrom!.filedAt).toBe(NOW);
    expect(filed.filing).toEqual({ projectId: 'docs', status: 'started', discarded: false });
    expect(filed.startedFolderId).toBe((await db.listProjects()).find((p) => p.id === 'docs')!.folders[0]!.id);
    expect(importedIds(state.sessions).size).toBe(0);
    // Filed with no project: drawn with the sessions of no project, not under IMPORTED.
    await ws.fileImported([matched.id], null);
    const none = (await ws.state()).sessions.find((s) => s.id === matched.id)!;
    expect(none.filing).toEqual({ projectId: null, status: 'unscoped', discarded: false });
    expect(inImported(none)).toBe(false);
  });

  test('matched at import and moved by hand to no project, it is in SESSIONS; Undo puts it back in its project', async () => {
    const matched = (await ws.addImported(imported('src-1')))!;
    const before = await ws.fileImported([matched.id], null);
    expect(before).toEqual([{ id: matched.id, projectId: 'shop', folderId: null, filedAt: null }]);
    const moved = (await ws.state()).sessions.find((s) => s.id === matched.id)!;
    expect(moved.startedIn).toBeNull();
    expect(inImported(moved)).toBe(false);
    await ws.unfileImported(before);
    const back = (await ws.state()).sessions.find((s) => s.id === matched.id)!;
    expect(back.filing).toEqual({ projectId: 'shop', status: 'started', discarded: false });
    expect(back.importedFrom!.filedAt).toBeUndefined();
    expect(inImported(back)).toBe(false);
  });

  test('Undo of filing one from IMPORTED, into a project or none, puts it back under IMPORTED', async () => {
    await ws.addProject({ id: 'docs', name: 'Docs', path: '/repos/docs', isGit: true });
    const a = (await ws.addImported(imported('src-1', { startedIn: null })))!;
    const b = (await ws.addImported(imported('src-2', { startedIn: null })))!;
    const intoDocs = await ws.fileImported([a.id], 'docs');
    const intoNone = await ws.fileImported([b.id], null);
    expect(importedIds((await ws.state()).sessions).size).toBe(0);
    await ws.unfileImported(intoDocs);
    await ws.unfileImported(intoNone);
    expect([...importedIds((await ws.state()).sessions)].sort()).toEqual([a.id, b.id].sort());
  });

  test('Undo of a filing puts back exactly what was there, project and filed state', async () => {
    const a = (await ws.addImported(imported('src-1')))!;
    const b = (await ws.addImported(imported('src-2', { startedIn: null })))!;
    const was = await db.listSessions();
    const before = await ws.fileImported([a.id, b.id], null);
    await ws.unfileImported(before);
    const after = await db.listSessions();
    expect(after.map(({ updatedAt: _u, ...rest }) => rest)).toEqual(was.map(({ updatedAt: _u, ...rest }) => rest));
    // a is back in its project, b back under IMPORTED.
    expect([...importedIds((await ws.state()).sessions)]).toEqual([b.id]);
  });

  test('filing refuses, with the reason, a session that was not imported or was continued, and changes none of the set', async () => {
    const a = (await ws.addImported(imported('src-1')))!;
    const b = (await ws.addImported(imported('src-2')))!;
    await ws.addSession({ id: 'mine', title: 'Mine', agent: 'claude', startedIn: 'shop' });
    await expect(ws.fileImported([a.id, 'mine'], null)).rejects.toThrow(/"Mine" was not imported/);
    await ws.markImportContinued(b.id, CARRIED);
    await expect(ws.fileImported([a.id, b.id], null)).rejects.toThrow(/carried on in Kestrel/);
    await expect(ws.unfileImported([{ id: b.id, projectId: null, folderId: null, filedAt: null }])).rejects.toThrow(/carried on in Kestrel/);
    await expect(ws.fileImported([a.id], 'gone')).rejects.toThrow(/No such project/);
    expect((await db.getSession(a.id))!).toMatchObject({ startedIn: 'shop' });
    expect((await db.getSession(a.id))!.importedFrom!.filedAt).toBeUndefined();
  });

  test('Undo of the import still removes one that was filed but not continued', async () => {
    const a = (await ws.addImported(imported('src-1')))!;
    await ws.fileImported([a.id], null);
    expect(await ws.removeImport('imp-1')).toEqual({ removed: [a.id], kept: [] });
  });

  test('lists every agent conversation id it holds, archived sessions included, and none for an imported one', async () => {
    await ws.addSession({ id: 'mine', title: 'Mine', agent: 'claude', startedIn: 'shop' });
    await ws.setDetail('mine', { agentSessionId: 'agent-a' });
    await ws.addSession({ id: 'old', title: 'Old', agent: 'codex', startedIn: 'shop', state: 'done' });
    await ws.setDetail('old', { agentSessionId: 'agent-b' });
    await ws.setArchived('session', 'old', true);
    await ws.addSession({ id: 'none', title: 'None', agent: 'claude', startedIn: 'shop' });
    await ws.setDetail('none', { agentSessionId: null });
    await ws.addImported(imported('src-1'));
    expect((await ws.knownAgentSessionIds()).sort()).toEqual(['agent-a', 'agent-b']);
  });

  test('keeps every agent id it was given as its own, a fork remembered before any session holds it, and reads them without the conversations', async () => {
    await ws.addSession({ id: 'mine', title: 'Mine', agent: 'claude', startedIn: 'shop' });
    await ws.setDetail('mine', { agentSessionId: 'agent-a' });
    await ws.rememberAgentSessionId('fork-1');
    await ws.rememberAgentSessionId('fork-1');
    // A session deleted since was Kestrel's own: its conversation is never offered for import either.
    await ws.deleteSession('mine');
    const getDetail = vi.spyOn(db, 'getDetail');
    expect((await ws.knownAgentSessionIds()).sort()).toEqual(['agent-a', 'fork-1']);
    expect(getDetail).not.toHaveBeenCalled();
  });
});

describe.each([
  ['sqlite', () => sqlitePersistence(':memory:')],
  ['memory', () => memoryPersistence()],
])('rename, archive and delete on %s', (_name, makeDb) => {
  const make = async () => {
    const ws = new Workspace(makeDb());
    const project = await ws.addProject({ name: 'Wren', path: '/tmp/wren', isGit: true });
    const group = await ws.addGroup('Launch');
    const a = await ws.addSession({ title: 'First', agent: 'claude', startedIn: project.id, groupId: null, state: 'done', note: '' });
    const b = await ws.addSession({ title: 'Second', agent: 'claude', startedIn: null, groupId: group.id, state: 'done', note: '' });
    return { ws, project, group, a, b };
  };
  test('renames a session and a project, and refuses an empty name', async () => {
    const { ws, project, a } = await make();
    await ws.renameSession(a.id, '  Better name ');
    await ws.renameProject(project.id, 'Wren app');
    const state = await ws.state();
    expect(state.sessions.find((s) => s.id === a.id)!.title).toBe('Better name');
    expect(state.projects[0]!.name).toBe('Wren app');
    await expect(ws.renameSession(a.id, '   ')).rejects.toThrow(/needs a name/);
    await expect(ws.renameProject('nope', 'x')).rejects.toThrow(/No such project/);
  });
  test('keeps when a turn started and ended, and where it ends in the agent’s conversation, with the conversation', async () => {
    const { ws, a } = await make();
    const messages = [
      { id: 'u1', author: 'you' as const, time: '15:40', text: 'go', sentAt: 1_000, turnEndedAt: 135_000, forkPoint: 'uuid-1' },
      { id: 'm1', author: 'agent' as const, time: '15:42', text: 'Done.' },
    ];
    await ws.setDetail(a.id, { messages });
    expect((await ws.storedDetail(a.id))!.messages).toEqual(messages);
  });
  test('archiving a session takes it out of every list and restoring brings it back', async () => {
    const { ws, a } = await make();
    await ws.setArchived('session', a.id, true);
    let state = await ws.state();
    expect(state.sessions.map((s) => s.title)).toEqual(['Second']);
    expect(state.archived.sessions.map((s) => s.title)).toEqual(['First']);
    expect(Object.values(state.trees).flat().map((n) => n.sessionId)).not.toContain(a.id);
    await ws.setArchived('session', a.id, false);
    state = await ws.state();
    expect(state.sessions).toHaveLength(2);
    expect(state.archived.sessions).toEqual([]);
  });
  test('archiving a project or a group hides its sessions with it', async () => {
    const { ws, project, group } = await make();
    await ws.setArchived('project', project.id, true);
    await ws.setArchived('group', group.id, true);
    const state = await ws.state();
    expect(state.projects).toEqual([]);
    expect(state.groups).toEqual([]);
    expect(state.sessions).toEqual([]);
    expect(state.archived).toMatchObject({ projects: [{ name: 'Wren' }], groups: [{ name: 'Launch' }] });
    expect(state.archived.sessions.map((s) => s.title).sort()).toEqual(['First', 'Second']);
  });
  test('a project\'s agent setup defaults to settings on and no MCP servers, and remembers what is chosen', async () => {
    const { ws, project } = await make();
    expect(await ws.projectSetup(project.id)).toEqual({ inherits: true, setup: { loadSettings: true, mcpServers: [] } });
    expect(await ws.projectSetup(null)).toEqual({ inherits: true, setup: { loadSettings: true, mcpServers: [] } });
    await ws.setProjectSetup(project.id, { loadSettings: false, mcpServers: ['notes', 'notes', 7] });
    expect(await ws.projectSetup(project.id)).toEqual({ inherits: false, setup: { loadSettings: false, mcpServers: ['notes'] } });
    await expect(ws.setProjectSetup('nope', {})).rejects.toThrow(/No such project/);
  });
  test('defaults are set once and every project follows them until it is given its own setup', async () => {
    const { ws, project } = await make();
    const other = await ws.addProject({ name: 'Other', path: '/tmp/other', isGit: true });
    await ws.setDefaultSetup({ loadSettings: true, mcpServers: ['memory', 'notes'] });
    expect((await ws.projectSetup(project.id)).setup.mcpServers).toEqual(['memory', 'notes']);
    expect((await ws.projectSetup(null)).setup.mcpServers).toEqual(['memory', 'notes']);
    // One project takes its own setup; the other still follows the defaults when they change.
    await ws.setProjectSetup(project.id, { loadSettings: true, mcpServers: ['notes'] });
    await ws.setDefaultSetup({ loadSettings: true, mcpServers: ['memory'] });
    expect(await ws.projectSetup(project.id)).toEqual({ inherits: false, setup: { loadSettings: true, mcpServers: ['notes'] } });
    expect(await ws.projectSetup(other.id)).toEqual({ inherits: true, setup: { loadSettings: true, mcpServers: ['memory'] } });
    // Back on the defaults.
    await ws.setProjectSetup(project.id, null);
    expect(await ws.projectSetup(project.id)).toEqual({ inherits: true, setup: { loadSettings: true, mcpServers: ['memory'] } });
  });
  test('refuses to archive something with a session still working', async () => {
    const { ws, project, a } = await make();
    await ws.setState(a.id, 'running');
    await expect(ws.setArchived('session', a.id, true)).rejects.toThrow(/still working/);
    await expect(ws.setArchived('project', project.id, true)).rejects.toThrow(/still working/);
  });
  test('deleting a session removes it, its links, and its place in the archive', async () => {
    const { ws, project, a } = await make();
    const child = await ws.handoff(a.id, { projectId: project.id, summary: 'carry on' });
    await ws.setArchived('session', a.id, true);
    await ws.deleteSession(a.id);
    const state = await ws.state();
    expect([...state.sessions, ...state.archived.sessions].map((s) => s.id)).not.toContain(a.id);
    expect(state.links).toEqual([]);
    expect(state.sessions.map((s) => s.id)).toContain(child.id);
    await expect(ws.deleteSession(a.id)).rejects.toThrow(/No such session/);
  });
});

// Kestrel's own MCP servers (mcp-servers/): the list through the facade on every provider, the values
// sealed apart, and which servers each kind of session is handed.
describe.each([
  ['sqlite', () => sqlitePersistence(':memory:')],
  ['memory', () => memoryPersistence()],
])('MCP servers on %s', (_name, makeDb) => {
  const TOKEN = 'n8n_live_9f8e7d6c5b4a';
  const make = async () => {
    const db = makeDb();
    const ws = new Workspace(db);
    const secrets = memorySecrets();
    const store = new McpServerStore(db, secrets);
    const wren = await ws.addProject({ name: 'Wren', path: '/tmp/wren', isGit: true });
    const other = await ws.addProject({ name: 'Other', path: '/tmp/other', isGit: true });
    return { db, ws, secrets, store, wren, other };
  };
  const n8n = (over: object = {}) => ({ name: 'n8n', kind: 'http', url: 'https://n8n.example.com/mcp', headers: [{ key: 'Authorization', value: `Bearer ${TOKEN}` }], ...over });
  const none = () => [];

  test('adds, lists, changes and removes a server; its value is sealed apart and never shown', async () => {
    const { db, secrets, store } = await make();
    const added = await store.save(null, n8n());
    expect(added.headers).toEqual([{ key: 'Authorization', secret: true, set: true }]);
    expect(JSON.stringify(await store.list())).not.toContain(TOKEN);
    expect(await db.getSetting(MCP_SERVERS_KEY)).not.toContain(TOKEN);
    expect(await secrets.read()).toEqual({ n8n: { 'header:Authorization': `Bearer ${TOKEN}` } });
    // A change that leaves the secret empty keeps it.
    await store.save('n8n', n8n({ url: 'https://n8n.example.com/mcp2', headers: [{ key: 'Authorization' }] }));
    expect((await store.view('n8n')).url).toBe('https://n8n.example.com/mcp2');
    expect((await secrets.read()).n8n).toEqual({ 'header:Authorization': `Bearer ${TOKEN}` });
    await expect(store.save(null, n8n())).rejects.toThrow(/already an MCP server named n8n/);
    await expect(store.save('n8n', n8n({ name: 'n9n' }))).rejects.toThrow(/name cannot be changed/);
    await store.remove('n8n');
    expect((await store.list()).servers).toEqual([]);
    expect(await secrets.read()).toEqual({});
    await expect(store.remove('n8n')).rejects.toThrow(/No MCP server named n8n/);
  });

  test('a server for every project is switched on in the defaults and in each project’s own setup, and off when it leaves', async () => {
    const { ws, store, wren, other } = await make();
    await ws.setProjectSetup(wren.id, { loadSettings: true, mcpServers: ['notes'] });
    await store.save(null, n8n());
    expect((await ws.projectSetup(null)).setup.mcpServers).toEqual(['n8n']);
    expect((await ws.projectSetup(wren.id)).setup.mcpServers).toEqual(['notes', 'n8n']);
    expect((await ws.projectSetup(other.id)).inherits).toBe(true);
    // Moved to one project: off in every list.
    await store.save('n8n', n8n({ projectId: other.id }));
    expect((await ws.projectSetup(wren.id)).setup.mcpServers).toEqual(['notes']);
    expect((await ws.projectSetup(null)).setup.mcpServers).toEqual([]);
  });

  test('which servers each kind of session is handed', async () => {
    const { ws, store, wren, other } = await make();
    await store.save(null, n8n());
    await store.save(null, { name: 'wren-db', kind: 'stdio', command: 'wren-db-mcp', projectId: wren.id, env: [{ key: 'DB_PASSWORD', value: 'pw-1234' }] });
    await store.save(null, { name: 'feeds', kind: 'sse', url: 'https://feeds.example/sse', projectId: null });
    // Wren switches the default "feeds" off for itself.
    await ws.setProjectSetup(wren.id, { loadSettings: true, mcpServers: ['n8n'] });
    const inWren = await ws.addSession({ title: 'In Wren', agent: 'claude', startedIn: wren.id });
    const noProject = await ws.addSession({ title: 'Loose', agent: 'claude', startedIn: null });
    const review = await ws.addSession({ title: 'Review', agent: 'claude', startedIn: wren.id, review: { key: 'gh:o/r#7', host: 'github', number: 7, sha: 'abc', url: 'https://github.com/o/r/pull/7' } });
    const { children: [child] } = await ws.delegate(inWren.id, [{ projectId: other.id, title: "Child", brief: "Do it" }]);
    const names = async (id: string, project: typeof wren | null) => Object.keys((await sessionServers(ws, store, id, { project, folder: project?.folders[0] ?? null }, none)).mcpServers).sort();
    expect(await names(inWren.id, wren)).toEqual(['n8n', 'wren-db']);
    expect(await names(noProject.id, null)).toEqual(['feeds', 'n8n']);
    // A review of somebody else's pull request gets the default set, not the project's.
    expect(await names(review.id, wren)).toEqual(['feeds', 'n8n']);
    // A child in another project gets its parent's.
    expect(await names(child!.id, other)).toEqual(['n8n', 'wren-db']);
    // A spawned session is an unrelated task: its own project's, not its caller's (M9, Matt 2026-11-24).
    const spawned = await ws.spawn(inWren.id, { projectId: other.id, title: 'Unrelated' });
    expect(await names(spawned.id, other)).toEqual(['feeds', 'n8n']);
    const handed = await sessionServers(ws, store, inWren.id, { project: wren, folder: wren.folders[0] ?? null }, none);
    expect(handed.mcpServers['wren-db']).toEqual({ command: 'wren-db-mcp', args: [], env: { DB_PASSWORD: 'pw-1234' } });
    expect(JSON.stringify(handed.handed)).not.toContain('pw-1234');
  });
});

// A project's instructions and its files' rows (project-material/material.ts), on every provider.
describe.each([
  ['sqlite', () => sqlitePersistence(':memory:')],
  ['memory', () => memoryPersistence()],
])('project instructions and files on %s', (_name, makeDb) => {
  let db: Persistence;
  let ws: Workspace;
  let tick: number;

  beforeEach(async () => {
    tick = 1000;
    db = makeDb();
    ws = new Workspace(db, () => tick++);
    for (const id of ['bellbird', 'platform']) await ws.addProject({ id, name: id, path: `/repos/${id}`, isGit: true });
  });

  const row = (id: string, name: string, addedAt: number, extra: object = {}) => ({ id, name, size: 10, mediaType: 'text/plain', addedAt, sha256: 'a'.repeat(64), ...extra });

  test('keeps instructions per project, with when they changed, and clears them', async () => {
    expect(await ws.projectMaterial.instructions('bellbird')).toBeNull();
    expect(await ws.projectMaterial.setInstructions('bellbird', 'Use pnpm.')).toEqual({ text: 'Use pnpm.', updatedAt: 1000 });
    expect(await db.projectInstructions('bellbird')).toEqual({ text: 'Use pnpm.', updatedAt: 1000 });
    expect(await db.projectInstructions('platform')).toBeNull();
    await ws.projectMaterial.setInstructions('bellbird', 'Use pnpm, never npm.');
    expect(await ws.projectMaterial.instructions('bellbird')).toEqual({ text: 'Use pnpm, never npm.', updatedAt: 1001 });
    expect(await ws.projectMaterial.setInstructions('bellbird', '   \n')).toBeNull();
    expect(await ws.projectMaterial.instructions('bellbird')).toBeNull();
    // Kept as a clearing with its time: on another computer of the account it is the later edit too (issue 92).
    expect(await db.projectInstructions('bellbird')).toEqual({ text: '', updatedAt: 1002 });
    expect(await ws.projectMaterial.stored('bellbird')).toEqual({ text: '', updatedAt: 1002 });
  });

  test('refuses instructions over the limit, for no project, or that are not text, and keeps what was there', async () => {
    await ws.projectMaterial.setInstructions('bellbird', 'Kept.');
    await expect(ws.projectMaterial.setInstructions('bellbird', 'x'.repeat(PROJECT_INSTRUCTIONS_MAX + 1))).rejects.toThrow(/at most 8,000/);
    await expect(ws.projectMaterial.setInstructions('bellbird', 42)).rejects.toThrow(Refused);
    await expect(ws.projectMaterial.setInstructions('nowhere', 'Hi')).rejects.toThrow(/No such project/);
    expect((await ws.projectMaterial.instructions('bellbird'))!.text).toBe('Kept.');
    expect(await ws.projectMaterial.setInstructions('bellbird', 'x'.repeat(PROJECT_INSTRUCTIONS_MAX))).not.toBeNull();
  });

  test('a provider ignores instructions and file rows for a project it does not have', async () => {
    await db.setProjectInstructions('nowhere', { text: 'x', updatedAt: 1 });
    await db.putProjectFile('nowhere', row('f1', 'a.md', 1));
    expect(await db.projectInstructions('nowhere')).toBeNull();
    expect(await db.listProjectFiles('nowhere')).toEqual([]);
  });

  test("keeps file rows apart from the bytes, oldest first, replaced by id, with a removed one's mark", async () => {
    await db.putProjectFile('bellbird', row('f2', 'b.md', 20));
    await db.putProjectFile('bellbird', row('f1', 'a.md', 10));
    await db.putProjectFile('platform', row('f3', 'c.md', 5));
    expect((await db.listProjectFiles('bellbird')).map((f) => f.id)).toEqual(['f1', 'f2']);
    await db.putProjectFile('bellbird', row('f2', 'b.md', 20, { removedAt: 30 }));
    const rows = await db.listProjectFiles('bellbird');
    expect(rows).toEqual([row('f1', 'a.md', 10), row('f2', 'b.md', 20, { removedAt: 30 })]);
    expect(await ws.projectMaterial.files('bellbird')).toEqual([row('f1', 'a.md', 10)]);
    await db.putProjectFile('bellbird', row('f2', 'b.md', 20));
    expect((await db.listProjectFiles('bellbird'))[1]!.removedAt).toBeUndefined();
    expect(await db.deleteProjectFile('bellbird', 'f2')).toBe(true);
    expect(await db.deleteProjectFile('bellbird', 'f2')).toBe(false);
    expect((await db.listProjectFiles('platform')).map((f) => f.id)).toEqual(['f3']);
  });

  test('keeps the add a file row was made by, and never shows it', async () => {
    await db.putProjectFile('bellbird', { ...row('f1', 'a.md', 10), addKey: 'laptop-1|add-1' });
    expect((await db.listProjectFiles('bellbird'))[0]!.addKey).toBe('laptop-1|add-1');
    expect(await ws.projectMaterial.files('bellbird')).toEqual([row('f1', 'a.md', 10)]);
    await db.putProjectFile('bellbird', { ...row('f1', 'a.md', 10), addKey: 'laptop-1|add-1', removedAt: 20 });
    expect((await db.listProjectFiles('bellbird'))[0]).toMatchObject({ addKey: 'laptop-1|add-1', removedAt: 20 });
  });

  test('a write in a transaction that fails is not kept', async () => {
    await expect(db.transaction(async (tx) => {
      await tx.setProjectInstructions('bellbird', { text: 'x', updatedAt: 1 });
      await tx.putProjectFile('bellbird', row('f1', 'a.md', 1));
      throw new Error('no');
    })).rejects.toThrow('no');
    expect(await db.projectInstructions('bellbird')).toBeNull();
    expect(await db.listProjectFiles('bellbird')).toEqual([]);
  });

  test('instructions and file rows go with their project', async () => {
    await ws.projectMaterial.setInstructions('platform', 'Gone with it.');
    await db.putProjectFile('platform', row('f1', 'a.md', 1));
    await ws.removeProject('platform');
    expect(await db.projectInstructions('platform')).toBeNull();
    expect(await db.listProjectFiles('platform')).toEqual([]);
  });

  test('neither is in the state a window is sent', async () => {
    await ws.projectMaterial.setInstructions('bellbird', 'Private to the project page.');
    await db.putProjectFile('bellbird', row('f1', 'secret-plan.md', 1));
    const sent = JSON.stringify(await ws.view());
    expect(sent).not.toContain('Private to the project page.');
    expect(sent).not.toContain('secret-plan.md');
  });
});

// The parts an agent of the book ran (agent-book/parts.ts, shared/agent-parts.ts): one row per session on every
// provider, each fact counted where it happens, and nothing for a session no agent ran.
describe.each([
  ['sqlite', () => sqlitePersistence(':memory:')],
  ['memory', () => memoryPersistence()],
])('agent parts on %s', (_name, makeDb) => {
  let db: Persistence;
  let ws: Workspace;
  let tick: number;

  beforeEach(async () => {
    tick = 1000;
    db = makeDb();
    ws = new Workspace(db, () => tick++);
    await ws.addProject({ id: 'bellbird', name: 'bellbird', path: '/repos/bellbird', isGit: true });
    await ws.addSession({ id: 'ran', title: 'Draw it', agent: 'claude', startedIn: 'bellbird', ranBy: { id: 'a1', version: 3 } });
    await ws.addSession({ id: 'plain', title: 'Fix it', agent: 'claude', startedIn: 'bellbird' });
  });

  test('counts each fact on the part, stamped when it happened, and keeps it apart from the session', async () => {
    const parts = ws.agentParts;
    await parts.tokens('ran', 1200);
    await parts.sentBack('ran');
    await parts.findings('ran', 3);
    await parts.rounds('ran', 2);
    await parts.passedOn('ran');
    await parts.finished('ran');
    await parts.finished('ran');
    await parts.tokens('ran', 300);
    await parts.claims('ran', 3, 1);
    await parts.claims('ran', 2, 0);
    const rows = await db.listAgentParts();
    expect(rows).toEqual([{ session: 'ran', machine: 'local', agent: 'a1', version: 3, project: 'bellbird', at: expect.any(Number), done: true, doneAt: expect.any(Number), sentBack: 1, findings: 3, rounds: 2, fallback: 1, tokens: 1500, claimsTried: 5, claimsFailed: 1 }]);
    // When it finished is the first finish: a second one, and the facts counted after, leave it where it was.
    expect(rows[0]!.doneAt!).toBeLessThan(rows[0]!.at);
  });

  test('counts nothing for a session no agent ran, or one that is gone', async () => {
    await ws.agentParts.finished('plain');
    await ws.agentParts.tokens('nowhere', 10);
    expect(await db.listAgentParts()).toEqual([]);
  });

  test("keeps another computer's part with no session here, and a deleted session's part goes with it", async () => {
    const theirs = { session: 'elsewhere', machine: 'mini', agent: 'a1', version: 2, project: null, at: 5, done: true, sentBack: 0, findings: 1, rounds: 1, fallback: 0, tokens: 9, claimsTried: 3, claimsFailed: 1 };
    await db.putAgentPart(theirs);
    await ws.agentParts.finished('ran');
    expect((await db.listAgentParts()).map((p) => p.session)).toEqual(['ran', 'elsewhere']);
    expect(await db.getAgentPart('elsewhere')).toEqual(theirs);
    await db.deleteSession('ran');
    expect((await db.listAgentParts()).map((p) => p.session)).toEqual(['elsewhere']);
    await db.deleteAgentParts(['elsewhere']);
    expect(await db.listAgentParts()).toEqual([]);
  });

  test('a fact told while a transaction rolls back is not kept', async () => {
    await expect(db.transaction(async (tx) => {
      await tx.putAgentPart({ session: 'ran', machine: 'local', agent: 'a1', version: 3, project: null, at: 1, done: true, sentBack: 0, findings: 0, rounds: 0, fallback: 0, tokens: 0, claimsTried: 0, claimsFailed: 0 });
      throw new Error('no');
    })).rejects.toThrow('no');
    expect(await db.listAgentParts()).toEqual([]);
  });
});

// Kestrel Artifacts' records and wrapped keys (shared/artifacts.ts, artifacts/store.ts): the same on every provider.
describe.each([
  ['sqlite', () => sqlitePersistence(':memory:')],
  ['memory', () => memoryPersistence()],
])('artifacts on %s', (_name, makeDb) => {
  const record = (id: string, createdAt: number): ArtifactRecord => ({
    v: 1, id, scope: { kind: 'project', project: 'account|example.com/team/app' }, createdAt, fields: { name: [createdAt, `${id}.md`] },
    versions: [{ id: `${id}-v1`, at: createdAt, size: 3, mediaType: 'text/markdown', sha256: 'abc', chunks: 1, by: { kind: 'user' } }], dropped: [],
  });

  test('stores records newest first, replaces one by id, and keeps wrapped keys apart', async () => {
    const db = makeDb();
    await db.putArtifact(record('a', 1));
    await db.putArtifact(record('b', 2));
    await db.putArtifact({ ...record('a', 1), dropped: ['old'] });
    expect((await db.listArtifacts()).map((r) => r.id)).toEqual(['b', 'a']);
    expect((await db.getArtifact('a'))?.dropped).toEqual(['old']);
    expect(await db.getArtifact('missing')).toBeNull();
    await db.putArtifactKey('a', 'a-v1', 'wrapped-a');
    await db.putArtifactKey('b', 'b-v1', 'wrapped-b');
    expect(await db.artifactKey('a-v1')).toBe('wrapped-a');
    await db.deleteArtifactKeys(['a-v1']);
    expect(await db.artifactKey('a-v1')).toBeNull();
    expect(await db.artifactKey('b-v1')).toBe('wrapped-b');
  });

  test('a failed transaction keeps neither the record nor its key', async () => {
    const db = makeDb();
    await expect(db.transaction(async (tx) => {
      await tx.putArtifact(record('c', 3));
      await tx.putArtifactKey('c', 'c-v1', 'wrapped');
      throw new Error('no');
    })).rejects.toThrow('no');
    expect(await db.listArtifacts()).toEqual([]);
    expect(await db.artifactKey('c-v1')).toBeNull();
  });

  test('keeps sync states and forgets one artifact whole', async () => {
    const db = makeDb();
    await db.putArtifact(record('a', 1));
    await db.putArtifact(record('b', 2));
    await db.putArtifactKey('a', 'a-v1', 'wrapped-a');
    await db.putArtifactKey('b', 'b-v1', 'wrapped-b');
    await db.putArtifactSyncState('a', '{"pending":true}');
    await db.putArtifactSyncState('a', '{"pending":false}');
    await db.putArtifactSyncState('b', '{}');
    expect(await db.artifactSyncStates()).toEqual([{ id: 'a', json: '{"pending":false}' }, { id: 'b', json: '{}' }]);
    await db.deleteArtifact('a');
    expect(await db.getArtifact('a')).toBeNull();
    expect(await db.artifactKey('a-v1')).toBeNull();
    expect(await db.artifactKey('b-v1')).toBe('wrapped-b');
    expect(await db.artifactSyncStates()).toEqual([{ id: 'b', json: '{}' }]);
  });
});
