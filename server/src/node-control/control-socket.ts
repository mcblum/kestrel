// The terminal's way into a running worker node: a Unix domain socket in Kestrel's data folder that only the
// user can open (mode 600), speaking the closed list in shared/node-commands.ts. It is not the HTTP listener and
// carries none of its routes. One request per connection, one line of JSON each way; `join` alone goes on as a
// conversation of typed lines after its request (join-socket.ts).
import { chmodSync, existsSync, lstatSync, unlinkSync } from 'node:fs';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { dirname } from 'node:path';
import type { Agent } from '@kestrel/agent-contract/model';
import { NODE_CLEANUP_USAGE, parseNodeCleanup, type NodeCleanupArgs, NODE_JOBS_USAGE, parseNodeJobs, type NodeJobsArgs, NODE_COMMANDS, NODE_REQUEST_MAX_BYTES, NODE_STORE_REQUEST_MAX_BYTES, NODE_ARTIFACTS_REQUEST_MAX_BYTES, notBuiltReason, parseNodeRequest, parseRecheck, type NodeAgentState, type NodeGitFacts, type NodeReply } from '@kestrel/agent-contract/shared/node-commands';
import type { NodeStatus } from '@kestrel/agent-contract/shared/node-status';
import { Refused } from '@kestrel/agent-contract/refused';
import { checkSocketPathLength } from './socket-path.ts';
import { converse, type JoinRun } from './join-socket.ts';

const REQUEST_TIMEOUT_MS = 5000;
const OWNER_ONLY = 0o600;

/** What the commands that are built do. */
export interface ControlHandlers {
  status(): Promise<NodeStatus>;
  /** Begin stopping the node. Called after the reply has been sent. */
  stop(): void;
  /** Sign in and ask to join the account, as a conversation with the terminal (node-control/join-flow.ts). */
  join: JoinRun;
  /** The node's part of uninstalling: refuse while work is not pushed, else leave the account (uninstall-node.ts). */
  uninstall(): Promise<{ ok: true; message: string } | { ok: false; reason: string }>;
  /** The node's part of `kestrel node agents`: forget what it knew of `recheck`, ask every agent again, and say what it now tells other devices. */
  agents(recheck: readonly Agent[]): Promise<NodeAgentState[]>;
  /** The node's part of `kestrel node git`: read its git settings again, and say what only it knows (git-node.ts). */
  git(): Promise<NodeGitFacts>;
  jobs?(args: NodeJobsArgs): Promise<string>;
  store?(args: unknown): Promise<unknown>;
  /** `kestrel artifacts` (artifacts/command.ts). */
  artifacts?(args: unknown): Promise<unknown>;
  /** The node's part of `kestrel node cleanup`: what it would remove, or (with `yes`) removed (cleanup/node-command.ts). */
  cleanup?(args: NodeCleanupArgs): Promise<string>;
}

export interface ControlSocket {
  path: string;
  close(): Promise<void>;
}

/** Whether something answers a connection at `path`. */
function answers(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = connect(path);
    probe.once('connect', () => (probe.destroy(), resolve(true)));
    probe.once('error', () => resolve(false));
  });
}

/**
 * Makes `path` ready to listen on, or throws `Refused` saying why the node must not start: its folder can be
 * changed by other users, something that is not a socket is in the way, or another node is running. A socket
 * left by a node that died is removed.
 */
async function prepare(path: string): Promise<void> {
  checkSocketPathLength(path);
  const folder = lstatSync(dirname(path));
  // A folder others may write to (and without the sticky bit) lets them replace the socket.
  if ((folder.mode & 0o022) !== 0 && (folder.mode & 0o1000) === 0) throw new Refused(`${dirname(path)} can be changed by other users, so its control socket could not be kept private. Make it yours alone (chmod 700).`);
  if (!existsSync(path)) return;
  const found = lstatSync(path);
  if (!found.isSocket()) throw new Refused(`${path} is in the way and is not a socket. Remove it, then start the node again.`);
  if (await answers(path)) throw new Refused(`A node is already running here: something answers at ${path}.`);
  unlinkSync(path);
}

/** The socket really is the user's alone, or throws. */
function checkPrivate(path: string): void {
  const found = lstatSync(path);
  const mine = typeof process.getuid !== 'function' || found.uid === process.getuid();
  if (!mine || (found.mode & 0o077) !== 0) throw new Refused(`The control socket at ${path} could not be made private to you, so the node will not start.`);
}

function reply(socket: Socket, answer: NodeReply, then?: () => void): void {
  socket.end(`${JSON.stringify(answer)}\n`, then);
}

