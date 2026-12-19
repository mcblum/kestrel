// Importing sessions made outside Kestrel (import/imports.ts), with made-up agent stores: what is found
// and where it goes, an import read through one agent server a batch, importing twice, a count and
// Stop, a session that cannot be read, and Undo. The folders are made up; one test asks real git.
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { AgentAdapter, AgentForeign, ForeignRead } from '@kestrel/agent-contract';
import type { Agent } from '@kestrel/agent-contract/model';
import { memoryPersistence } from '../persistence/memory.ts';
import { Refused } from '@kestrel/agent-contract/refused';
import type { ForeignSession, KestrelOwn } from '@kestrel/agent-contract/shared/foreign-sessions';
import type { FolderFacts } from '../shared/import-place.ts';
import { importDone, UNKNOWN_SHAPE, type ImportRun, type SessionRef } from '../shared/import-runs.ts';
import { makeRepo } from '../test-repo.ts';
import type { TranscriptAction } from '../transcript.ts';
import { Workspace } from '../workspace.ts';
import { SessionRuntime } from '../runtime.ts';
import { FakeAgents } from '../test-agent.ts';
import { folderFacts } from './folders.ts';
import { Imports, MARK_READ_BATCH, MARK_READ_WITHIN_MS } from './imports.ts';
import { importRoute } from './routes.ts';

const DAY = 86_400_000;

/** A made-up agent store: its sessions, how many servers a batch started, and a gate to hold a read. */
function fakeForeign(sessions: ForeignSession[], opts: { gone?: string[]; down?: string } = {}) {
  const counts = { servers: 0, lists: 0 };
  const owns: KestrelOwn[] = [];
  let gate: Promise<void> = Promise.resolve();
  const conversation = (id: string): TranscriptAction[] => [
    { type: 'user', id: `${id}-u`, text: `question in ${id}` },
    { type: 'message', id: `${id}-a`, text: `answer in ${id}`, delta: `answer in ${id}`, done: true },
    { type: 'settled' },
  ];
  const readOne = async (id: string): Promise<TranscriptAction[]> => {
    if (opts.gone?.includes(id)) throw new Refused('The agent no longer has this session on this computer.');
    return conversation(id);
  };
  const foreign: AgentForeign = {
    async list(own) {
      counts.lists++;
      owns.push(own);
      return sessions.filter((s) => !own.agentSessionIds.has(s.id));
    },
    read: readOne,
    has: async (id) => sessions.some((s) => s.id === id) && !opts.gone?.includes(id),
    async readMany(ids, each) {
      if (opts.down) throw new Refused(opts.down);
      counts.servers++;
      for (const id of ids) {
        await gate;
        const read = await readOne(id).then((actions): ForeignRead => ({ actions }), (error: Error) => ({ refused: error.message }));
        if (!(await each(id, read))) return;
      }
    },
  };
  return { foreign, counts, owns, hold: (until: Promise<void>) => (gate = until) };
}

const found = (id: string, at: number, folder: string | null, extra: Partial<ForeignSession> = {}): ForeignSession => ({ id, title: `Session ${id}`, folder, createdAt: at - DAY, updatedAt: at, origin: 'Codex', ...extra });
/** What the page sends for a found session: its agent and the source's id, nothing else. */
const select = (agent: Agent, s: ForeignSession): SessionRef => ({ agent, id: s.id });

/** Made-up folders: the shop's checkout and a worktree of it, a repository that is no project, and a plain folder. */
const FACTS: Record<string, FolderFacts> = {
  '/code/shop': { path: '/code/shop', exists: true, root: '/code/shop', repository: '/code/shop' },
  '/wt/shop-fix': { path: '/wt/shop-fix', exists: true, root: '/wt/shop-fix', repository: '/code/shop' },
  '/code/tools': { path: '/code/tools', exists: true, root: '/code/tools', repository: '/code/tools' },
  '/notes': { path: '/notes', exists: true, root: null, repository: null },
};

async function desk(stores: Partial<Record<Agent, ReturnType<typeof fakeForeign>>>, now: () => number = () => 500 * DAY) {
  const workspace = new Workspace(memoryPersistence(), () => 500 * DAY);
  const project = await workspace.addProject({ id: 'shop', name: 'Shop', path: '/code/shop', isGit: true });
  const adapters = Object.fromEntries(Object.entries(stores).map(([agent, store]) => [agent, { agent, foreign: store!.foreign } as unknown as AgentAdapter]));
  const imports = new Imports({ workspace, adapters, dataDirs: ['/data/kestrel'], now, facts: async (path) => FACTS[path] ?? { path, exists: false, root: null, repository: null } });
  return { workspace, imports, project };
}

