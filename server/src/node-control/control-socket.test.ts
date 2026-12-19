import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { gitStatusOf } from '@kestrel/agent-contract/shared/node-git-status';
import { NO_BROWSER } from '../shared/node-status-fixture.ts';
import { EMPTY_GIT_SETTINGS } from '@kestrel/agent-contract/shared/node-git';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { askNode, noNodeRunning, outcomeOf, runClient } from './client.ts';
import { listenControl, type ControlSocket } from './control-socket.ts';
import { checkSocketPathLength, nodeSocketPath, SOCKET_PATH_MAX_BYTES } from './socket-path.ts';
import { nodeStatusOf, type NodeStatus } from '@kestrel/agent-contract/shared/node-status';
import type { Agent } from '@kestrel/agent-contract/model';
import { notBuiltReason, NODE_COMMAND_NAMES, NODE_COMMANDS, type NodeAgentState } from '@kestrel/agent-contract/shared/node-commands';

// A short folder: a Unix socket's path is limited to about a hundred bytes.
let dir: string;
let control: ControlSocket | null;
let stops: number;
const noJoin = async () => ({ ok: false, text: 'not in this test' });
const noGit = async () => ({ name: 'Worker node 1', repositories: [], others: [], accountUnknown: null, othersUnknown: null });
const noUninstall = async () => ({ ok: false as const, reason: 'not in this test' });
const rechecked: Agent[][] = [];
const noAgents = async (recheck: readonly Agent[]): Promise<NodeAgentState[]> => {
  rechecked.push([...recheck]);
  return [{ agent: 'claude', canRun: true, why: null }, { agent: 'opencode', canRun: false, why: 'OpenCode is not signed in on Worker node 1. Run `kestrel node agents` there.' }];
};

const status: NodeStatus = nodeStatusOf({
  version: '0.0.34',
  kind: 'node',
  platform: 'linux',
  name: 'Worker node 1',
  connect: { enabled: true, unavailable: null, account: { state: 'signed-out', reason: null }, link: { state: 'off' }, inAccount: false, removed: false, storage: 'file' },
  agents: ['claude'],
  availability: { available: ['claude'], notes: {} },
  sandbox: { available: true },
  git: gitStatusOf(EMPTY_GIT_SETTINGS, false),
  browser: NO_BROWSER,
  host: { user: 'kestrel', lingering: 'on', service: { manager: 'systemd', installed: true, active: true, mainPid: 4242 }, disk: { path: '/home/user/.kestrel', freeBytes: 50 * 1024 ** 3 }, bundle: { version: '0.0.34', path: '/home/user/.kestrel/node/0.0.34' } }, pid: 4242,
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'kn-'));
  stops = 0;
  control = null;
  rechecked.length = 0;
});
afterEach(async () => {
  await control?.close();
  rmSync(dir, { recursive: true, force: true });
});

const start = async (path = nodeSocketPath(dir), extra: { store?: (args: unknown) => Promise<unknown>; artifacts?: (args: unknown) => Promise<unknown> } = {}) => (control = await listenControl(path, { status: async () => status, stop: () => void stops++, join: noJoin, uninstall: noUninstall, agents: noAgents, git: noGit, ...extra }));

/** One raw line out, everything the node says back. */
const raw = (path: string, line: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const socket = connect(path);
    let received = '';
    socket.setEncoding('utf8');
    socket.once('connect', () => socket.write(line));
    socket.on('data', (chunk: string) => (received += chunk));
    socket.once('error', reject);
    socket.once('close', () => resolve(received));
  });

