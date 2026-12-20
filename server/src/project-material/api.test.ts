// A project's instructions and files over real HTTP: the per-launch token, the checks at the boundary,
// Remove and its Undo, and opening a file with the computer's default app.
import { mkdtempSync, realpathSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createKestrelServer, type KestrelServer } from '../http.ts';
import { projectMaterialRoute, type ProjectMaterialDeps } from './api.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import { SessionRuntime } from '../runtime.ts';
import { PROJECT_FILE_MAX, PROJECT_FILES_MAX } from '@kestrel/agent-contract/shared/project-files';
import { PROJECT_INSTRUCTIONS_MAX } from '@kestrel/agent-contract/shared/project-instructions';
import { FakeAgents } from '../test-agent.ts';
import { Workspace } from '../workspace.ts';

const TOKEN = 'test-token';
const ORIGIN = 'http://localhost:5173';
const auth = { Authorization: `Bearer ${TOKEN}` };
let app: KestrelServer;
let base: string;
let runtime: SessionRuntime;
let ran: { command: string; args: readonly string[] }[];

beforeEach(async () => {
  const workspace = new Workspace(memoryPersistence());
  await workspace.addProject({ id: 'bellbird', name: 'Bellbird', path: '/repos/bellbird', isGit: true });
  runtime = new SessionRuntime(workspace, { claude: new FakeAgents().adapter() }, realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-material-api-'))));
  ran = [];
  const policy = { token: TOKEN, allowedOrigins: [ORIGIN], port: 0 };
  app = createKestrelServer(workspace, policy, runtime, { fileOpen: { run: async (command, args) => void ran.push({ command, args }) } });
  await app.listen();
  policy.port = (app.server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${policy.port}`;
});
afterEach(() => app.close());

const api = (path: string, init: RequestInit = {}) => fetch(`${base}/api/projects/bellbird${path}`, { ...init, headers: { ...auth, 'Content-Type': 'application/json', ...(init.headers ?? {}) } });
const upload = (name: string, body: Buffer) => fetch(`${base}/api/projects/bellbird/files?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { ...auth, 'Content-Type': 'text/markdown' }, body: new Uint8Array(body) });

describe('instructions', () => {
  test('read and saved, and refused over the limit with the reason', async () => {
    expect(await (await api('/instructions')).json()).toEqual({ instructions: null });
    const saved = await api('/instructions', { method: 'PUT', body: JSON.stringify({ text: 'Use pnpm.' }) });
    expect(saved.status).toBe(200);
    expect((await saved.json()).instructions.text).toBe('Use pnpm.');
    expect((await (await api('/instructions')).json()).instructions.text).toBe('Use pnpm.');
    const over = await api('/instructions', { method: 'PUT', body: JSON.stringify({ text: 'x'.repeat(PROJECT_INSTRUCTIONS_MAX + 1) }) });
    expect(over.status).toBe(409);
    expect((await over.json()).error).toMatch(/at most 8,000/);
  });

  test('need the per-launch token, like every route', async () => {
    expect((await fetch(`${base}/api/projects/bellbird/instructions`)).status).toBe(401);
    expect((await fetch(`${base}/api/projects/bellbird/files`, { method: 'POST' })).status).toBe(401);
  });

  test('are refused for a project only another computer has', async () => {
    const away = await fetch(`${base}/api/projects/nowhere/instructions`, { method: 'PUT', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'x' }) });
    expect(away.status).toBe(409);
  });
});