describe('what is found', () => {
  it('lists every agent’s sessions newest first, each with where it would go, Kestrel’s own left out by what the caller knows', async () => {
    const codex = fakeForeign([found('c1', 10 * DAY, '/wt/shop-fix'), found('c2', 30 * DAY, '/code/tools'), found('mine', 40 * DAY, '/code/shop')]);
    const claude = fakeForeign([found('k1', 20 * DAY, '/notes', { origin: 'Claude Code' }), found('k2', 5 * DAY, null, { origin: 'Claude Code' })]);
    const d = await desk({ codex, claude });
    await d.workspace.addSession({ id: 'own', title: 'Own', agent: 'codex', startedIn: 'shop' });
    await d.workspace.setDetail('own', { agentSessionId: 'mine' });

    const answer = await d.imports.found();
    expect(codex.owns[0]).toEqual({ agentSessionIds: new Set(['mine']), dataDirs: ['/data/kestrel'] });
    expect(answer.refused).toEqual([]);
    expect(answer.sessions.map((s) => [s.agent, s.id, s.place])).toEqual([
      ['codex', 'c2', { kind: 'repository', path: '/code/tools' }],
      ['claude', 'k1', { kind: 'none', why: 'not-a-repository' }],
      ['codex', 'c1', { kind: 'project', projectId: 'shop', folderId: d.project.folders[0]!.id }],
      ['claude', 'k2', { kind: 'none', why: 'no-folder' }],
    ]);
    expect(answer.sessions.every((s) => s.importedAs === null)).toBe(true);
  });

  it('says which agent could not be asked, and why, and lists the others', async () => {
    const d = await desk({ codex: fakeForeign([found('c1', DAY, null)]) });
    const broken: AgentForeign = { list: async () => Promise.reject(new Refused('Codex is not installed on this computer.')), read: async () => [], readMany: async () => undefined, has: async () => false };
    const imports = new Imports({ workspace: d.workspace, adapters: { codex: { foreign: broken } as unknown as AgentAdapter, opencode: {} as AgentAdapter, claude: { foreign: fakeForeign([found('k1', DAY, null)]).foreign } as unknown as AgentAdapter }, dataDirs: [] });
    const answer = await imports.found();
    expect(answer.sessions.map((s) => s.id)).toEqual(['k1']);
    expect(answer.refused).toEqual([
      { agent: 'codex', reason: 'Codex is not installed on this computer.' },
      { agent: 'opencode', reason: "Kestrel cannot list OpenCode's sessions on this computer." },
    ]);
  });
});

