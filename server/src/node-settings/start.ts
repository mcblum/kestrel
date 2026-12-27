// A worker node's settings service as the server makes it (start-server.ts), with what it reads from the rest: each
// setting's own store, the status facts from what `kestrel node status` prints, the running turns from the quit check,
// and whether systemd runs the node. Desktops use the same service for the update switch.
import { accessSync, constants, statSync } from 'node:fs';
import { homedir } from 'node:os';
import type { KestrelConnect } from '../connect/link/connect.ts';
import { hostPlatform } from '@kestrel/agent-host/host';
import { hostFacts, hostProbe, type RunForOutput } from '../node-control/host-facts.ts';
import { systemctl } from '../node-control/service.ts';
import { nodeStatusInputs } from '../node-control/status-inputs.ts';
import { NodeUpdateStore } from '../node-update/store.ts';
import type { NodeUpdater } from '../node-update/updater.ts';
import type { ProjectMirror } from '../project-clone/mirror.ts';
import type { NodeProjectPrefsStore } from '../project-clone/prefs.ts';
import { quitCheckNow } from '../quit-check-now.ts';
import type { SessionRuntime } from '../runtime.ts';
import type { KestrelKind } from '@kestrel/agent-contract/core';
import { nodeFactsOf } from '@kestrel/agent-contract/computers';
import { NODE_UNIT_NAME } from '@kestrel/agent-contract/computers';
import type { SettingStore } from '../suggestions/prefs.ts';
import { nodeStatusOf } from '@kestrel/agent-contract/computers';
import type { Workspace } from '../workspace.ts';
import { GLOBAL_ENV, NO_ENV } from '@kestrel/setup';
import type { McpSwitch } from '@kestrel/agent-contract/computers';
import { NodeSettings, type ComputerExtras } from './service.ts';
import type { FactoryWorkStore } from '../workflows/inputs/factory-work.ts';

export interface NodeSettingsWiring {
  kind: KestrelKind;
  settings: SettingStore;
  version: string;
  dataDir: string;
  workspace: Workspace;
  runtime: SessionRuntime;
  /** This node's name as other devices see it. */
  name(): string;
  /** Kestrel Connect, once it is made. */
  connect(): KestrelConnect | null;
  projects: NodeProjectPrefsStore;
  update: { store: NodeUpdateStore; updater: Pick<NodeUpdater, 'check'> } | null;
  mirror: Pick<ProjectMirror, 'onIdle'> | null;
  /** "Takes factory work". */
  factoryWork: FactoryWorkStore;
}

const STARTING = 'Kestrel Connect is still starting on this node. Try again in a moment.';

const UNIT_REMEMBERED_MS = 5 * 60_000;

/** `run`, its answers reused for `ms`; one that failed is asked again. */
export function rememberedRun(run: RunForOutput, ms: number, now: () => number = Date.now): RunForOutput {
  const answers = new Map<string, { at: number; answer: Promise<string | null> }>();
  return (file, args) => {
    const key = JSON.stringify([file, ...args]);
    const known = answers.get(key);
    if (known && now() - known.at < ms) return known.answer;
    const entry = { at: now(), answer: run(file, args) };
    answers.set(key, entry);
    void entry.answer.then((said) => said === null && answers.get(key) === entry && answers.delete(key), () => answers.delete(key));
    return entry.answer;
  };
}

