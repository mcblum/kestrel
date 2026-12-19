// A project's instructions and files over real HTTP: the per-launch token, the checks at the boundary,
// Remove and its Undo, and opening a file with the computer's default app.
import { mkdtempSync, realpathSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createKestrelServer, type KestrelServer } from '../http.ts';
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