describe('an import', () => {
  it('brings each in once, read through one agent server a batch, where it goes, read and idle, and marks it imported', async () => {
    const sessions = [found('c1', 10 * DAY, '/wt/shop-fix', { branch: 'fix-cart', starred: true }), found('c2', 30 * DAY, '/code/tools', { archived: true }), found('c3', 20 * DAY, null)];
    const codex = fakeForeign(sessions);
    const d = await desk({ codex });
    const run = d.imports.start(sessions.map((s) => select('codex', s)));
    const done = await d.imports.settled(run.id);
    expect(done).toMatchObject({ state: 'done', total: 3, imported: 3, skipped: 0, failed: [] });
    expect(codex.counts.servers).toBe(1);

    const state = await d.workspace.state();
    const all = [...state.sessions, ...state.archived.sessions];
    const byId = (sourceId: string) => all.find((s) => s.importedFrom?.id === sourceId)!;
    expect(byId('c1')).toMatchObject({ agent: 'codex', title: 'Session c1', state: 'done', startedIn: 'shop', landedIn: null, worktreePath: null, branch: null, createdAt: 9 * DAY, lastActivityAt: 10 * DAY, importedFrom: { origin: 'Codex', id: 'c1', importId: run.id, folder: '/wt/shop-fix', branch: 'fix-cart', starred: true } });
    // The source's folder, as the card and the rows show it: none for one that had none.
    expect(byId('c3').importedFrom).not.toHaveProperty('folder');
    expect(byId('c1').filing).toEqual({ projectId: 'shop', status: 'started', discarded: false });
    // A repository that is no project yet, and no folder: no project.
    expect(byId('c2').startedIn).toBeNull();
    expect(state.archived.sessions.map((s) => s.importedFrom?.id)).toEqual(['c2']);
    expect(byId('c3').startedIn).toBeNull();
    // Newest first, so a stopped import has the most recent.
    expect(done.sessionIds.map((id) => all.find((s) => s.id === id)!.importedFrom!.id)).toEqual(['c2', 'c3', 'c1']);
    // Its conversation is stored, built once; no agent conversation.
    const detail = (await d.workspace.storedDetail(byId('c1').id))!;
    expect(detail.messages.map((m) => [m.author, m.text])).toEqual([['you', 'question in c1'], ['agent', 'answer in c1'], ['agent', '']]);
    // The import card is last: where it came from, when, and where it was started.
    expect(detail.messages.at(-1)!.imported).toEqual({ origin: 'Codex', importedAt: 500 * DAY, startedAt: 9 * DAY, folder: '/wt/shop-fix', branch: 'fix-cart' });
    expect((await d.workspace.storedDetail(byId('c3').id))!.messages.at(-1)!.imported).toEqual({ origin: 'Codex', importedAt: 500 * DAY, startedAt: 19 * DAY });
    expect(detail.agentSessionId).toBeUndefined();
    // It arrives read.
    const seen = await d.workspace.seen.view();
    for (const s of all) expect(seen[s.id]).toBe(s.lastActivityAt);

    // Listed again: shown as imported, not offered again.
    expect((await d.imports.found()).sessions.map((s) => [s.id, s.importedAs])).toEqual([
      ['c2', byId('c2').id],
      ['c3', byId('c3').id],
      ['c1', byId('c1').id],
    ]);
  });

  it('importing twice makes one session', async () => {
    const sessions = [found('c1', 10 * DAY, null), found('c2', 11 * DAY, null)];
    const d = await desk({ codex: fakeForeign(sessions) });
    await d.imports.settled(d.imports.start([select('codex', sessions[0]!)]).id);
    const again = await d.imports.settled(d.imports.start(sessions.map((s) => select('codex', s))).id);
    expect(again).toMatchObject({ imported: 1, skipped: 1 });
    expect((await d.workspace.state()).sessions.map((s) => s.importedFrom?.id).sort()).toEqual(['c1', 'c2']);
  });

  it('reports a count as it goes, can be stopped part-way, and keeps the ones already in', async () => {
    const sessions = Array.from({ length: 5 }, (_, i) => found(`c${i}`, (10 + i) * DAY, null));
    const codex = fakeForeign(sessions);
    const d = await desk({ codex });
    const seen: number[] = [];
    d.imports.onChange((runs) => seen.push(importDone(runs[0]!)));
    let release!: () => void;
    codex.hold(new Promise((r) => (release = r)));
    const run = d.imports.start(sessions.map((s) => select('codex', s)));
    expect(d.imports.start.bind(d.imports, [select('codex', sessions[0]!)])).toThrow(/already under way/);
    // Stopped while the first is being read: that one comes in, the rest do not.
    await vi.waitFor(() => expect(codex.counts.servers).toBe(1));
    d.imports.stop(run.id);
    release();
    const done = await d.imports.settled(run.id);
    expect(done).toMatchObject({ state: 'stopped', imported: 1 });
    expect(seen.at(-1)).toBe(1);
    expect((await d.workspace.state()).sessions.map((s) => s.importedFrom?.id)).toEqual(['c4']);
  });

  it('counts a session that came in as imported even when marking it read fails afterwards', async () => {
    const sessions = [found('c1', 10 * DAY, null)];
    const d = await desk({ codex: fakeForeign(sessions) });
    vi.spyOn(d.workspace.seen, 'mark').mockRejectedValue(new Error('disk full'));
    const done = await d.imports.settled(d.imports.start([select('codex', sessions[0]!)]).id);
    expect(done).toMatchObject({ imported: 1, failed: [] });
    expect(done.sessionIds).toHaveLength(1);
  });

  it('logs only a code when an import ends early, never what the error says (it may name a folder or a conversation)', async () => {
    const sessions = [found('c1', 10 * DAY, '/code/secret-client')];
    const d = await desk({ codex: fakeForeign(sessions) });
    vi.spyOn(d.workspace, 'state').mockRejectedValue(Object.assign(new Error('ENOENT: /Users/someone/code/secret-client'), { code: 'ENOENT' }));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await d.imports.settled(d.imports.start([select('codex', sessions[0]!)]).id);
    const lines = logged.mock.calls.map((c) => c.join(' '));
    logged.mockRestore();
    expect(lines.some((l) => l.includes('ENOENT'))).toBe(true);
    expect(lines.join('\n')).not.toContain('secret-client');
  });

  it('says why one could not be read and brings in the rest; an agent that cannot be asked fails only its own', async () => {
    const codex = fakeForeign([found('c1', 10 * DAY, null), found('c2', 11 * DAY, null)], { gone: ['c1'] });
    const opencode = fakeForeign([found('o1', 12 * DAY, null, { origin: 'OpenCode' })], { down: 'OpenCode would not start.' });
    const d = await desk({ codex, opencode });
    const done = await d.imports.settled(d.imports.start([select('codex', found('c1', 10 * DAY, null)), select('codex', found('c2', 11 * DAY, null)), select('opencode', found('o1', 12 * DAY, null, { origin: 'OpenCode' }))]).id);
    expect(done).toMatchObject({ state: 'done', imported: 1 });
    expect(done.failed).toEqual([
      { agent: 'opencode', origin: 'OpenCode', id: 'o1', title: 'Session o1', reason: 'OpenCode would not start.', at: 500 * DAY },
      { agent: 'codex', origin: 'Codex', id: 'c1', title: 'Session c1', reason: 'The agent no longer has this session on this computer.', at: 500 * DAY },
    ]);
    // Kept after the import, for a later look (shared/import-failures.ts).
    expect((await d.workspace.importFailures()).map((f) => [f.importId, f.agent, f.id])).toEqual([[done.id, 'opencode', 'o1'], [done.id, 'codex', 'c1']]);
  });

  it('Undo removes exactly the sessions of that import and leaves the store as it was', async () => {
    const sessions = [found('c1', 10 * DAY, '/code/shop'), found('c2', 11 * DAY, null, { archived: true })];
    const d = await desk({ codex: fakeForeign([...sessions, found('c0', 9 * DAY, null)]) });
    const first = await d.imports.settled(d.imports.start([select('codex', found('c0', 9 * DAY, null))]).id);
    const before = await d.workspace.state();
    const run = await d.imports.settled(d.imports.start(sessions.map((s) => select('codex', s))).id);
    expect(await d.imports.undo(run.id)).toEqual({ removed: 2, kept: 0, instructionsKept: [] });
    const after = await d.workspace.state();
    expect(after.sessions.map((s) => s.id)).toEqual(before.sessions.map((s) => s.id));
    expect(after.archived.sessions).toEqual([]);
    expect(d.imports.run(run.id)!.state).toBe('undone');
    expect(d.imports.run(first.id)!.state).toBe('done');
  });
});

