// A worker node's settings service as the server makes it (start-server.ts), with what it reads from the rest: each
// setting's own store, the status facts from what `kestrel node status` prints, the running turns from the quit check,
// and whether systemd runs the node. Desktops use the same service for the update switch.
import { accessSync, constants, statSync } from 'node:fs';
import { homedir } from 'node:os';
import type { KestrelConnect } from '../connect/link/connect.ts';
import { hostPlatform } from '@kestrel/agent-host/host';
import { hostFacts, hostProbe } from '../node-control/host-facts.ts';
import { systemctl } from '../node-control/service.ts';
import { nodeStatusInputs } from '../node-control/status-inputs.ts';
import { NodeUpdateStore } from '../node-update/store.ts';
import type { NodeUpdater } from '../node-update/updater.ts';
import type { ProjectMirror } from '../project-clone/mirror.ts';
import type { NodeProjectPrefsStore } from '../project-clone/prefs.ts';
import { quitCheckNow } from '../quit-check-now.ts';
import type { SessionRuntime } from '../runtime.ts';
import type { KestrelKind } from '@kestrel/agent-contract/shared/host-kind';
import { nodeFactsOf } from '@kestrel/agent-contract/shared/node-facts';
import { NODE_UNIT_NAME } from '@kestrel/agent-contract/shared/node-service';
import type { SettingStore } from '../suggestions/prefs.ts';
import { nodeStatusOf } from '@kestrel/agent-contract/shared/node-status';
import type { Workspace } from '../workspace.ts';
import { GLOBAL_ENV, NO_ENV } from '../shared/project-env.ts';
import type { McpSwitch } from '@kestrel/agent-contract/shared/computer-settings';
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
    models: async (agent) => (await w.runtime.models(agent).catch(() => ({ models: [] }))).models,
    facts: async () => nodeFactsOf(nodeStatusOf(await nodeStatusInputs({ version: w.version, kind: w.kind, dataDir: w.dataDir, runtime: w.runtime, connect: connectNow() }, probe))),
    running: async () => (await quitCheckNow(w.workspace, (id) => w.runtime.overlay(id))).working.map((s) => s.title),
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
  const switches = async (): Promise<McpSwitch[]> => {
    const [defs, setup] = await Promise.all([runtime.mcpServers?.defs() ?? [], workspace.defaultSetup()]);
    return defs.filter((d) => d.projectId === null).map((d) => ({ name: d.name, on: setup.mcpServers.includes(d.name) }));
  };
  return {
    keepAwake: runtime.keepAwake,
    crashReports: runtime.crashReports,
    env: {
      text: async () => (await env()).vars,
      setText: async (vars) => runtime.projectEnv.set(GLOBAL_ENV, { ...(await env()), vars }),
    },
    mcp: {
      switches,
      set: async (name, on) => {
        const { mcpServers } = await workspace.defaultSetup();
        return workspace.patchDefaultSetup({ mcpServers: on ? [...new Set([...mcpServers, name])] : mcpServers.filter((n) => n !== name) });
      },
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
