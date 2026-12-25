// What this computer offers for a new session started from another device: one function builds it, for the
// live answer (`session.startChoices`, connect/dispatcher.ts) and for the computer's `offers` record on Kestrel
// Connect (connect/link/offers-sync.ts), so the two never disagree (kestrel-connect.md, "What a computer
// offers, as built"). Every string is cleaned (shared/machine-offers.ts) before either leaves the computer.
import { homedir, userInfo } from 'node:os';
import type { Agent, Project } from '@kestrel/agent-contract/core';
import type { SessionRuntime } from '../runtime.ts';
import { cleanOffers } from '@kestrel/agent-contract/computers';
import type { NodeUpdateNote } from '@kestrel/agent-contract/computers';
import type { Ability } from '@kestrel/agent-contract/computers';
import type { NodePublished } from '@kestrel/agent-contract/computers';
import type { ComputerPublished } from '@kestrel/agent-contract/computers';
import type { KestrelKind } from '@kestrel/agent-contract/core';
import { offeredClones } from '@kestrel/agent-contract/projects';
import { defaultFolder, folderName } from '@kestrel/agent-contract/projects';
import type { ModelPreset } from '@kestrel/agent-contract';
import type { Workspace } from '../workspace.ts';
import { remoteStartsOff } from './prefs.ts';
import { rememberedSignature, remoteStartChoices, type AgentModels, type RemoteStartChoices, type RemoteStartProject } from '@kestrel/agent-contract/delegation';
import type { Background } from '../background/registry.ts';
import { Runner } from '../background/runner.ts';

/** Everything but the agents: cheap to read, read on every pass. */
export interface OffersSettings {
  allowed: boolean;
  presets: ModelPreset[];
  uiState: string | null;
  /** The projects as the window lists them: this computer's, and on a worker node also the account's it does not have. */
  projects: readonly Project[];
  /** A worker node's settings and status facts for its page on other screens (node-settings/service.ts); absent elsewhere. */
  node?: NodePublished | null;
  desktopUpdate?: RemoteStartChoices['desktopUpdate'];
  /** What this computer can do that not every one can (load-routing/abilities.ts). */
  can?: Ability[];
  /** What Settings on another computer shows of this one (worker-nodes.md section 18); absent when it cannot be read now. */
  computer?: ComputerPublished | null;
}

/** Where the offers are read from, so a test can stand in for the runtime. */
export interface OffersSource {
  /** How refusals name this computer ("your Mac"). */
  here: string;
  /** The home folder, written as `~` in anything sent. */
  home: string;
  /** This computer's user name, never in anything sent. */
  user: string;
  /** A worker node also offers the account's projects it does not have, cloned when a session starts in one (item 64). */
  kind?: KestrelKind;
  /** This copy's Kestrel version: a worker node follows the newest a desktop runs (worker-nodes.md 4.2). */
  version?: string;
  /** A worker node's update, when it is behind its desktops (node-update/updater.ts); null or absent: nothing to say. */
  update?(): NodeUpdateNote | null;
  settings(): Promise<OffersSettings>;
  /** Each agent: whether it can start now, and its model list. Asks the agents (their answers are cached a minute). */
  agents(): Promise<AgentModels[]>;
}

/**
 * Each agent here: whether it can start now, as the New session box judges it, and the one model list kept for it.
 * `only`: that agent alone (a start checks the agent it names and wakes no other). `withModels` false: whether it can
 * start, without asking its models.
 */
export async function agentModels(runtime: Pick<SessionRuntime, 'agentAvailability' | 'availableAgents' | 'knownModels'>, only?: Agent, withModels = true): Promise<AgentModels[]> {
  const { available, notes } = await runtime.agentAvailability();
  return Promise.all(
    runtime.availableAgents().filter((agent) => only === undefined || agent === only).map(async (agent: Agent): Promise<AgentModels> => {
      if (!available.includes(agent)) return { agent, available: false, models: [], ...(notes[agent] ? { reason: notes[agent] } : {}) };
      const { models, fromSdk } = withModels ? await runtime.knownModels(agent).catch(() => ({ models: [], fromSdk: false })) : { models: [], fromSdk: false };
      return { agent, available: true, models, fromSdk };
    }),
  );
}

/** The signed-in user's name on this computer, or '' where the system will not say. */
function userName(): string {
  try {
    return userInfo().username;
  } catch {
    return '';
  }
}

export function offersSource(runtime: SessionRuntime, workspace: Workspace, here: string, home: string = homedir(), user: string = userName(), kind: KestrelKind = 'app', version?: string): OffersSource {
  return {
    here,
    home,
    user,
    kind,
    ...(version ? { version } : {}),
    update: () => runtime.nodeUpdate?.note() ?? null,
    async settings() {
      const [{ allowed }, { presets }, uiState, state, node, desktopUpdate, computer, can] = await Promise.all([runtime.remoteStarts.prefs(), runtime.whoDoesWhat.current(), workspace.getUiState(), kind === 'node' ? workspace.view() : workspace.state(), kind === 'node' ? nodePublished(runtime) : null, runtime.nodeSettings?.desktopUpdate(), computerPublished(runtime), runtime.loadRouting.can()]);
      return { allowed, presets, uiState, projects: state.projects, can, ...(desktopUpdate ? { desktopUpdate } : {}), ...(node ? { node } : {}), ...(computer ? { computer } : {}) };
    },
    agents: () => agentModels(runtime),
  };
}