describe('marking imported sessions read', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => found(`c${i}`, 10 * DAY + i, null));
  /** The Kestrel sessions an import brought in, and whether each is read: at its activity, as the user left it. */
  const unreadOf = async (d: Awaited<ReturnType<typeof desk>>) => {
    const [state, seen] = await Promise.all([d.workspace.state(), d.workspace.seen.view()]);
    const all = [...state.sessions, ...state.archived.sessions];
    return { count: all.length, unread: all.filter((s) => seen[s.id] !== s.lastActivityAt).map((s) => s.importedFrom?.id) };
  };
  /** Wraps a store's reads: `after` runs once each session it hands over is taken in, before the next. */
  const eachRead = (store: ReturnType<typeof fakeForeign>, after: (taken: number) => Promise<void> | void) => {
    const inner = store.foreign.readMany.bind(store.foreign);
    let taken = 0;
    store.foreign.readMany = (ids, each) => inner(ids, async (id, read) => {
      const more = await each(id, read);
      await after(++taken);
      return more;
    });
  };

  it('marks a bulk import read by the hundred, not one session at a time, and every one is read once it settles', async () => {
    // Arrange
    const sessions = many(250);
    const d = await desk({ codex: fakeForeign(sessions) });
    const mark = vi.spyOn(d.workspace.seen, 'mark');
    // Act
    const done = await d.imports.settled(d.imports.start(sessions.map((s) => select('codex', s))).id);
    // Assert
    expect(done).toMatchObject({ state: 'done', imported: 250 });
    expect(mark.mock.calls.length).toBeLessThanOrEqual(Math.ceil(250 / MARK_READ_BATCH) + 1);
    expect(await unreadOf(d)).toEqual({ count: 250, unread: [] });
  });

  it('marks each session of a slow import read by the time the next one has come in', async () => {
    // Arrange: the clock moves on by the wait allowed before each session comes in.
    let clock = 500 * DAY;
    const codex = fakeForeign(many(5));
    const d = await desk({ codex }, () => clock);
    const unreadAfter: (string | undefined)[][] = [];
    eachRead(codex, async () => {
      unreadAfter.push((await unreadOf(d)).unread);
      clock += MARK_READ_WITHIN_MS;
    });
    // Act
    const done = await d.imports.settled(d.imports.start(many(5).map((s) => select('codex', s))).id);
    // Assert: after each came in, at most that one is still waiting to be marked; at the end none is.
    expect(done).toMatchObject({ imported: 5 });
    for (const unread of unreadAfter) expect(unread.length).toBeLessThanOrEqual(1);
    expect(await unreadOf(d)).toEqual({ count: 5, unread: [] });
  });

  it('leaves what came in read when the import is stopped part-way', async () => {
    // Arrange
    const sessions = many(250);
    const codex = fakeForeign(sessions);
    const d = await desk({ codex });
    let run: ImportRun | null = null;
    eachRead(codex, (taken) => {
      if (taken === 150) d.imports.stop(run!.id);
    });
    // Act
    run = d.imports.start(sessions.map((s) => select('codex', s)));
    const done = await d.imports.settled(run.id);
    // Assert: the one already asked for when Stop came still comes in; past a batch of a hundred, and all read.
    expect(done).toMatchObject({ state: 'stopped', imported: 151 });
    expect(await unreadOf(d)).toEqual({ count: 151, unread: [] });
  });

  it('leaves what came in read when the agent fails part-way', async () => {
    // Arrange
    const sessions = many(250);
    const codex = fakeForeign(sessions);
    const d = await desk({ codex });
    eachRead(codex, (taken) => {
      if (taken === 120) throw new Refused('The agent stopped answering.');
    });
    // Act
    const done = await d.imports.settled(d.imports.start(sessions.map((s) => select('codex', s))).id);
    // Assert
    expect(done).toMatchObject({ state: 'done', imported: 120 });
    expect(done.failed).toHaveLength(130);
    expect(await unreadOf(d)).toEqual({ count: 120, unread: [] });
  });
});

