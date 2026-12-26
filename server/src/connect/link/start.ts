// Builds Kestrel Connect for the running server: the public service (KESTREL_CONNECT_URL for a
// self-hosted one), its realm, and the protected store: sealed under the app's keystore key when
// the app handed one over (app/vault-key.mjs), else a file only the user can read.
import { RECORD_READS_WINDOW_MS } from './record-reads.ts';
import { SEEN_SETTLE_MS } from './seen-sync.ts';
import { SETTLED_MS } from './replica-sync.ts';
import type { SessionRoute } from '../../session-routes.ts';
import type { TicketsApi } from '../../tickets/api.ts';
import { connectLists } from '../lists.ts';
import { connectCryptoProblem } from '../crypto-check.ts';
import { homedir, hostname } from 'node:os';
import { basename, delimiter, isAbsolute } from 'node:path';
import { findIn, installDirs } from '@kestrel/agent-host/agents/find-program';
import { readSetupRecordAndFiles } from '../../setup-inventory/index.ts';
import { nodeFs } from '../../setup-inventory/io.ts';
import { knownMcpServers } from '../../setup-inventory/mcp.ts';
import type { SetupChecks } from '@kestrel/setup';
import { executor } from '../../setup-actions/execute.ts';
import { installHostOf } from '../../setup-actions/host.ts';
import { nodeRunner, nodeSetupFs } from '../../setup-actions/io.ts';
import { projectAdder } from '../../setup-actions/projects.ts';
import { previewSetupList, sampleSetupList } from '../../seed-setup.ts';
import { ConnectDispatcher, type DeskOps, type NodeClones } from '../dispatcher.ts';
import { cloneProbe } from '../../project-clone/checks.ts';
import { ProjectCloner } from '../../project-clone/clone.ts';
import { nodeKeyReady } from '../../node-control/node-git-env.ts';
import { CLONES_FOLDER } from '@kestrel/agent-contract/projects';
import { hostPlatform } from '@kestrel/agent-host/host';
import type { SessionRuntime } from '../../runtime.ts';
import type { Envelope } from '@kestrel/agent-contract/connect';
import type { Workspace } from '../../workspace.ts';
import { join } from 'node:path';
import { CONNECT_SERVICE_URL, CONNECT_SIGN_IN } from '@kestrel/agent-contract/connect';
import type { KestrelKind } from '@kestrel/agent-contract/core';
import type { Platform } from '@kestrel/agent-contract/core';
import type { SettingStore } from '../../suggestions/prefs.ts';
import { KestrelConnect } from './connect.ts';
import { OidcProvider } from './identity.ts';
import { HttpConnectService } from './service.ts';
import { readVaultKey } from './vault.ts';
import { fileShareStore } from '../../kestrel-vault/store.ts';
import { vaultProjects } from '../../kestrel-vault/projects.ts';
import { PROTECTED_FILES } from '@kestrel/agent-contract/core';
import { connectVault, desktopAccountStore } from './desktop-accounts.ts';
import { seenSource } from './seen-sync.ts';
import { arrangementSource } from './arrangement-sync.ts';
import { followupsSource } from './followups-sync.ts';
import { scopesSource } from './scopes-sync.ts';
import { settingsSource } from './settings-sync.ts';
import { mcpSource } from './mcp-sync.ts';
import { cleanupSource } from './cleanup-sync.ts';
import { bearingsAcrossSource } from './bearings-sync.ts';
import { offersSource, offersWatch } from '../../remote-starts/offers.ts';
import { heldSource, PHONE_RECORDS_MS } from './held.ts';
import { fileQueueStore } from './held-queue.ts';
import { pushSource } from './push.ts';
import type { PullRequestStore } from '../../pull-requests/store.ts';
import type { ReviewRequestStore } from '../../review-requests/store.ts';
import type { TicketStore } from '../../tickets/store.ts';
import type { McpServerStore } from '../../mcp-servers/store.ts';
import { listNameOf, type McpServerView } from '@kestrel/agent-contract/connect'; import { sshHostsOf } from '@kestrel/agent-contract/connect';
import type { SetupFileRecord } from '../../shared/setup-files.ts';
import { mcpMissingOf, mcpStateOf, mcpTarget } from '../../setup-actions/mcp.ts';
import { homePathHere, type KnowledgeTarget } from '../../setup-actions/execute.ts';

/** The held conversations' upload queue: ids and hashes, no text and no key, so not a protected file. */
export const HELD_QUEUE_FILE = 'connect-held-queue.json';

export const SAMPLE_DATA_REASON = 'Kestrel Connect is off while Kestrel runs with sample data.';

/** The name other devices see: the host name without its local domain. */
export function computerName(name: string = hostname()): string {
  return name.replace(/\.(local|lan|home)$/i, '').trim() || 'This computer';
}

