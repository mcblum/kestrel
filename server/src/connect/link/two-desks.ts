// Two desks of one account on the fake service and its relay, each with the real Connect module and a real runtime
// whose agents are fakes, the laptop serving its window over HTTP and WebSocket: what the tests of a session that
// runs on another computer share (remote-sessions.test.ts, remote-actions.test.ts). Not imported by the app.
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import type { AgentAdapter } from '@kestrel/agent-contract';
import { createKestrelServer, type KestrelServerOptions } from '../../http.ts';
import { SELECTABLE_AGENTS, type Agent, type LivePatch } from '@kestrel/agent-contract/core';
import { memoryPersistence } from '../../persistence/memory.ts';
import type { Persistence } from '../../persistence/types.ts';
import { createProject } from '../../project-store.ts';
import { sampleUsername } from '../../git-settings/github-login.ts';
import { SessionRuntime } from '../../runtime.ts';
import { memorySettings } from '../../suggestions/prefs.ts';
import { testTempDir } from '../../test-temp.ts';
import { FakeAgents, quiesce, quiesceWith, until } from '../../test-agent.ts';
import { Workspace } from '../../workspace.ts';
import { detailsSources } from '../../details-api.ts';
import { sessionRoutes, type SessionRouteDeps } from '../../session-routes.ts';
import { ConnectDispatcher } from '../dispatcher.ts';
import { connectLists } from '../lists.ts';
import { FakeIdentity, FakeRelay, FakeService, fakeListener, tokensFor } from './connect-fakes.ts';
import { CONNECT_PREFS_KEY, KestrelConnect, type ConnectDeps } from './connect.ts';
import { heldSource } from './held.ts';
import { seenSource } from './seen-sync.ts';
import { arrangementSource } from './arrangement-sync.ts';
import { followupsSource } from './followups-sync.ts';
import { scopesSource } from './scopes-sync.ts';
import { cleanupSource } from './cleanup-sync.ts';
import { settingsSource } from './settings-sync.ts';
import { mcpSource } from './mcp-sync.ts';
import { memorySecrets } from '../../mcp-servers/secrets.ts';
import { accountPorts, McpServerStore, portsBeforeAccount } from '../../mcp-servers/store.ts';
import { bearingsAcrossSource } from './bearings-sync.ts';
import { memoryQueueStore } from './held-queue.ts';
import { pushSource } from './push.ts';
import { memoryVault } from './vault.ts';
import { wireElsewhere } from '../../delegate-elsewhere/wire.ts';
import { fileShareStore } from '../../kestrel-vault/store.ts';
import { vaultProjects } from '../../kestrel-vault/projects.ts';

const TOKEN = 'test-token';
let cleanup: Array<() => Promise<void> | void> = [];

/** Closes what the last test opened; a test file calls it after each test. */
export async function closeDesks(): Promise<void> {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
}

/** What a desk is built with beyond the defaults. */
export interface DeskOptions {
  withGuide?: boolean;
  beforeConnect?: (name: string, workspace: Workspace, runtime: SessionRuntime) => Promise<void>;
  /** Writes and reads the account's projects (project-sync.ts), so another computer's clone of a repository is this one's project too. */
  projects?: boolean;
  jobs?: boolean;
  agents?: boolean;
  /** Carries the clean-up book (cleanup-sync.ts). */
  cleanup?: boolean;
  /** Carries the settings book (settings-sync.ts). */
  accountSettings?: boolean;
  accountVault?: boolean;
  /** Carries the account's MCP servers (mcp-sync.ts), each desk with a store of its own. */
  mcpServers?: boolean;
  /** Carries Kestrel Artifacts (artifacts-sync.ts). */
  artifacts?: boolean;
  /** Who writes a followup checklist from a reply (session-routes.ts); none: the route says no model is available. */
  followupAsks?: SessionRouteDeps['followupAsks'];
  /** What a desk's store is, by its name (default: a new one in memory), and whose account it signs in to. */
  persistence?: (name: string) => Persistence;
  subject?: string;
  /** Run once Connect has started and before the MCP servers know the account, where start-server.ts has a gap too. */
  beforeJoin?: (name: string, mcp: McpServerStore) => Promise<void>;
  /** At most how often the phone's records are written (held.ts), as the app passes `PHONE_RECORDS_MS`. */
  phoneRecordsMs?: number;
  /** How long a request to the other desk is waited for (default 400 ms). */
  callTimeoutMs?: number;
}