describe('the control socket', () => {
  test('is created so that only the user can open it (mode 600)', async () => {
    const { path } = await start();
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  test('answers status with the status of the node', async () => {
    const { path } = await start();
    const reply = await askNode(path, 'status');
    expect(reply).toEqual({ ok: true, command: 'status', status });
  });

  test('stop is answered first and then the node is asked to stop', async () => {
    const { path } = await start();
    const reply = await askNode(path, 'stop');
    expect(reply).toEqual({ ok: true, command: 'stop', message: 'Stopping.' });
    expect(stops).toBe(1);
  });

  test('uninstall answers with what the node did, or its refusal, and stops nothing itself', async () => {
    let answer: { ok: true; message: string } | { ok: false; reason: string } = { ok: false, reason: 'Not uninstalled: "Fix login" has 2 uncommitted files.' };
    control = await listenControl(nodeSocketPath(dir), { status: async () => status, stop: () => void stops++, join: noJoin, uninstall: async () => answer, agents: noAgents, git: noGit });
    expect(await askNode(control.path, 'uninstall')).toEqual({ ok: false, reason: 'Not uninstalled: "Fix login" has 2 uncommitted files.' });
    answer = { ok: true, message: 'Removed this node from your Kestrel Connect account.' };
    expect(await askNode(control.path, 'uninstall')).toEqual({ ok: true, command: 'uninstall', message: 'Removed this node from your Kestrel Connect account.' });
    expect(stops).toBe(0);
  });

  test('the terminal’s own commands are not taken on the socket', async () => {
    const { path } = await start();
    for (const command of ['start', 'logs', 'configure', 'setup', 'upgrade']) expect(JSON.parse(await raw(path, `${JSON.stringify({ command })}\n`))).toMatchObject({ ok: false, reason: expect.stringContaining('is not a command the node answers') });
  });

  test('every command on the list is built in this version (a later one would answer with notBuiltReason)', () => {
    expect(NODE_COMMAND_NAMES.filter((name) => !NODE_COMMANDS[name].built)).toEqual([]);
    expect(notBuiltReason('git')).toBe('"git" is not built yet in this version of kestrel.');
  });

  test('agents: the node asks its agents again, forgetting those named in recheck, and says what it tells other devices', async () => {
    const { path } = await start();
    const reply = JSON.parse(await raw(path, `${JSON.stringify({ command: 'agents', recheck: ['codex', 'codex', 'opencode'] })}\n`));
    expect(reply).toEqual({ ok: true, command: 'agents', agents: [{ agent: 'claude', canRun: true, why: null }, { agent: 'opencode', canRun: false, why: 'OpenCode is not signed in on Worker node 1. Run `kestrel node agents` there.' }] });
    expect(rechecked).toEqual([['codex', 'opencode']]);
    expect(JSON.parse(await raw(path, '{"command":"agents"}\n'))).toMatchObject({ ok: true });
    expect(rechecked.at(-1)).toEqual([]);
  });

  test('agents: a recheck that names something other than an agent is refused, and nothing is asked', async () => {
    const { path } = await start();
    for (const recheck of ['codex', ['shell'], ['claude', 'codex', 'opencode', 'claude'], [1]]) {
      expect(JSON.parse(await raw(path, `${JSON.stringify({ command: 'agents', recheck })}\n`))).toEqual({ ok: false, reason: '"recheck" names agents: claude, codex, opencode.' });
    }
    expect(rechecked).toEqual([]);
  });

  test('git: the node reads its git settings again and answers what only it knows', async () => {
    const { path } = await start();
    expect(JSON.parse(await raw(path, `${JSON.stringify({ command: 'git' })}\n`))).toEqual({ ok: true, command: 'git', git: { name: 'Worker node 1', repositories: [], accountUnknown: null, others: [], othersUnknown: null } });
    expect(stops).toBe(0);
  });

  test('the private store socket takes a store request larger than a status request', async () => {
    const store = vi.fn(async (operation: unknown) => operation);
    const { path } = await start(undefined, { store });
    const operation = { input: { op: 'put', collection: 'tickets', id: 'A', fields: { text: 'a'.repeat(1500) } } };
    expect(await askNode(path, 'store', undefined, undefined, operation)).toEqual({ ok: true, command: 'store', store: operation });
    expect(store).toHaveBeenCalledOnce();
  });

  test('the store socket takes a batch of 500 full records in one request', async () => {
    const store = vi.fn(async (operation: unknown) => operation);
    const { path } = await start(undefined, { store });
    const records = Array.from({ length: 500 }, (_, i) => ({ id: `R-${i}`, fields: { text: 'a'.repeat(7000) } }));
    const operation = { input: { op: 'put-many', collection: 'tickets', records } };
    expect(await askNode(path, 'store', undefined, undefined, operation)).toMatchObject({ ok: true, command: 'store' });
    expect(store).toHaveBeenCalledOnce();
  });

  test('the private socket takes an artifacts request carrying a version\'s bytes, and answers with bytes', async () => {
    const artifacts = vi.fn(async (request: unknown) => ({ name: 'big.bin', version: 1, kind: 'File', bytes: (request as { input: { bytes: string } }).input.bytes }));
    const { path } = await start(undefined, { artifacts });
    const bytes = Buffer.alloc(3 * 1024 * 1024, 7).toString('base64');
    const request = { input: { op: 'put', name: 'big.bin', bytes } };
    const reply = await askNode(path, 'artifacts', undefined, undefined, request);
    expect(reply).toMatchObject({ ok: true, command: 'artifacts', artifacts: { name: 'big.bin', bytes } });
    expect(artifacts).toHaveBeenCalledOnce();
    // Without its handler (the node still starting), it says so.
    await control!.close();
    const bare = await start();
    expect(await askNode(bare.path, 'artifacts', undefined, undefined, request)).toEqual({ ok: false, reason: 'The node is still starting. Try again in a moment.' });
  });

  test('an unknown command is refused, saying which commands there are', async () => {
    const { path } = await start();
    const reply = JSON.parse(await raw(path, '{"command":"shell"}\n'));
    expect(reply).toMatchObject({ ok: false });
    expect(reply.reason).toBe('"shell" is not a command the node answers. The commands are status, stop, join, agents, git, store, artifacts, jobs, cleanup, uninstall.');
  });

  test('a request that is not JSON, or too long, is refused and never reaches a command', async () => {
    const { path } = await start();
    expect(JSON.parse(await raw(path, 'status\n'))).toMatchObject({ ok: false });
    expect(JSON.parse(await raw(path, `${'x'.repeat(2000)}`))).toEqual({ ok: false, reason: 'That request is too long.' });
    expect(stops).toBe(0);
  });

  test('a node that fails to answer status gives its reason, not a crash', async () => {
    control = await listenControl(nodeSocketPath(dir), { status: async () => Promise.reject(new Error('The node is still starting.')), stop: () => undefined, join: noJoin, uninstall: noUninstall, agents: noAgents, git: noGit });
    expect(await askNode(control.path, 'status')).toEqual({ ok: false, reason: 'The node is still starting.' });
  });

  test('is removed when it is closed', async () => {
    const { path } = await start();
    await control!.close();
    control = null;
    expect(() => statSync(path)).toThrow();
  });
});

describe('a node that must not start', () => {
  test('refuses when another node is already answering at the socket', async () => {
    await start();
    await expect(listenControl(nodeSocketPath(dir), { status: async () => status, stop: () => undefined, join: noJoin, uninstall: noUninstall, agents: noAgents, git: noGit })).rejects.toThrow(/already running/);
  });

  test('takes over a socket a dead node left behind', async () => {
    const path = nodeSocketPath(dir);
    const dead = createServer();
    await new Promise<void>((resolve) => dead.listen(path, () => resolve()));
    // The listener is gone but its file stays: kill the server without letting it unlink.
    (dead as unknown as { _handle: { close(): void } })._handle.close();
    await expect(start(path)).resolves.toMatchObject({ path });
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  test('refuses when something that is not a socket is in the way', async () => {
    writeFileSync(nodeSocketPath(dir), 'not a socket');
    await expect(start()).rejects.toThrow(/not a socket/);
  });

  test('refuses when its folder can be changed by other users', async () => {
    const shared = join(dir, 'shared');
    mkdirSync(shared);
    chmodSync(shared, 0o777);
    await expect(start(join(shared, 'node.sock'))).rejects.toThrow(/can be changed by other users/);
  });

  test('refuses a path too long for a Unix socket, saying so', async () => {
    const long = join(dir, 'x'.repeat(SOCKET_PATH_MAX_BYTES));
    expect(() => checkSocketPathLength(long)).toThrow(/too long for a Unix socket/);
    await expect(start(long)).rejects.toThrow(/too long/);
  });
});

describe('the terminal’s side', () => {
  test('says plainly that no node is running, and exits non-zero', async () => {
    const path = nodeSocketPath(dir);
    const out: string[] = [];
    const err: string[] = [];
    const code = await runClient(path, 'status', (l) => out.push(l), (l) => err.push(l));
    expect(code).toBe(1);
    expect(out).toEqual([]);
    expect(err).toEqual([noNodeRunning(path)]);
  });

  test('prints the status and exits 0', async () => {
    const { path } = await start();
    const out: string[] = [];
    const code = await runClient(path, 'status', (l) => out.push(l), () => undefined);
    expect(code).toBe(0);
    expect(out.join('\n')).toContain('Worker node 1: worker node, Kestrel 0.0.34 on Linux');
  });

  test('a refusal goes to the error output with a non-zero exit', async () => {
    const { path } = await start();
    const err: string[] = [];
    const code = await runClient(`${path}.nobody`, 'status', () => undefined, (l) => err.push(l));
    expect(code).toBe(1);
    expect(err).toEqual([noNodeRunning(`${path}.nobody`)]);
  });

  test('outcomeOf words each kind of answer', () => {
    expect(outcomeOf({ ok: true, command: 'stop', message: 'Stopping.' })).toEqual({ lines: ['Stopping.'], code: 0, stderr: false });
    expect(outcomeOf({ ok: false, reason: 'no' })).toEqual({ lines: ['no'], code: 1, stderr: true });
  });
});
