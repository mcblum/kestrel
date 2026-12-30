// The Import page's requests stay under the server's 64 KB body cap however large the selection
// (import/routes.ts, shared/import-parts.ts), over real HTTP: a found session is named by agent and id
// only and found again in the listing the server kept, a long selection comes in parts that join one
// import or one filing, and a filing's Undo names what the server kept. Also, in Imports itself: a name
// missing from the kept listing lists its agent once more, and the kept listing is bounded.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, realpathSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import type { AgentAdapter, AgentForeign, ForeignRead } from '@kestrel/agent-contract';
import { createKestrelServer, type KestrelServer } from '../http.ts';
import type { Agent } from '@kestrel/agent-contract/core';
import { memoryPersistence } from '../persistence/memory.ts';
import { SessionRuntime } from '../runtime.ts';
import type { ClaudeChat } from '@kestrel/agent-contract/sessions';
import type { ForeignSession } from '@kestrel/agent-contract/sessions';
import { inParts, type SelectionLists } from '@kestrel/imported-sessions';
import { refsBody, type ImportRun, type SessionRef } from '@kestrel/imported-sessions';
import { FakeAgents } from '../test-agent.ts';
import { BULK_STORE_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { Workspace } from '../workspace.ts';
import { FOUND_KEPT_MAX, Imports } from './imports.ts';

vi.setConfig({ testTimeout: BULK_STORE_TEST_TIMEOUT_MS });

const CAP = 64 * 1024;
const TOKEN = 'test-token';
const DAY = 86_400_000;

/** A made-up agent store of `sessions`, counting how often it was listed. */
function store(sessions: ForeignSession[]) {
  const counts = { lists: 0 };
  const foreign: AgentForeign = {
    list: async () => (counts.lists++, sessions),
    read: async () => [],
    has: async (id) => sessions.some((s) => s.id === id),
    async readMany(ids, each) {
      for (const id of ids) {
        const read: ForeignRead = { actions: [{ type: 'user', id: `${id}-u`, text: 'hello' }, { type: 'settled' }] };
        if (!(await each(id, read))) return;
      }
    },
  };
  return { foreign, counts, sessions };
}

/** Sessions as a real store lists them: long titles and folders, which the page no longer sends back. */
const made = (n: number, origin: ForeignSession['origin'] = 'Claude Code'): ForeignSession[] =>
  Array.from({ length: n }, (_, i) => ({ id: randomUUID(), title: `A long conversation title about refactoring the importer, number ${i}`, folder: null, branch: `feature/some-long-branch-name-${i}`, createdAt: DAY + i, updatedAt: 2 * DAY + i, origin, starred: true }));

let app: KestrelServer | null = null;
afterEach(async () => {
  await app?.close();
  app = null;
});

async function serve(stores: Partial<Record<Agent, ReturnType<typeof store>>>, opts: { readExport?: () => Promise<{ files: string[]; chats: ClaudeChat[]; projects: []; refused: [] }> } = {}) {
  const workspace = new Workspace(memoryPersistence());
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-import-bodies-')));
  const adapters = Object.fromEntries(Object.entries(stores).map(([agent, s]) => [agent, { ...new FakeAgents().adapter(), agent, foreign: s!.foreign } as AgentAdapter]));
  const runtime = new SessionRuntime(workspace, adapters, join(dir, 'data'));
  if (opts.readExport) Object.assign(runtime, { imports: new Imports({ workspace, adapters, dataDirs: [], readExport: opts.readExport }) });
  const policy = { token: TOKEN, allowedOrigins: [], port: 0 };
  app = createKestrelServer(workspace, policy, runtime);
  await app.listen();
  policy.port = (app.server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${policy.port}`;
  const sent: number[] = [];
  const call = async <T = unknown>(path: string, body?: unknown): Promise<{ status: number; body: T }> => {
    const text = body === undefined ? undefined : JSON.stringify(body);
    if (text !== undefined) sent.push(Buffer.byteLength(text));
    const res = await fetch(`${base}${path}`, { method: text === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }, ...(text === undefined ? {} : { body: text }) });
    return { status: res.status, body: res.status === 204 ? (null as T) : ((await res.json()) as T) };
  };
  /** As the page sends a long selection (importPlan.ts, `sendParted`): the parts, each naming the one before, then the request naming them. */
  const parted = async <T>(path: string, lists: SelectionLists, last: (part: ReturnType<typeof inParts>[number]) => Record<string, unknown>) => {
    const parts = inParts(lists);
    const final = parts.pop()!;
    let part: string | undefined;
    for (const p of parts) {
      const answer = await call<{ part: string }>('/api/import/parts', { ...p, ...(part ? { part } : {}) });
      expect(answer.status).toBe(200);
      part = answer.body.part;
    }
    return call<T>(path, { ...last(final), ...(part ? { part } : {}) });
  };
  const settled = (id: string) => runtime.imports.settled(id);
  /** Every imported session of `run` is read (marked in batches as it came in, import/imports.ts). */
  const allRead = async (run: ImportRun) => {
    const seen = await workspace.seen.view();
    return run.sessionIds.every((id) => (seen[id] ?? 0) > 0);
  };
  return { workspace, runtime, call, parted, settled, sent, allRead, port: policy.port };
}

const refsOf = (agent: Agent, sessions: readonly ForeignSession[]): SessionRef[] => sessions.map((s) => ({ agent, id: s.id }));

describe('importing a large selection over HTTP', () => {
  it('imports 1,000 found sessions in one request, its body well under the cap', async () => {
    const claude = store(made(1000));
    const d = await serve({ claude });
    const found = await d.call<{ sessions: ForeignSession[] }>('/api/import/found');
    expect(found.body.sessions).toHaveLength(1000);
    // What the page used to send back, the listing itself, would not have fitted.
    const old = { sessions: found.body.sessions.map(({ id, title, folder, branch, createdAt, updatedAt, origin, starred }) => ({ agent: 'claude', id, title, folder, branch, createdAt, updatedAt, origin, starred })) };
    expect(Buffer.byteLength(JSON.stringify(old))).toBeGreaterThan(CAP);

    const body = { sessions: refsBody(refsOf('claude', claude.sessions)) };
    expect(inParts({ sessions: refsOf('claude', claude.sessions) })).toHaveLength(1);
    expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThan(CAP * 0.7);
    const started = await d.call<ImportRun>('/api/import', body);
    expect(started.status).toBe(202);
    const done = await d.settled(started.body.id);
    expect(done).toMatchObject({ state: 'done', total: 1000, imported: 1000, failed: [] });
    expect(await d.allRead(done)).toBe(true);
    // Found in the kept listing: the agent was not listed again.
    expect(claude.counts.lists).toBe(1);
    // What the listing said is what came in.
    const one = (await d.workspace.state()).sessions.find((s) => s.importedFrom?.id === claude.sessions[7]!.id)!;
    expect(one).toMatchObject({ title: claude.sessions[7]!.title, importedFrom: { branch: claude.sessions[7]!.branch, starred: true } });
  });

  it('sends 1,800 sessions of three agents in parts that join one import: one count, one Undo', async () => {
    const claude = store(made(600));
    const codex = store(made(600, 'Codex'));
    const opencode = store(made(600, 'OpenCode'));
    const d = await serve({ claude, codex, opencode });
    await d.call('/api/import/found');
    const sessions = [...refsOf('claude', claude.sessions), ...refsOf('codex', codex.sessions), ...refsOf('opencode', opencode.sessions)];
    const started = await d.parted<ImportRun>('/api/import', { sessions }, (last) => ({ ...(last.sessions ? { sessions: last.sessions } : {}) }));
    expect(started.status).toBe(202);
    expect(started.body.total).toBe(1800);
    expect(d.sent.length).toBeGreaterThanOrEqual(2);
    for (const size of d.sent) expect(size).toBeLessThan(CAP);
    const done = await d.settled(started.body.id);
    expect(done).toMatchObject({ imported: 1800, failed: [] });
    expect(d.runtime.imports.parts.size()).toBe(0);
    expect(await d.runtime.imports.undo(done.id)).toMatchObject({ removed: 1800 });
  });

  it('refuses a request naming parts it does not hold, in words', async () => {
    const d = await serve({ claude: store(made(1)) });
    expect(await d.call('/api/import', { part: 'gone', sessions: { claude: ['x'] } })).toEqual({ status: 409, body: { error: expect.stringMatching(/^Kestrel lost the first part of this selection.*Try again\.$/) } });
  });

  it('says a body over the cap in a sentence, never "Body too large"', async () => {
    const d = await serve({ claude: store(made(1)) });
    const answer = await d.call<{ error: string }>('/api/import', { sessions: { claude: Array.from({ length: 3000 }, () => randomUUID()) } });
    expect(answer.status).toBe(400);
    expect(answer.body.error).toBe('That is more than Kestrel takes in one request. Choose fewer and try again.');
  });

  it('files 1,000 imported sessions by hand and takes it back with Undo, every request under the cap', async () => {
    const claude = store(made(1000));
    const d = await serve({ claude });
    await d.call('/api/import/found');
    await d.settled((await d.call<ImportRun>('/api/import', { sessions: refsBody(refsOf('claude', claude.sessions)) })).body.id);
    const project = await d.workspace.addProject({ id: 'shop', name: 'Shop', path: '/code/shop', isGit: true });
    const ids = (await d.workspace.state()).sessions.map((s) => s.id);
    expect(ids).toHaveLength(1000);
    d.sent.length = 0;
    const filed = await d.parted<{ filing: string; count: number }>('/api/import/file', { sessionIds: ids }, (last) => ({ sessionIds: last.sessionIds ?? [], projectId: project.id }));
    expect(filed).toEqual({ status: 200, body: { filing: expect.any(String), count: 1000 } });
    expect((await d.workspace.state()).sessions.every((s) => s.startedIn === 'shop')).toBe(true);
    const undone = await d.call('/api/import/unfile', { filing: filed.body.filing });
    expect(undone.status).toBe(204);
    expect((await d.workspace.state()).sessions.every((s) => s.startedIn === null)).toBe(true);
    for (const size of d.sent) expect(size).toBeLessThan(CAP);
    expect(d.sent.at(-1)).toBeLessThan(200);
  });

  it('imports 1,000 claude.ai chats chosen from the export, every request under the cap', async () => {
    const chats: ClaudeChat[] = Array.from({ length: 1000 }, (_, i) => ({ id: randomUUID(), title: `Chat ${i}`, summary: '', createdAt: DAY + i, updatedAt: DAY + i, messages: [{ id: `m${i}`, sender: 'human', createdAt: DAY + i, parent: null, content: [{ type: 'text', text: 'hi' }], pasted: [], uploads: [] }] }));
    const d = await serve({}, { readExport: async () => ({ files: ['/export/conversations.zip'], chats, projects: [], refused: [] }) });
    const paths = ['/export/conversations.zip'];
    const started = await d.parted<ImportRun>('/api/import', { chats: chats.map((c) => c.id) }, (last) => ({ claude: { paths, chats: last.chats ?? [], projects: last.projects ?? [] } }));
    expect(started.status).toBe(202);
    for (const size of d.sent) expect(size).toBeLessThan(CAP);
    const done = await d.settled(started.body.id);
    expect(done).toMatchObject({ total: 1000, imported: 1000, failed: [] });
    expect(await d.allRead(done)).toBe(true);
  });

  it('pushes an import’s count to a window at most once a burst, the last push saying it is done', async () => {
    // Arrange: a window connected, and every change of the run counted.
    const claude = store(made(300));
    const d = await serve({ claude });
    await d.call('/api/import/found');
    const socket = new WebSocket(`ws://127.0.0.1:${d.port}/ws?token=${TOKEN}`);
    const pushes: ImportRun[][] = [];
    let ended!: () => void;
    const end = new Promise<void>((resolve) => (ended = resolve));
    socket.on('message', (raw) => {
      const message = JSON.parse(String(raw));
      if (message.type !== 'import-runs') return;
      pushes.push(message.runs);
      if (message.runs[0]?.state === 'done') ended();
    });
    await new Promise((resolve) => socket.once('message', resolve));
    let changes = 0;
    d.runtime.imports.onChange(() => changes++);
    // Act
    const started = await d.call<ImportRun>('/api/import', { sessions: refsBody(refsOf('claude', claude.sessions)) });
    await d.settled(started.body.id);
    await end;
    socket.close();
    // Assert: fewer pushes than changes, and the last is the run's end.
    expect(pushes.at(-1)![0]).toMatchObject({ state: 'done', imported: 300 });
    expect(pushes.length).toBeLessThan(changes);
  });
});