/** A desk of the account: the real Connect module with a dispatcher over a real runtime, every agent a fake. */
export async function newDesk(service: FakeService, relay: FakeRelay, name: string, setup?: ConnectDeps['setup'], opts: DeskOptions = {}) {
  const persistence = opts.persistence?.(name) ?? memoryPersistence();
  const workspace = new Workspace(persistence, Date.now, opts.withGuide);
  const fake = new FakeAgents();
  const adapters = Object.fromEntries(SELECTABLE_AGENTS.map((a): [Agent, AgentAdapter] => [a, { ...fake.adapter(), agent: a }])) as Record<Agent, AgentAdapter>;
  const mcpSecrets = memorySecrets();
  const mcp = opts.mcpServers ? new McpServerStore(persistence, mcpSecrets, (projectId) => desk.secretSync?.credentials(projectId) ?? null, portsBeforeAccount(() => workspace.projectNames())) : null;
  const runtime = new SessionRuntime(workspace, adapters, testTempDir('kestrel-remote-'), { git: { username: sampleUsername }, ...(mcp ? { mcpServers: mcp } : {}) });
  await opts.beforeConnect?.(name, workspace, runtime);
  const sharePath = opts.accountVault ? join(testTempDir('kestrel-vault-'), 'vault-shares.sealed') : null;
  const settings = memorySettings();
  // The session page's routes, as index.ts builds them; sample pull requests, so no host is asked.
  const details = detailsSources(true);
  const page = sessionRoutes({ workspace, runtime, details: { sources: details, sample: true }, ...(opts.followupAsks ? { followupAsks: opts.followupAsks } : {}) });
  runtime.sessionRoute = page.route;
  // Its lists as the app's dispatcher has them, pull requests and all (start.ts).
  const lists = connectLists(runtime.reviewPrefs, null, null, { store: details.store, prefs: runtime.gitPrefs, workspace });
  await settings.putSetting(CONNECT_PREFS_KEY, JSON.stringify({ enabled: true }));
  const connectDeps: ConnectDeps = {
    background: workspace.background,
    vault: memoryVault({ tokens: tokensFor(0, Date.now(), opts.subject), device: null }),
    ...(sharePath ? { secretSync: { store: fileShareStore(sharePath, Buffer.alloc(32, 1)), projects: (local: string) => vaultProjects(workspace, local) } } : {}),
    identity: new FakeIdentity(),
    service,
    settings,
    computerName: name,
    projectIds: async () => (await workspace.state()).projects.map(({ id }) => id),
    listen: fakeListener().listen,
    here: name,
    dispatch: (deviceId, send, desk) => new ConnectDispatcher({ workspace, runtime, deviceId, here: name, send, desk, keptOff: () => [], sessionRoute: page.route, lists }),
    held: { source: heldSource(workspace, runtime, connectLists(runtime.reviewPrefs, null, null)), queue: memoryQueueStore() },
    push: { source: pushSource(workspace, runtime, null, null) },
    replica: workspace.account,
    seen: seenSource(workspace),
    arrangement: arrangementSource(workspace),
    followups: followupsSource(workspace),
    scopes: scopesSource(workspace),
    ...(opts.jobs ? { jobs: workspace } : {}),
    ...(opts.agents ? { agents: workspace } : {}),
    ...(opts.cleanup ? { cleanup: cleanupSource(workspace, runtime.cleanupPrefs) } : {}),
    ...(opts.accountSettings ? { accountSettings: settingsSource(workspace) } : {}),
    ...(mcp ? { mcpServers: mcpSource(mcp, () => workspace.projectNames()) } : {}),
    ...(opts.artifacts ? { artifacts: { store: runtime.artifacts, settings, workspace, projects: () => vaultProjects(workspace, runtime.workflows.machine()), factories: () => runtime.factories.own() } } : {}),
    bearings: bearingsAcrossSource(workspace),
    // Each computer's projects, written and read as the app does: only for the tests that need them (delegate-elsewhere/).
    ...(opts.projects ? { projects: workspace.accountProjects } : {}),
    callTimeoutMs: opts.callTimeoutMs ?? 400,
    ...(opts.phoneRecordsMs !== undefined ? { phoneRecordsMs: opts.phoneRecordsMs } : {}),
    ...(setup ? { setup } : {}),
  };
  const desk: KestrelConnect = new KestrelConnect(connectDeps);
  cleanup.push(() => desk.close());
  const count = service.sockets.length;
  await desk.start();
  // After Connect has started, as start-server.ts does: its first pass may run before the list knows the account.
  if (mcp) {
    await opts.beforeJoin?.(name, mcp);
    mcp.join(accountPorts(desk, () => workspace.projectNames()));
    runtime.vault = desk.secretSync;
  }
  await until(() => service.sockets.length > count, `${name} dials`);
  relay.wire();
  await until(() => desk.view().link.state === 'connected', `${name} connects`);
  let unwire = wireElsewhere(runtime, workspace, desk);
  cleanup.push(() => unwire());
  // As start-server.ts does: the account's archives of this computer's sessions are carried out by its own archive.
  workspace.arrangement.attachArchives({ archive: (id) => runtime.archiveSession(id), restore: (id) => workspace.setArchived('session', id, false) });
  /** This desk's turns and session chains waited out; its debounced uploads are left for the test to run (test-agent.ts `quiesceWith`). */
  const settle = () => quiesceWith({ debounces: 'leave' }, workspace, fake);
  /** Kestrel closed and opened again with the service away: a new Connect over what the old one stored, not connected. */
  const restartOffline = async () => {
    unwire();
    await desk.close();
    const again = new KestrelConnect(connectDeps);
    cleanup.push(() => again.close());
    await again.start();
    unwire = wireElsewhere(runtime, workspace, again);
    return again;
  };
  return { mcp: mcp!, mcpSecrets, restartOffline, vault: connectDeps.vault, workspace, runtime, fake, desk, settings, persistence, settle, page, sharePath, id: () => desk.device()!.id };
}