describe('the routes the Import page calls', () => {
  it('lists, starts, reads, stops and undoes, and refuses a selection Kestrel did not list', async () => {
    const sessions = [found('c1', 10 * DAY, null)];
    const d = await desk({ codex: fakeForeign(sessions) });
    const call = (method: string, path: string, body: Record<string, unknown> = {}) => importRoute(path.split('/').filter(Boolean), method, async () => body, d.imports, d.workspace);
    expect((await call('GET', '/api/import/found'))!.body).toMatchObject({ sessions: [{ id: 'c1', agent: 'codex' }] });
    // A body in a shape this server does not read says so, never that nothing was chosen: the listing sent back as a list (an older window), an unknown field.
    for (const body of [{ sessions: [select('codex', sessions[0]!)] }, { sessions: [{ id: 'c1' }] }, { selection: { codex: ['c1'] } }, { claude: [] }])
      expect(await call('POST', '/api/import', body)).toEqual({ status: 400, body: { error: UNKNOWN_SHAPE } });
    expect(await call('POST', '/api/import/file', { ids: ['x'], projectId: null })).toEqual({ status: 400, body: { error: UNKNOWN_SHAPE } });
    expect(await call('POST', '/api/import/parts', { sessions: [] })).toEqual({ status: 400, body: { error: UNKNOWN_SHAPE } });
    expect(await call('POST', '/api/import', { sessions: { codex: [''] } })).toEqual({ status: 400, body: { error: expect.stringMatching(/not one Kestrel listed/) } });
    // Only a body that really names nothing says so.
    expect(await call('POST', '/api/import', {})).toEqual({ status: 400, body: { error: 'Choose at least one session to import.' } });
    expect(await call('POST', '/api/import', { sessions: {} })).toEqual({ status: 400, body: { error: 'Choose at least one session to import.' } });
    const started = await call('POST', '/api/import', { sessions: { codex: ['c1'] } });
    expect(started!.status).toBe(202);
    const id = (started!.body as ImportRun).id;
    await d.imports.settled(id);
    expect((await call('GET', `/api/import/runs/${id}`))!.body).toMatchObject({ state: 'done', imported: 1 });
    expect((await call('GET', '/api/import/runs'))!.body).toMatchObject({ runs: [{ id }] });
    expect(await call('GET', '/api/import/runs/nope')).toEqual({ status: 404, body: { error: 'No such import.' } });
    const sessionId = (await d.workspace.state()).sessions[0]!.id;
    const filed = await call('POST', '/api/import/file', { sessionIds: [sessionId], projectId: 'shop' });
    expect(filed!.body).toEqual({ filing: expect.any(String), count: 1 });
    expect((await d.workspace.state()).sessions[0]!.startedIn).toBe('shop');
    expect(await call('POST', '/api/import/unfile', { filing: (filed!.body as { filing: string }).filing })).toEqual({ status: 204 });
    expect((await d.workspace.state()).sessions[0]!.startedIn).toBeNull();
    // Its Undo is used once.
    await expect(call('POST', '/api/import/unfile', { filing: (filed!.body as { filing: string }).filing })).rejects.toThrow(/no longer knows where those sessions were/);
    expect(await call('POST', '/api/import/file', { sessionIds: [], projectId: null })).toMatchObject({ status: 400 });
    expect((await call('POST', `/api/import/runs/${id}/undo`))!.body).toEqual({ removed: 1, kept: 0, instructionsKept: [] });
    expect(await call('GET', '/api/sessions')).toBeNull();
  });
});