/**
 * How this computer names itself in what another device reads (a refusal, the offers): "your Mac" in the app; a worker
 * node, which is one of several computers somebody may have, by its name ("OpenCode is not signed in on build-01").
 */
export function hereOf(kind: KestrelKind, platform: Platform, name: string): string {
  if (kind === 'node') return name;
  return platform === 'mac' ? 'your Mac' : 'your computer';
}

/** A worker node clones a project it does not have when a session starts in it (item 64), and its mirror clones the rest (9.3); the app never does. One cloner per server, made once in start-server.ts and handed to the dispatcher and the mirror, so a project is cloned once. */
export function nodeClones(kind: KestrelKind, dataDir: string, workspace: Workspace): NodeClones | null {
  if (kind !== 'node') return null;
  const root = join(dataDir, CLONES_FOLDER);
  return { cloner: new ProjectCloner({ root, workspace }), probe: cloneProbe(root, () => nodeKeyReady(dataDir)) };
}

export function serviceUrl(env: NodeJS.ProcessEnv = process.env): string {
  const url = env.KESTREL_CONNECT_URL?.trim() || CONNECT_SERVICE_URL;
  return url.replace(/\/+$/, '');
}

/**
 * How this machine is read for its set-up record (setup-inventory/): only ever called by Kestrel
 * Connect with an account, so a Kestrel with no account never reads it. Projects kept off Kestrel
 * Connect are left out whole.
 */