/** A window's POST as it came back: the status, and the body's error or answer (null for 204). */
export interface Posted {
  status: number;
  body: ({ error?: string } & Record<string, unknown>) | null;
}

/** Another computer asks to join the account `laptop` is in, which lets it in with both codes. */
export async function joinDesk(service: FakeService, relay: FakeRelay, laptop: Desk, name: string, setup?: ConnectDeps['setup'], opts: DeskOptions = {}): Promise<Desk> {
  const before = new Set(laptop.desk.view().requests.map((r) => r.id));
  const asking = () => laptop.desk.view().requests.find((r) => !before.has(r.id));
  const joining = await newDesk(service, relay, name, setup, opts);
  await until(() => asking() !== undefined, `the laptop hears the ${name} ask`);
  const { id } = asking()!;
  laptop.desk.openRequest(id);
  await until(() => joining.desk.view().joining?.state === 'code', `the ${name} shows a code`);
  await laptop.desk.typeCode(id, (joining.desk.view().joining as { code: string }).code);
  await until(() => joining.desk.view().joining?.state === 'confirm', `the ${name} asks for the second code`);
  await joining.desk.confirmJoin(laptop.desk.view().requests.find((r) => r.id === id)!.code!);
  await until(() => joining.desk.keys.ready() !== null && laptop.desk.keys.member(joining.id()) !== null && joining.desk.keys.member(laptop.id()) !== null, 'each is in the other’s keyring');
  return joining;
}

/** The laptop makes the account; the Mac mini asks to join and the laptop lets it in with both codes. */
export async function account(setup: { laptop?: ConnectDeps['setup']; mini?: ConnectDeps['setup'] } = {}, opts: DeskOptions = {}, whileAlone?: (laptop: Desk, service: FakeService) => Promise<void>) {
  const service = new FakeService();
  const relay = new FakeRelay(service);
  const laptop = await newDesk(service, relay, 'MacBook Pro', setup.laptop, opts);
  await until(() => laptop.desk.keys.ready() !== null, 'the account key is made');
  // The laptop as the account's only computer, before the Mac mini asks.
  await whileAlone?.(laptop, service);
  const mini = await joinDesk(service, relay, laptop, 'Mac mini', setup.mini, opts);
  /** Both desks' background work waited out together, until neither has any (test-agent.ts `quiesce`). */
  const quiet = () => quiesce(laptop.workspace, laptop.fake, mini.workspace, mini.fake);
  return { service, relay, laptop, mini, quiesce: quiet };
}

