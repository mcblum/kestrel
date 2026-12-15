import { execFile } from 'node:child_process';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { WebSocket } from 'ws';
import { agents } from './agent-cli.ts';
import { publishStoreLaunch } from './factories/store-launch.ts';
import { createKestrelServer, type KestrelServer } from './http.ts';
import { memoryPersistence } from './persistence/memory.ts';
import { SessionRuntime } from './runtime.ts';
import { FakeAgents, until } from './test-agent.ts';
import { makeRepo } from './test-repo.ts';
import { testTempDir } from './test-temp.ts';
import { GIT_TEST_TIMEOUT_MS } from './test-timeouts.ts';
import { Workspace } from './workspace.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

let app: KestrelServer;
let data: string;
let repo: string;
let fake: FakeAgents;
let port: number;
let unpublish: () => void;
let closed: boolean;
const token = 'cli-test-only';

beforeEach(async () => {
  closed = false;
  data = testTempDir();
  repo = makeRepo();
  const workspace = new Workspace(memoryPersistence());
  fake = new FakeAgents();
  const runtime = new SessionRuntime(workspace, { codex: fake.adapter() }, data);
  await runtime.registerProject(repo, 'Example');
  const policy = { token, allowedOrigins: [], port: 0 };
  app = createKestrelServer(workspace, policy, runtime);
  await app.listen();
  port = policy.port = (app.server.address() as AddressInfo).port;
  unpublish = publishStoreLaunch(data, port, token);
});
afterEach(async () => { unpublish(); if (!closed) await app.close(); });

async function run(...args: string[]) {
  const output: unknown[] = [];
  await agents(args, data, value => output.push(value));
  expect(output).toHaveLength(1);
  return output[0];
}

test('the CLI entry point creates a native worktree, returns JSON and preserves the id when no window is present', async () => {
  const entry = fileURLToPath(new URL('./store-command.ts', import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, [
    entry, 'agent', 'create', '--project', repo, '--agent', 'codex', '--prompt', 'first', '--open', '--json',
  ], { env: { ...process.env, KESTREL_DATA_DIR: data } });
  const { id, openError } = JSON.parse(stdout);
  expect(openError).toContain('No Kestrel window');
  await until(() => fake.turns.length === 1);
  await fake.settled();
  expect(fake.turns[0]!.text).toContain('first');
  const status = await run('status', id);
  expect(status).toMatchObject({ id, agent: 'codex', worktreePath: expect.any(String) });
  expect(status).not.toMatchObject({ worktreePath: repo });
  expect(await run('list', '--project', repo)).toEqual([status]);
  expect(await run('logs', id)).toMatchObject({ id, messages: expect.arrayContaining([expect.objectContaining({ text: 'first' })]) });
  fake.hold = true;
  await run('send', id, 'second');
  await until(() => fake.turns.some(turn => turn.text === 'second'));
  expect(await run('stop', id)).toEqual({ id, requested: true });
  expect(await run('status', id)).toMatchObject({ id });
});

test('watch only streams the named session, open targets a UI socket, and disconnect is reported', async () => {
  fake.hold = true;
  const { id } = await run('create', '--project', repo, '--agent', 'codex', '--prompt', 'one') as { id: string };
  await until(() => fake.turns.length === 1);
  const events: unknown[] = [];
  const ended = agents(['watch', id], data, event => events.push(event)).catch(error => error.message);
  await until(() => events.length > 0);
  expect(events).toContainEqual(expect.objectContaining({ type: 'status', session: expect.objectContaining({ id }) }));
  await expect(run('open', id)).rejects.toThrow('No Kestrel window');
  const ui = new WebSocket('ws://127.0.0.1:' + port + '/ws', { headers: { Authorization: 'Bearer ' + token } });
  try {
    const opened: string[] = [];
    ui.on('message', raw => {
      const event = JSON.parse(String(raw));
      if (event.type === 'open-session') opened.push(event.sessionId);
    });
    await once(ui, 'open');
    ui.send(JSON.stringify({ type: 'session-window' }));
    const pong = once(ui, 'pong');
    ui.ping();
    await pong;
    expect(await run('open', id)).toEqual({ id, requested: true });
    await until(() => opened.length === 1);
    expect(opened).toEqual([id]);
    await run('stop', id);
    await until(() => events.some(e => (e as {type: string}).type === 'live'));
  } finally { ui.close(); }
  await app.close();
  closed = true;
  expect(await ended).toContain('disconnected');
});

test('refuses unsupported providers, unregistered folders, unknown ids, invalid flags and stale credentials', async () => {
  await expect(run('create', '--agent', 'other', '--project', repo, '--prompt', 'go')).rejects.toThrow('kestrel agent');
  await expect(run('create', '--agent', 'codex', '--project', data, '--prompt', 'go')).rejects.toThrow('registered');
  await expect(run('stop', '../other')).rejects.toThrow('No active');
  await expect(run('list', '--open')).rejects.toThrow();
  publishStoreLaunch(data, port, 'stale');
  await expect(run('list')).rejects.toThrow();
  expect(fake.starts).toHaveLength(0);
});