/** Whether a path is a file this user may run: what the Browser setting may name. */
function isProgram(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The computer’s settings service. */
export function nodeSettings(w: NodeSettingsWiring): NodeSettings {
  const updateStore = w.update?.store ?? new NodeUpdateStore(w.settings);
  const probe = hostProbe(hostPlatform(), homedir(), w.dataDir);
  // What is published is worked out at every change of a setting, a project or a session: the agents are not asked again
  // for it within a minute, nor systemd about the unit this process runs in within five.
  const publishing = { ...probe, run: rememberedRun(probe.run, UNIT_REMEMBERED_MS) };
  const published = { availableAgents: () => w.runtime.availableAgents(), agentAvailability: () => w.runtime.recentAgentAvailability(), nodeBrowser: () => w.runtime.nodeBrowser(), get nodeProjects() { return w.runtime.nodeProjects; }, get nodeUpdate() { return w.runtime.nodeUpdate; } };
  const connectNow = (): KestrelConnect => {
    const connect = w.connect();
    if (!connect) throw new Error(STARTING);
    return connect;
  };
  return new NodeSettings({
    kind: w.kind,
    name: w.name,
    rename: (name) => connectNow().setComputerName(name),
    remoteStarts: w.runtime.remoteStarts,
    uiState: { get: () => w.workspace.getUiState(), set: (raw) => w.workspace.setUiState(raw) },
    reviews: w.runtime.reviewPrefs,
    projects: w.projects,
    follow: {
      current: async () => (await updateStore.current()).follow,
      set: async (on) => {
        await updateStore.set({ follow: on });
        void w.update?.updater.check();
      },
    },
    factoryWork: w.factoryWork,
    ...((setting) => (setting ? { browser: { current: () => setting.current(), set: (path: string) => setting.set(path), isProgram } } : {}))(w.runtime.nodeBrowserSetting),
    agents: () => w.runtime.availableAgents(),
    models: async (agent) => (await w.runtime.knownModels(agent).catch(() => ({ models: [] }))).models,
    facts: async () => nodeFactsOf(nodeStatusOf(await nodeStatusInputs({ version: w.version, kind: w.kind, dataDir: w.dataDir, runtime: published, connect: connectNow() }, publishing))),
    running: async () => (await quitCheckNow(w.workspace, w.runtime)).working.map((s) => s.title),
    // As the updater asks it: the unit is there and this process is its main one.
    service: async () => {
      const { service } = await hostFacts(probe);
      return service.manager === 'systemd' && service.installed && service.mainPid === process.pid;
    },
    // `--no-block`: systemd takes the restart and this process is stopped by it, as `kestrel node stop` would.
    restartUnit: () => void systemctl(['restart', '--no-block', NODE_UNIT_NAME]),
    // A clone ending changes the projects line.
    watch: [(listener) => w.mirror?.onIdle(listener) ?? (() => undefined)],
    extras: computerExtras(w),
  });
}

/** Section 18's rows and Settings → Storage, each read from and written to the setting's own store. */
function computerExtras(w: NodeSettingsWiring): ComputerExtras {
  const { runtime, workspace } = w;
  const env = async () => (await runtime.projectEnv.of(GLOBAL_ENV)) ?? NO_ENV;
  return {
    keepAwake: runtime.keepAwake,
    crashReports: runtime.crashReports,
    env: {
      text: async () => (await env()).vars,
      setText: async (vars) => runtime.projectEnv.set(GLOBAL_ENV, { ...(await env()), vars }),
    },
    mcp: {
      switches: async (): Promise<McpSwitch[]> => (await runtime.mcpServers?.switches()) ?? [],
      set: async (name, on) => runtime.mcpServers?.switchHere(name, on),
    },
    agentSettings: {
      loaded: async () => (await workspace.defaultSetup()).loadSettings,
      setLoaded: (on) => workspace.patchDefaultSetup({ loadSettings: on }),
    },
    sandbox: runtime.sandboxAllow,
    commitSigning: runtime.commitSigning,
    storageReminder: runtime.notifications,
    artifacts: () => runtime.artifacts.storage(),
    fixed: async () => {
      const [allow, signing] = await Promise.all([runtime.sandboxAllow.view(), runtime.commitSigning.prefs()]);
      return { sandboxAllowed: allow.entries.length, sandboxInherit: allow.inherit === true, ...(allow.sandboxOff ? { sandboxOff: true } : {}), commitSigning: signing.allowed };
    },
    worktrees: async () => (await runtime.worktrees()).rows,
    removeWorktrees: (ids) => runtime.removeWorktrees(ids),
    disk: () => {
      const { level } = runtime.diskWatch.current();
      const space = runtime.diskSpace();
      return space ? { level, free: space.free, total: space.total } : null;
    },
    watch: [(listener) => runtime.diskWatch.onLevelChange(listener), (listener) => runtime.onWorktreesChange(listener)],
  };
}