export type Desk = Awaited<ReturnType<typeof newDesk>>;

/**
 * The laptop's window: its HTTP routes and one WebSocket, recording the live patches it is sent. `withRuntime`
 * serves it with the laptop's own runtime too, as the app does (its drafts are where a reply's files are).
 */
export async function laptopWindow(laptop: Desk, withRuntime = false, options: KestrelServerOptions = {}) {
  const policy = { token: TOKEN, allowedOrigins: ['http://localhost:5173'], port: 0 };
  const app = createKestrelServer(laptop.workspace, policy, withRuntime ? laptop.runtime : undefined, { connect: laptop.desk, ...options });
  await app.listen();
  cleanup.push(() => app.close());
  policy.port = (app.server.address() as AddressInfo).port;
  const get = async (path: string) => (await fetch(`http://127.0.0.1:${policy.port}${path}`, { headers: { Authorization: `Bearer ${TOKEN}` } })).json();
  /** A POST as the window makes it: the status and the answer's body (null when there is none). */
  const post = async (path: string, body: unknown = {}): Promise<Posted> => {
    const res = await fetch(`http://127.0.0.1:${policy.port}${path}`, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  };
  /** A file uploaded to a draft, as the message box does it. */
  /** Any request as the window makes it: the status, the answer's body (null when there is none), and its type. */
  const call = async (method: string, path: string, body?: unknown): Promise<Posted & { type: string; bytes: Buffer }> => {
    const res = await fetch(`http://127.0.0.1:${policy.port}${path}`, { method, headers: { Authorization: `Bearer ${TOKEN}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const type = res.headers.get('content-type') ?? '';
    const bytes = Buffer.from(await res.arrayBuffer());
    return { status: res.status, type, bytes, body: res.status === 204 || !type.includes('json') ? null : JSON.parse(bytes.toString('utf8')) };
  };
  const upload = async (draftId: string, name: string, type: string, bytes: Buffer): Promise<{ id: string }> => {
    const res = await fetch(`http://127.0.0.1:${policy.port}/api/attachments/drafts/${draftId}?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': type }, body: new Uint8Array(bytes) });
    return (await res.json()) as { id: string };
  };
  const socket = new WebSocket(`ws://127.0.0.1:${policy.port}/ws?token=${TOKEN}`, { origin: 'http://localhost:5173' });
  const live: { sessionId: string; patch: LivePatch }[] = [];
  const pullRequests: Record<string, unknown>[] = [];
  socket.on('message', (raw) => {
    const m = JSON.parse(String(raw)) as { type?: string; sessionId: string; patch: never; changes?: Record<string, unknown>; all?: Record<string, unknown> };
    if (m.type === 'live') live.push(m);
    if (m.type === 'pull-requests') pullRequests.push(m.changes ?? m.all ?? {});
  });
  await new Promise((resolve) => socket.once('open', resolve));
  cleanup.push(() => socket.close());
  return { get, post, call, upload, live, pullRequests, send: (m: object) => socket.send(JSON.stringify(m)) };
}

/** The Mac mini runs a session of `agent` with `turns` turns, held whole on the account; the laptop reads the feed. */
export async function remoteSession(a: Awaited<ReturnType<typeof account>>, agent: Agent, turns: number) {
  const { laptop, mini } = a;
  mini.fake.script = (turn) => turn.emit({ type: 'message', id: `a${turn.n}`, text: `answer ${turn.n}`, delta: `answer ${turn.n}`, done: true });
  const project = await createProject(mini.workspace, { name: 'Shop' });
  const session = await mini.runtime.start({ agent, projectId: project.id, prompt: 'question 1' });
  await mini.settle();
  for (let n = 2; n <= turns; n++) {
    await mini.runtime.reply(session.id, `question ${n}`);
    await mini.settle();
  }
  await mini.desk.held!.run();
  await laptop.desk.replica!.run();
  await until(async () => (await laptop.workspace.view()).sessions.some((s) => s.id === session.id), 'the laptop lists the session');
  return session;
}