function setupDepsBase(workspace: Workspace, runtime: SessionRuntime, fake: boolean, dataDir: string, mcpServers: McpServerStore | null): NonNullable<ConstructorParameters<typeof KestrelConnect>[0]['setup']> {
  const platform = hostPlatform();
  const home = homedir();
  const dirs = () => [...(process.env.PATH ?? '').split(delimiter).filter(Boolean), ...installDirs(home, platform, process.env)];
  const find = (name: string) => findIn(dirs(), name, platform, nodeFs.exists);
  // Hosts a set-up step reached over SSH with this computer's own key, while Kestrel runs.
  const reached = new Set<string>();
  // Kestrel's own MCP servers as last read, by name: the checks are answered from it, read before each list.
  let mcpViews = new Map<string, McpServerView>();
  // The knowledge base in use here, by repository key and name, as last read (18.15).
  const knowledge = runtime.knowledge;
  const projectsHere = async () => (await workspace.state()).projects;
  const inUse = async (): Promise<{ projectId: string; name: string; repo: string | null } | null> => {
    const { projectId } = await knowledge.settings();
    const project = projectId ? (await projectsHere()).find((p) => p.id === projectId) : undefined;
    return project ? { projectId: project.id, name: project.name, repo: (await knowledge.repositoryKeys(project))[0] ?? null } : null;
  };
  let knowledgeHere: { repo: string; name: string } | null = null;
  const knowledgeTarget: KnowledgeTarget = {
    current: async () => {
      const found = await inUse();
      return found && { projectId: found.projectId, name: found.name };
    },
    projectOf: async (repo) => {
      for (const p of await projectsHere()) if ((await knowledge.repositoryKeys(p)).includes(repo)) return { projectId: p.id, name: p.name };
      return null;
    },
    use: async (projectId) => void (await knowledge.setSettings({ projectId })),
  };
  // The file records of the last read of this machine, written beside its set-up record (18.3).
  let fileRecords: readonly SetupFileRecord[] = [];
  const checks: SetupChecks = {
    tool: (name) => (name === 'Xcode' ? platform === 'mac' && nodeFs.exists('/Applications/Xcode.app') : name === 'Homebrew' ? find('brew') !== null : find(name === 'bundler' ? 'bundle' : name) !== null),
    get host() {
      return installHostOf(platform, find, process.env);
    },
    sshReaches: (host) => reached.has(host),
    // A clone's origin, read from its own git config: no program is run and nothing secret is opened.
    originAt: (path) => {
      const full = path.startsWith('~') ? homePathHere(path, home) : null;
      const config = full ? nodeFs.text(join(full, '.git', 'config')) : null;
      return config ? (/\[remote "origin"\][^\[]*?^\s*url\s*=\s*(\S+)\s*$/m.exec(config)?.[1] ?? null) : null;
    },
    sshHosts: () => {
      const config = nodeFs.text(join(home, '.ssh', 'config'));
      return config ? sshHostsOf(config).map((h) => h.host) : [];
    },
    exists: (path) => {
      const full = path.startsWith('~') ? homePathHere(path, home) : isAbsolute(path) ? path : null;
      return full !== null && nodeFs.exists(full);
    },
    ...(mcpServers ? { mcp: (name: string) => mcpStateOf(mcpViews.get(listNameOf(name))), mcpMissing: (name: string) => mcpMissingOf(mcpViews.get(listNameOf(name))) } : {}),
    get knowledge() {
      return knowledgeHere;
    },
  };
  const execute = executor({ home, platform, run: nodeRunner(platform), fs: nodeSetupFs, host: () => installHostOf(platform, find, process.env), dataDir, addProject: projectAdder(workspace), knowledge: knowledgeTarget, ...(mcpServers ? { mcp: mcpTarget(mcpServers) } : {}) });
  return {
    checks,
    refresh: async () => {
      if (mcpServers) mcpViews = new Map((await mcpServers.list()).servers.map((v) => [v.name, v]));
      const found = await inUse().catch(() => null);
      knowledgeHere = found?.repo ? { repo: found.repo, name: found.name } : null;
    },
    execute: async (action, ctx) => {
      const result = await execute(action, ctx);
      if (action.kind === 'ssh-key' && result.state === 'done') reached.add(action.host);
      return result;
    },
    ...(fake ? { sample: () => sampleSetupList(Date.now()) } : {}),
    fileRecords: () => fileRecords,
    // Read only on the person's Allow for another computer (setup-values/read.ts): the same discovery the record is built from.
    values: {
      home,
      mcpServers: async (keptOff) => {
        const paths = (await workspace.state()).projects.filter((p) => !keptOff.includes(p.id)).flatMap((p) => p.folders.map((f) => f.path));
        return knownMcpServers(paths, home);
      },
      ...(mcpServers ? { kestrelServer: (name: string) => mcpServers.configOf(listNameOf(name)).catch(() => null) } : {}),
    },
    ...(mcpServers ? { mcp: { has: async (name: string) => (await mcpServers.list()).servers.some((v) => v.name === name), fill: (name: string, values: Readonly<Record<string, string>>) => mcpServers.fillValues(name, values) } } : {}),
    inventory: async (desk, keptOff) => {
      const read = await readSetupRecordAndFiles({
        machine: desk,
        platform,
        home,
        now: Date.now(),
        path: process.env.PATH ?? '',
        env: process.env,
        agents: () => runtime.agentAvailability(),
        projects: async () => (await workspace.state()).projects.filter((p) => !keptOff.includes(p.id)).map((p) => ({ name: p.name, folders: p.folders.map((f) => ({ name: basename(f.path), path: f.path })) })),
        mcpServers: (paths) => knownMcpServers(paths, home),
        knowledge: async () => {
          const found = await inUse();
          return found && !keptOff.includes(found.projectId) ? { repo: found.repo, name: found.name } : null;
        },
      });
      fileRecords = read.files;
      return read.record;
    },
  };
}

/** `vaultKey`: the key the app handed over, read once by the caller (it is readable only once); absent, it is read here. */
/** `setupDepsBase`, and in a checkout started with `KESTREL_SETUP_PREVIEW=1`, the page's list as a new Mac would be shown this computer's record. */
function setupDeps(...args: Parameters<typeof setupDepsBase>): ReturnType<typeof setupDepsBase> {
  const deps = setupDepsBase(...args);
  if (process.env.KESTREL_SETUP_PREVIEW !== '1' || process.env.KESTREL_PACKAGED === '1') return deps;
  return { ...deps, preview: async (name) => previewSetupList(await deps.inventory({ id: 'preview-source', name }, []), Date.now()) };
}

/** `clones`: the server's one cloner (`nodeClones`), shared with the mirror (project-clone/mirror.ts); absent, it is made here. */
export async function startConnect(opts: { kind: KestrelKind; dataDir: string; settings: SettingStore; fake: boolean; workspace: Workspace; runtime: SessionRuntime; reviewRequests?: ReviewRequestStore; tickets?: TicketStore; ticketsApi?: TicketsApi; pullRequests?: PullRequestStore; mcpServers?: McpServerStore; vaultKey?: Buffer | null; sessionRoute?: SessionRoute | null; clones?: NodeClones | null; version?: string; desktopRoot?: string; setupRequired?: boolean }): Promise<KestrelConnect> {
  const service = new HttpConnectService(serviceUrl());
  // The client follows the kind: the app's `kestrel-desktop`, a worker node's `kestrel-node` (CONNECT_SIGN_IN).
  const identity = new OidcProvider(async () => (await service.config()).issuer, CONNECT_SIGN_IN[opts.kind].client);
  const key = opts.vaultKey !== undefined ? opts.vaultKey : readVaultKey();
  const vault = connectVault(opts.dataDir, key);
  const secretSync = !opts.fake
    ? { store: fileShareStore(join(opts.dataDir, key ? PROTECTED_FILES.vaultSealed : PROTECTED_FILES.vaultPlain), key),
        projects: (local: string) => vaultProjects(opts.workspace, local) }
    : undefined;
  const claimAccount = opts.kind === 'app' ? await desktopAccountStore(opts.desktopRoot ?? opts.dataDir, opts.dataDir, key) : undefined;
  // How a refusal names this computer to the phone.
  const here = hereOf(opts.kind, hostPlatform(), computerName());
  // A paired phone's decrypted requests are carried out in process (connect/dispatcher.ts).
  const pulls = opts.pullRequests ? { store: opts.pullRequests, prefs: opts.runtime.gitPrefs, workspace: opts.workspace } : null;
  const lists = connectLists(opts.runtime.reviewPrefs, opts.reviewRequests ?? null, opts.tickets ?? null, pulls);
  const clones = opts.clones !== undefined ? opts.clones : nodeClones(opts.kind, opts.dataDir, opts.workspace);
  const dispatch = (deviceId: string, send: (frame: Envelope) => void, desk: DeskOps): ConnectDispatcher => new ConnectDispatcher({ workspace: opts.workspace, runtime: opts.runtime, deviceId, here, send, lists, reviewRequests: opts.reviewRequests ?? null, tickets: opts.ticketsApi ?? null, desk, keptOff: () => connect.keptOff(), projectKeptOff: (id) => connect.projectKeptOff(id), kind: opts.kind, clones, sessionRoute: opts.sessionRoute ?? null, ...(opts.version ? { version: opts.version } : {}) });
  const connect: KestrelConnect = new KestrelConnect({ background: opts.workspace.background, recordReadWindowMs: RECORD_READS_WINDOW_MS, seenSettleMs: SEEN_SETTLE_MS, replicaSettledMs: SETTLED_MS, phoneRecordsMs: PHONE_RECORDS_MS, secretSync, projectIds: async () => {
    const state = await opts.workspace.state();
    return [...state.projects, ...state.archived.projects].map(({ id }) => id);
  }, onProjectsChange: (listener) => opts.workspace.onChange(listener), kind: opts.kind, vault, claimAccount, setupRequired: opts.setupRequired, identity, service, settings: opts.settings, remoteStarts: opts.runtime.remoteStarts, computerName: computerName(), unavailable: opts.fake ? SAMPLE_DATA_REASON : connectCryptoProblem(), dispatch, here, held: { source: heldSource(opts.workspace, opts.runtime, lists), queue: fileQueueStore(join(opts.dataDir, HELD_QUEUE_FILE)) }, push: { source: pushSource(opts.workspace, opts.runtime, opts.reviewRequests ?? null, opts.tickets ?? null, opts.pullRequests ?? null) }, setup: setupDeps(opts.workspace, opts.runtime, opts.fake, opts.dataDir, opts.mcpServers ?? null), replica: opts.workspace.account, projects: opts.workspace.accountProjects, dataDir: opts.dataDir, seen: seenSource(opts.workspace), arrangement: arrangementSource(opts.workspace), followups: followupsSource(opts.workspace), scopes: scopesSource(opts.workspace), jobs: opts.workspace, cleanup: cleanupSource(opts.workspace, opts.runtime.cleanupPrefs), accountSettings: settingsSource(opts.workspace), ...(opts.mcpServers ? { mcpServers: mcpSource(opts.mcpServers, () => opts.workspace.projectNames()) } : {}), agents: opts.workspace, factoryStores: {
    workspace: opts.workspace,
    on: () => opts.runtime.agentBook.switch.on,
    factories: () => opts.runtime.factories.own(),
    watch: (listen) => {
      const stopBook = opts.workspace.factories.onChange(listen);
      const stopSwitch = opts.runtime.agentBook.switch.onChange(listen);
      return () => { stopBook(); stopSwitch(); };
    },
  }, artifacts: {
    store: opts.runtime.artifacts,
    settings: opts.settings,
    workspace: opts.workspace,
    projects: () => vaultProjects(opts.workspace, opts.runtime.workflows.machine()),
    factories: () => opts.runtime.factories.own(),
    // A computer that takes factory work fetches the scripts its workflows run ahead (kestrel-artifacts.md, section 6).
    wanted: async () => (await opts.runtime.takesFactoryWork()) ? opts.runtime.workflowArtifacts.wanted() : [],
  }, bearings: bearingsAcrossSource(opts.workspace), offers: { source: offersSource(opts.runtime, opts.workspace, here, undefined, undefined, opts.kind, opts.version), store: opts.workspace.accountOffers, watch: offersWatch(opts.runtime, opts.workspace, opts.kind) } });
  // A workflow a device started completes only what that device may change (runtime.ts, `connectKeptOff`).
  opts.runtime.connectKeptOff = (id) => connect.projectKeptOff(id);
  opts.runtime.connectOpenPage = () => connect.openPage();
  await connect.start();
  opts.runtime.factoryStoreLocation = (factory) => connect.factoryStoreLocation(factory);
  return connect;
}