/** What Settings on another computer shows of this one; null when it cannot be read now (the record goes without it). */
async function computerPublished(runtime: SessionRuntime): Promise<ComputerPublished | null> {
  if (!runtime.nodeSettings) return null;
  try {
    return await runtime.nodeSettings.computer();
  } catch (error) {
    console.error(`[kestrel] could not read this computer's settings for Settings elsewhere: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

/** A worker node's settings and facts; null on a desktop, and when they cannot be read now (the record goes without them). */
async function nodePublished(runtime: SessionRuntime): Promise<NodePublished | null> {
  if (!runtime.nodeSettings) return null;
  try {
    return await runtime.nodeSettings.published();
  } catch (error) {
    console.error(`[kestrel] could not read this node's settings for its page: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

/**
 * Watches a value read on each event, and calls `changed` only when it reads differently from last time. One read
 * at a time: events during a read are one more read after it. The first read only sets what "before" is. A read that
 * fails is logged and changes nothing.
 */
function onDifference(name: string, read: () => Promise<string>, changed: () => void, registry: Background): { check: () => void; close: () => void } {
  let last: string | null = null;
  const runner: Runner = new Runner({
    name,
    failure: 'could not read what this computer offers',
    pass: async () => {
      const now = await read();
      if (last !== null && now !== last && !runner.closed) changed();
      last = now;
    },
    registry,
  });
  void runner.run();
  return { check: () => void runner.run(), close: () => void runner.close() };
}

/** What of the projects the offers list, as text: the same for a write that changed only a session. */
export const projectsSignature = (projects: readonly Project[], kind: KestrelKind = 'app'): string => JSON.stringify([projects.filter((p) => !p.away).map(offeredProject), kind === 'node' ? offeredClones(projects, []) : []]);

/**
 * What tells that the offers may have changed: an agent's answer (`agents`), the presets, the switch, the New
 * session box's remembered choices, and the projects. A write of the UI state or of the workspace calls back only
 * when the part the offers are made from reads differently (`rememberedSignature`, `projectsSignature`), so a
 * streaming session or a moved tab schedules nothing. Returns the undo.
 */
export function offersWatch(runtime: SessionRuntime, workspace: Workspace, kind: KestrelKind = 'app'): (changed: (agents: boolean) => void) => () => void {
  return (changed) => {
    let closed = false;
    const other = () => !closed && changed(false);
    // A worker node's offers name the account's projects it could clone too: read from the view, which has them.
    const projects = onDifference('offers-projects', async () => projectsSignature((kind === 'node' ? await workspace.view() : await workspace.state()).projects, kind), other, workspace.background);
    const box = onDifference('offers-remembered', async () => rememberedSignature(await workspace.getUiState()), other, workspace.background);
    // What Settings elsewhere shows of this computer (section 18): its worktrees' reasons follow the sessions.
    const computer = onDifference('offers-computer', async () => JSON.stringify((await runtime.nodeSettings?.computer().catch(() => null)) ?? null), other, workspace.background);
    // A worker node's update note is part of the record (worker-nodes.md 4.2), and its settings and facts (section 10).
    const offs = [runtime.onAgentsChange(() => !closed && changed(true)), runtime.whoDoesWhat.onChange(other), runtime.remoteStarts.onChange(other), workspace.onUiState(box.check), workspace.onChange(projects.check), workspace.onChange(computer.check), runtime.onWorktreesChange(computer.check), projects.close, box.close, computer.close, runtime.nodeUpdate?.onChange(other) ?? (() => undefined), runtime.nodeSettings?.onChange(other) ?? (() => undefined), runtime.diskWatch.onLevelChange(other)];
    return () => {
      closed = true;
      offs.forEach((off) => off());
    };
  };
}

/** A project as a device picks it: names only, never a path. */
export function offeredProject(project: Project): RemoteStartProject {
  return { id: project.id, name: project.name, folders: project.folders.map((f) => ({ id: f.id, name: folderName(f) })), defaultFolderId: defaultFolder(project)?.id ?? null };
}

/**
 * What this computer offers: the live answer and the record alike. Projects kept off Kestrel Connect are left out. On
 * a worker node, the account's projects it does not have and could clone follow its own, marked `clone`. Pure.
 */
export function offersOf(source: Pick<OffersSource, 'here' | 'home' | 'user' | 'kind' | 'version' | 'update'>, settings: OffersSettings, agents: readonly AgentModels[], keptOff: readonly string[]): RemoteStartChoices {
  const off = new Set(keptOff);
  const own = settings.projects.filter((p) => !p.away && !off.has(p.id)).map(offeredProject);
  const projects = source.kind === 'node' ? [...own, ...offeredClones(settings.projects, keptOff)] : own;
  const offers = remoteStartChoices(source.here, settings.allowed, remoteStartsOff(source.here), settings.presets, settings.uiState, agents, projects);
  // Its version, and a worker node's update (worker-nodes.md 4.2): what another computer's screens say of it.
  const update = source.update?.() ?? null;
  // A worker node's settings and status facts, for its page on other screens (worker-nodes.md section 10).
  const node = source.kind === 'node' && settings.node ? { node: settings.node } : {};
  // Every computer's settings, worktrees and disk, for Settings with it picked elsewhere (worker-nodes.md section 18).
  const computer = settings.computer ? { computer: settings.computer } : {};
  return cleanOffers({ ...offers, ...(source.version ? { version: source.version } : {}), ...(update ? { update } : {}), ...node, ...(settings.can ? { can: settings.can } : {}), ...(settings.desktopUpdate ? { desktopUpdate: settings.desktopUpdate } : {}), ...computer }, { home: source.home, user: source.user });
}

/** Read now, agents and all. */
export async function offersNow(source: OffersSource, keptOff: readonly string[]): Promise<RemoteStartChoices> {
  const [settings, agents] = await Promise.all([source.settings(), source.agents()]);
  return offersOf(source, settings, agents, keptOff);
}