describe('the listing an import names its sessions in', () => {
  const desk = (stores: Partial<Record<Agent, ReturnType<typeof store>>>) => {
    const workspace = new Workspace(memoryPersistence());
    const adapters = Object.fromEntries(Object.entries(stores).map(([agent, s]) => [agent, { agent, foreign: s!.foreign } as unknown as AgentAdapter]));
    return new Imports({ workspace, adapters, dataDirs: [], facts: async (path) => ({ path, exists: false, root: null, repository: null }) });
  };

  it('lists an agent once more for names it does not have, once for the whole import, and a name still missing fails alone with why', async () => {
    const codex = store(made(3, 'Codex'));
    const claude = store(made(2));
    const imports = desk({ codex, claude });
    await imports.found();
    // Codex has a new session since the listing; one more is gone altogether.
    codex.sessions.push(...made(2, 'Codex'));
    const named = [...refsOf('codex', codex.sessions), { agent: 'codex' as const, id: 'gone-1' }, { agent: 'codex' as const, id: 'gone-2' }, ...refsOf('claude', claude.sessions)];
    const done = await imports.settled(imports.start(named).id);
    expect(codex.counts.lists).toBe(2);
    expect(claude.counts.lists).toBe(1);
    expect(done).toMatchObject({ total: 9, imported: 7 });
    expect(done.failed).toEqual(['gone-1', 'gone-2'].map((id) => ({ agent: 'codex', origin: 'Codex', id, title: `Codex session ${id}`, reason: 'Codex no longer lists this session on this computer. Open the Import page again to see what is there now.', at: expect.any(Number) })));
  });

  it('lists every agent named when the server has no listing (it restarted)', async () => {
    const codex = store(made(2, 'Codex'));
    const imports = desk({ codex });
    const done = await imports.settled(imports.start(refsOf('codex', codex.sessions)).id);
    expect(codex.counts.lists).toBe(1);
    expect(done).toMatchObject({ imported: 2, failed: [] });
  });

  it('says why for every name of an agent that cannot be listed, and imports the rest', async () => {
    const claude = store(made(1));
    const imports = desk({ claude });
    const done = await imports.settled(imports.start([...refsOf('claude', claude.sessions), { agent: 'opencode', id: 'o1' }]).id);
    expect(done).toMatchObject({ imported: 1, failed: [{ agent: 'opencode', id: 'o1', reason: "Kestrel cannot list OpenCode's sessions on this computer." }] });
  });

  it('is bounded: the newest are kept, and an older one named is found by listing its agent again', async () => {
    const codex = store(made(FOUND_KEPT_MAX + 5, 'Codex'));
    const imports = desk({ codex });
    expect((await imports.found()).sessions).toHaveLength(FOUND_KEPT_MAX + 5);
    expect(imports.keptCount()).toBe(FOUND_KEPT_MAX);
    const oldest = codex.sessions[0]!;
    const done = await imports.settled(imports.start([{ agent: 'codex', id: oldest.id }]).id);
    expect(done).toMatchObject({ imported: 1, failed: [] });
    expect(codex.counts.lists).toBe(2);
    expect(imports.keptCount()).toBe(FOUND_KEPT_MAX);
  });
});