async function answer(line: string, handlers: ControlHandlers): Promise<{ reply: NodeReply; after?: () => void }> {
  const parsed = parseNodeRequest(line);
  if (!parsed.ok) return { reply: { ok: false, reason: parsed.reason } };
  const { command } = parsed;
  if (!NODE_COMMANDS[command].built) return { reply: { ok: false, reason: notBuiltReason(command) } };
  if (command === 'status') return { reply: { ok: true, command, status: await handlers.status() } };
  if (command === 'stop') return { reply: { ok: true, command, message: 'Stopping.' }, after: handlers.stop };
  if (command === 'agents') {
    const asked = parseRecheck(line);
    if (!asked.ok) return { reply: { ok: false, reason: asked.reason } };
    return { reply: { ok: true, command, agents: await handlers.agents(asked.recheck) } };
  }
  if (command === 'git') return { reply: { ok: true, command, git: await handlers.git() } };
  if (command === 'store') {
    if (!handlers.store) return { reply: { ok: false, reason: 'The factory store is unavailable on this node.' } };
    return { reply: { ok: true, command, store: await handlers.store((JSON.parse(line) as { store?: unknown }).store) } };
  }
  if (command === 'artifacts') {
    if (!handlers.artifacts) return { reply: { ok: false, reason: 'The node is still starting. Try again in a moment.' } };
    return { reply: { ok: true, command, artifacts: await handlers.artifacts((JSON.parse(line) as { artifacts?: unknown }).artifacts) } };
  }
  if (command === 'jobs') {
    const args = parseNodeJobs((JSON.parse(line) as { jobs?: unknown }).jobs);
    if (!args) return { reply: { ok: false, reason: `Usage: ${NODE_JOBS_USAGE}` } };
    if (!handlers.jobs) return { reply: { ok: false, reason: 'Scheduled jobs are unavailable on this node.' } };
    return { reply: { ok: true, command, message: await handlers.jobs(args) } };
  }
  if (command === 'cleanup') {
    const args = parseNodeCleanup((JSON.parse(line) as { cleanup?: unknown }).cleanup);
    if (!args) return { reply: { ok: false, reason: `Usage: ${NODE_CLEANUP_USAGE}` } };
    if (!handlers.cleanup) return { reply: { ok: false, reason: 'The node is still starting. Try again in a moment.' } };
    return { reply: { ok: true, command, message: await handlers.cleanup(args) } };
  }
  if (command === 'uninstall') {
    const done = await handlers.uninstall();
    return { reply: done.ok ? { ok: true, command, message: done.message } : { ok: false, reason: done.reason } };
  }
  // `join` is a conversation and never reaches here (serve).
  return { reply: { ok: false, reason: notBuiltReason(command) } };
}

function serve(socket: Socket, handlers: ControlHandlers): void {
  let received = '';
  let size = 0;
  let handled = false;
  socket.setEncoding('utf8');
  socket.setTimeout(REQUEST_TIMEOUT_MS, () => socket.destroy());
  socket.on('error', () => socket.destroy());
  socket.on('data', (chunk: string) => {
    if (handled) return;
    received += chunk;
    // Counted as it comes, never by measuring the whole again: an artifacts request may be a hundred megabytes.
    size += Buffer.byteLength(chunk);
    const max = /^\s*\{\s*"command"\s*:\s*"store"/.test(received.slice(0, 64)) ? NODE_STORE_REQUEST_MAX_BYTES : /^\s*\{\s*"command"\s*:\s*"artifacts"/.test(received.slice(0, 64)) ? NODE_ARTIFACTS_REQUEST_MAX_BYTES : NODE_REQUEST_MAX_BYTES;
    if (size > max) {
      handled = true;
      return reply(socket, { ok: false, reason: 'That request is too long.' });
    }
    const end = received.indexOf('\n', Math.max(0, received.length - chunk.length));
    if (end === -1) return;
    handled = true;
    const line = received.slice(0, end);
    const parsed = parseNodeRequest(line);
    if (Buffer.byteLength(line) > NODE_REQUEST_MAX_BYTES && (!parsed.ok || (parsed.command !== 'store' && parsed.command !== 'artifacts'))) {
      return reply(socket, { ok: false, reason: 'That request is too long.' });
    }
    if (parsed.ok && parsed.command === 'join') return converse(socket, received.slice(end + 1), handlers.join);
    // The request is in: the answer may take a while (uninstall asks git and the service), and the terminal waits for it.
    socket.setTimeout(0);
    answer(line, handlers).then(
      (done) => reply(socket, done.reply, done.after),
      (error: unknown) => reply(socket, { ok: false, reason: error instanceof Error ? error.message : String(error) }),
    );
  });
}

/** Listens at `path`, private to the user, or throws `Refused`. */
export async function listenControl(path: string, handlers: ControlHandlers): Promise<ControlSocket> {
  await prepare(path);
  const server: Server = createServer((socket) => serve(socket, handlers));
  // Made under a umask that leaves the socket the user's alone from the first moment; checked after.
  const before = process.umask(0o177);
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, () => resolve());
    });
  } finally {
    process.umask(before);
  }
  try {
    chmodSync(path, OWNER_ONLY);
    checkPrivate(path);
  } catch (error) {
    server.close();
    if (existsSync(path)) unlinkSync(path);
    throw error;
  }
  return {
    path,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.unref();
        if (existsSync(path)) unlinkSync(path);
      }),
  };
}