describe('files', () => {
  test('added, listed with the total, removed, and put back by Undo', async () => {
    const added = await upload('spec.md', Buffer.from('# Spec'));
    expect(added.status).toBe(201);
    const { file, files } = await added.json();
    expect(file).toMatchObject({ name: 'spec.md', size: 6, mediaType: 'text/markdown' });
    expect(files).toEqual({ files: [file], total: 6, max: PROJECT_FILES_MAX });
    const removed = await api(`/files/${file.id}`, { method: 'DELETE' });
    expect((await removed.json()).files.files).toEqual([]);
    const back = await api(`/files/${file.id}/restore`, { method: 'POST' });
    expect((await back.json()).files.files).toEqual([file]);
    expect((await (await api('/files')).json()).files).toEqual([file]);
  });

  test('a bad name or a file over the limit is refused with the reason', async () => {
    const traversal = await upload('../up.md', Buffer.from('x'));
    expect(traversal.status).toBe(409);
    expect((await traversal.json()).error).toMatch(/folder in its name/);
    const big = await upload('big.bin', Buffer.alloc(PROJECT_FILE_MAX + 1));
    expect(big.status).toBe(413);
    expect((await big.json()).error).toMatch(/20 MB/);
  });

  test("Open hands the file Kestrel keeps to the computer's default app", async () => {
    const { file } = await (await upload('spec.md', Buffer.from('x'))).json();
    expect((await api(`/files/${file.id}/open`, { method: 'POST' })).status).toBe(204);
    expect(ran.at(-1)!.args.at(-1)).toBe(join(runtime.projectFiles.dir('bellbird'), 'spec.md'));
    expect((await api('/files/not-a-file/open', { method: 'POST' })).status).toBe(404);
  });
});

describe('every change to a file goes through the funnel, here as from another computer', () => {
  test('upload, Remove and Undo each reach the registered operation, and an upload sent again adds the file once', async () => {
    const performed: string[] = [];
    const perform = runtime.held.performWhere.bind(runtime.held);
    vi.spyOn(runtime.held, 'performWhere').mockImplementation(((op: string, args: never, opts?: never) => (performed.push(op), perform(op as never, args, opts))) as never);
    const send = () => fetch(`${base}/api/projects/bellbird/files?name=spec.md&addId=add-1`, { method: 'POST', headers: { ...auth, 'Content-Type': 'text/markdown' }, body: new Uint8Array(Buffer.from('# Spec')) });
    const first = await (await send()).json();
    const again = await (await send()).json();
    expect(again.file).toEqual(first.file);
    expect(again.files.files).toHaveLength(1);
    expect((await api(`/files/${first.file.id}`, { method: 'DELETE' })).status).toBe(200);
    expect((await api(`/files/${first.file.id}/restore`, { method: 'POST' })).status).toBe(200);
    expect(performed).toEqual(['project.fileAdd', 'project.fileAdd', 'project.change', 'project.change']);
  });
});

describe('another computer\'s file of the project', () => {
  test('is removed and put back on exactly that computer, named by its own id for the project, and answered with this view', async () => {
    const changes: unknown[] = [];
    const view = { files: [], total: 0, max: 1, elsewhere: [] };
    const after: unknown[] = [];
    const deps = {
      across: {
        copyOn: async (projectId: string, machine: string) => (projectId === 'bellbird' && machine === 'node-1' ? { id: 'q9', name: 'Node' } : null),
        filesViewAfter: async (_projectId: string, done: unknown) => (after.push(done), view),
      },
      // The funnel may name another computer; the change was asked of node-1 by name, so node-1 carried it out.
      carry: { fileAdd: async () => { throw new Error('not used'); }, change: async (args: unknown) => (changes.push(args), { result: { file: { id: 'f7' }, files: { files: [] } }, machine: 'elsewhere' }) },
    } as unknown as ProjectMaterialDeps;
    const route = (path: string[], method: string) => projectMaterialRoute(['api', 'projects', 'bellbird', 'files', 'elsewhere', ...path], method, {} as never, new URL('http://x'), async () => ({}), deps);
    expect(await route(['node-1', 'f7'], 'DELETE')).toEqual({ status: 200, body: { file: { id: 'f7' }, files: view } });
    expect(await route(['node-1', 'f7', 'restore'], 'POST')).toEqual({ status: 200, body: { file: { id: 'f7' }, files: view } });
    expect(after).toEqual([{ machine: 'node-1', file: { id: 'f7' }, removed: true }, { machine: 'node-1', file: { id: 'f7' }, removed: false }]);
    expect(changes).toEqual([
      { projectId: 'machine|node-1|q9', change: 'fileRemove', value: { fileId: 'f7' } },
      { projectId: 'machine|node-1|q9', change: 'fileRestore', value: { fileId: 'f7' } },
    ]);
    // A computer the view does not list for the project: nothing is asked.
    expect(await route(['other', 'f7'], 'DELETE')).toEqual({ status: 404, body: { error: 'No such file.' } });
    expect(changes).toHaveLength(2);
  });
});