describe('an imported session in the runtime', () => {
  it('has no live record until it is continued, and what refuses a message says it was imported, not that it is sample data', async () => {
    const workspace = new Workspace(memoryPersistence());
    const runtime = new SessionRuntime(workspace, { claude: new FakeAgents().adapter() }, realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-import-rt-'))));
    const session = (await workspace.addImported({ agent: 'claude', title: 'Found', startedIn: null, startedFolderId: null, createdAt: DAY, lastActivityAt: DAY, importedFrom: { origin: 'Claude Code', id: 'src', at: DAY, importId: 'imp' }, archived: false, detail: { messages: [], files: [], agentOutput: '', kestrelTools: 'unknown' } }))!;
    expect(await runtime.recordFor(session)).toBeNull();
    // The user's message carries it on (runtime/continue-import.ts): here its source is gone, so it is refused with why.
    await expect(runtime.reply(session.id, 'carry on', {})).rejects.toThrow(/"Found" cannot be carried on: Claude Code no longer has its conversation/);
    await expect(runtime.reply(session.id, 'carry on', {}, { fromAgent: true })).rejects.toThrow(/"Found" was imported and has not been carried on/);
    expect(await runtime.recordFor(session)).toBeNull();
    await workspace.addSession({ id: 'sample', title: 'Sample', agent: 'claude', startedIn: null, state: 'done' });
    await expect(runtime.reply('sample', 'hello', {})).rejects.toThrow(/sample data/);
  });
});

describe('a folder’s facts, from git', () => {
  it('says the main checkout of a worktree, the top of a subfolder, and when a folder is no repository or gone', async () => {
    const repo = makeRepo();
    const sub = join(repo, 'server');
    mkdirSync(sub);
    const worktree = join(realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-wt-'))), 'feature');
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'feature', worktree], { cwd: repo, stdio: 'ignore' });
    const plain = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-plain-')));
    expect(await folderFacts(repo)).toEqual({ path: repo, exists: true, root: repo, repository: repo });
    expect(await folderFacts(sub)).toEqual({ path: sub, exists: true, root: repo, repository: repo });
    expect(await folderFacts(worktree)).toEqual({ path: realpathSync(worktree), exists: true, root: realpathSync(worktree), repository: repo });
    expect(await folderFacts(plain)).toEqual({ path: plain, exists: true, root: null, repository: null });
    expect(await folderFacts(join(plain, 'gone'))).toMatchObject({ exists: false });
  });
});
