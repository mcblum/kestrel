// A worker node's settings as another computer changes them, and its Restart (docs/designs/worker-nodes.md, section
// 10, "The closed list"). A desktop uses this service for its update switch. Each key of `NODE_SETTINGS` (shared/node-settings.ts)
// is carried out by the setting's own function, the same one the setting's own screen or the node's terminal uses:
// nothing here keeps a value of its own.
//
// - name: Kestrel Connect's name for this computer (`setComputerName`).
// - remoteStarts: "Other devices may start sessions on this computer" (remote-starts/prefs.ts).
// - agent, model, mode: what the New session box starts with, the remembered choices in the UI state
//   (shared/sticky-controls.ts, through `withNodeStart`).
// - autoReviews: Settings → Code reviews' mode (review-settings/prefs.ts, through `reviewModeFor`).
// - projects, push: the node's Projects settings (project-clone/prefs.ts).
// - followDesktopVersion: "Keep this node on my desktops' version" (node-update/store.ts), then the updater looks again.
// - browserPath: the Chromium the browser tools drive instead of the pinned one (headless-browser/locate.ts).
// - factoryWork: "Takes factory work" (workflows/inputs/factory-work.ts), which a desktop takes from another computer too.
//
// What it publishes (`published`) is what the node's offers record carries for its page: the settings, read back from
// those stores, and the status facts (shared/node-facts.ts). `onChange` tells the offers sync when either may differ.
import type { ModelOption } from '@kestrel/agent-contract';
import type { Agent } from '@kestrel/agent-contract/core';
import { Refused } from '@kestrel/agent-contract/core';
import type { KestrelKind } from '@kestrel/agent-contract/core';
import type { NodeFacts, NodePublished } from '@kestrel/agent-contract/computers';
import { autoReviewsOf, computerSettingRefusal, FACTORY_WORK_SETTING, publishedWorktreesOf, settingKeysOf, withEnvVar, envRowsOf, type ComputerFixedRows, type ComputerKind, type ComputerPublished, type ComputerSettingKey, type ComputerSettingsValues, type EnvChange, type McpSwitch, type PublishedDisk, type DesktopUpdateSettings, UPDATE_SETTING, nodeSettingRefusal, nodeStartModeOf, notANode, restartBusy, restartingText, restartNoService, reviewModeFor, withNodeStart, type NodeHas, type NodeRestartAnswer, type NodeSettingKey, type NodeSettingsValues, type NodeStartChange, type SandboxAllowChange } from '@kestrel/agent-contract/computers';
import { describeEntry, entryId, type FolderAccess, type SandboxAllowView } from '@kestrel/agent-contract';
import type { NodeProjectPrefs } from '../shared/node-push.ts';
import type { ReviewSettings } from '@kestrel/agent-contract/reviews';
import { offeredModels, startFromOf, storedRemembered, withStartFrom, type StartFrom } from '@kestrel/agent-contract';
import type { StorageReminderPrefs, WorktreeRow } from '@kestrel/agent-contract/delegation';
import { deskStart } from '@kestrel/agent-contract/delegation';

/** How long a restart waits after it was asked, so its answer reaches the computer that asked first. */
export const RESTART_AFTER_MS = 500;

type Listen = (listener: () => void) => () => void;

export interface NodeSettingsDeps {
  kind: KestrelKind;
  /** This node, as other devices call it. */
  name(): string;
  /** Kestrel Connect's name for this computer (`KestrelConnect.setComputerName`). */
  rename(name: string): Promise<unknown>;
  remoteStarts: { prefs(): Promise<{ allowed: boolean }>; setAllowed(allowed: boolean): Promise<unknown>; onChange: Listen };
  /** The stored UI state, where the New session box's choices are remembered. */
  uiState: { get(): Promise<string | null>; set(raw: string): Promise<void> };
  reviews: { current(): Promise<ReviewSettings>; set(change: Partial<ReviewSettings>): Promise<unknown>; onChange(listener: (s: ReviewSettings) => void): () => void };
  projects: { current(): Promise<NodeProjectPrefs>; set(change: Partial<NodeProjectPrefs>): Promise<unknown>; onChange: Listen };
  /** "Keep this node on my desktops' version"; `set` also has the updater look again. */
  follow: { current(): Promise<boolean>; set(on: boolean): Promise<unknown> };
  /** "Takes factory work" (workflows/inputs/factory-work.ts). */
  factoryWork: { current(): Promise<boolean>; set(on: boolean): Promise<unknown>; onChange: Listen };
  /** The Browser setting, on a node (`NodeBrowserSetting`), and whether a path is a program here. Absent on a desktop. */
  browser?: { current(): Promise<string>; set(path: string): Promise<unknown>; isProgram(path: string): boolean };
  /** The agents Kestrel runs here, and each one's models (an agent that cannot list them answers none). */
  agents(): readonly Agent[];
  models(agent: Agent): Promise<readonly ModelOption[]>;
  /** The status facts, from what `kestrel node status` prints. */
  facts(): Promise<NodeFacts>;
  /** The titles of the sessions with a turn running now. */
  running(): Promise<readonly string[]>;
  /** Whether systemd runs this node (its unit is there and this process is its main one), the only way it starts again. */
  service(): Promise<boolean>;
  /** Restarts the node's unit; this process ends with it. */
  restartUnit(): void;
  /** Other things that change what is published (an agent's answer, a clone ending). Each returns its undo. */
  watch?: readonly Listen[];
  /** For tests: the restart's wait. */
  later?(work: () => void, ms: number): void;
  /** Section 18.6's rows and Storage; absent, those are refused. */
  extras?: ComputerExtras;
}

/** What one removal of chosen worktrees answers: how many went, and why each other did not. */
export interface WorktreesRemoved {
  removed: number;
  failed: { title: string; reason: string }[];
}

/**
 * The per-computer rows section 18.6 added, and what Settings → Storage shows of this computer (worker-nodes.md 18):
 * each the setting's own store. Absent in a test of the node's nine keys alone: those keys are then refused.
 */
export interface ComputerExtras {
  keepAwake: { prefs(): Promise<{ enabled: boolean }>; set(enabled: boolean): Promise<unknown> };
  crashReports: { prefs(): Promise<{ enabled: boolean }>; setEnabled(enabled: boolean): Promise<unknown> };
  /** The variables text every session gets (Settings → Environment's `KEY=value` lines). */
  env: { text(): Promise<string>; setText(text: string): Promise<unknown> };
  /** The MCP servers the setup every project follows may switch on, and switching one. */
  mcp: { switches(): Promise<McpSwitch[]>; set(name: string, on: boolean): Promise<unknown> };
  /** Whether sessions here load the agents' own settings and instruction files (Settings → Environment). */
  agentSettings: { loaded(): Promise<boolean>; setLoaded(on: boolean): Promise<unknown> };
  fixed(): Promise<ComputerFixedRows>;
  /** Settings → Permissions: the always-allowed list and its two switches (sandbox-allow/store.ts). */
  sandbox: {
    view(): Promise<SandboxAllowView>;
    setInherit(on: boolean): Promise<unknown>;
    setSandboxOff(off: boolean): Promise<unknown>;
    addCommand(text: string): Promise<unknown>;
    addFolder(path: string, access: FolderAccess): Promise<unknown>;
    remove(id: string): Promise<unknown>;
  };
  /** Commit signing's switch (commit-signing/prefs.ts). */
  commitSigning: { prefs(): Promise<{ allowed: boolean }>; setAllowed(allowed: boolean): Promise<unknown> };
  /** Settings → Storage's clean-up reminder (notifications/prefs.ts). */
  storageReminder: { storageReminder(): Promise<StorageReminderPrefs>; updateStorageReminder(change: Partial<StorageReminderPrefs>): Promise<unknown> };
  /** What artifacts take here and on Kestrel Connect (GET /api/artifacts/storage). */
  artifacts?(): Promise<unknown>;
  worktrees(): Promise<readonly WorktreeRow[]>;
  /** Removes exactly these sessions' worktrees, each only when it loses nothing, saying why for the rest. */
  removeWorktrees(sessionIds: readonly string[]): Promise<WorktreesRemoved>;
  disk(): PublishedDisk | null;
  /** Told when a worktree came or went, or the disk changed. Returns the undo. */
  watch?: readonly Listen[];
}

/** What the dispatcher and the offers record read of a computer's settings. */
export type NodeSettingsOps = Pick<NodeSettings, 'published' | 'desktopUpdate' | 'set' | 'setComputer' | 'computer' | 'removeWorktrees' | 'restart' | 'onChange'>;

/** The extras' keys a computer cannot carry out without them. */
const EXTRA_KEYS: readonly ComputerSettingKey[] = ['keepAwake', 'crashReports', 'startFrom', 'env', 'mcp', 'loadSettings', 'sandboxAllow', 'sandboxInherit', 'sandboxOff', 'commitSigning', 'storageReminder'];

export class NodeSettings {
  private readonly listeners = new Set<() => void>();
  private readonly offs: (() => void)[];
  private restarting = false;

  constructor(private readonly deps: NodeSettingsDeps) {
    const told = () => this.changed();
    this.offs = [deps.remoteStarts.onChange(told), deps.reviews.onChange(told), deps.projects.onChange(told), deps.factoryWork.onChange(told), ...[...(deps.watch ?? []), ...(deps.extras?.watch ?? [])].map((listen) => listen(told))];
  }

  /** Told when a setting or a fact may have changed. Returns the undo. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  /** A setting changed by another way than `set` (its name, renamed from another device's Devices list): publish again. */
  changedElsewhere(): void {
    this.changed();
  }

  close(): void {
    this.offs.forEach((off) => off());
    this.listeners.clear();
  }

  /** The settings as their own stores have them now. */
  async values(): Promise<NodeSettingsValues> {
    const [starts, raw, reviews, projects, follow, factoryWork] = await Promise.all([this.deps.remoteStarts.prefs(), this.deps.uiState.get(), this.deps.reviews.current(), this.deps.projects.current(), this.deps.follow.current(), this.deps.factoryWork.current()]);
    const start = deskStart(raw);
    const browserPath = this.deps.browser ? await this.deps.browser.current() : null;
    return { name: this.deps.name(), remoteStarts: starts.allowed, agent: start.agent, model: start.model, mode: nodeStartModeOf(start.permission), autoReviews: autoReviewsOf(reviews.mode), projects: projects.projects, push: projects.push, followDesktopVersion: follow, factoryWork, ...(browserPath === null ? {} : { browserPath }) };
  }

  async desktopUpdate(): Promise<DesktopUpdateSettings | null> {
    if (this.deps.kind !== 'app') return null;
    const [restartWhenIdle, factoryWork] = await Promise.all([this.deps.follow.current(), this.deps.factoryWork.current()]);
    return { restartWhenIdle, factoryWork };
  }

  /** What the node's offers record carries for its page. */
  async published(): Promise<NodePublished> {
    const [settings, facts] = await Promise.all([this.values(), this.deps.facts()]);
    return { settings, facts };
  }

  /**
   * One setting, from another computer's page: checked against the closed list and against what this node has,
   * then carried out by the setting's own function. Answers what is published now; a refusal throws `Refused`.
   */
  async set(key: NodeSettingKey, value: unknown): Promise<NodePublished | DesktopUpdateSettings> {
    // `node.settings.set`, as before section 18: a desktop answers only its update switch and "Takes factory work".
    if (this.deps.kind !== 'node' && key !== UPDATE_SETTING && key !== FACTORY_WORK_SETTING) throw new Refused(notANode(this.deps.name()));
    const refusal = nodeSettingRefusal(key, value, await this.has(key, value));
    if (refusal) throw new Refused(refusal);
    await this.carryOut(key, value);
    this.changed();
    return (await this.desktopUpdate()) ?? this.published();
  }

  /** This computer's kind, in the closed list's words. */
  private kindOf(): ComputerKind {
    return this.deps.kind === 'node' ? 'node' : 'desktop';
  }

  /** Every key of the closed list this computer's kind has, as their own stores hold them (secrets as set only). */
  async computerValues(): Promise<Partial<ComputerSettingsValues>> {
    const extras = this.deps.extras;
    const [base, keepAwake, crash, env, mcp, raw, sandbox, signing, reminder, loadSettings] = await Promise.all([
      this.values(),
      extras?.keepAwake.prefs(),
      extras?.crashReports.prefs(),
      extras?.env.text(),
      extras?.mcp.switches(),
      this.deps.uiState.get(),
      extras?.sandbox.view(),
      extras?.commitSigning.prefs(),
      extras?.storageReminder.storageReminder(),
      extras?.agentSettings.loaded(),
    ]);
    const all: Partial<ComputerSettingsValues> = {
      ...base,
      ...(keepAwake ? { keepAwake: keepAwake.enabled } : {}),
      ...(crash ? { crashReports: crash.enabled } : {}),
      ...(extras ? { startFrom: startFromOf(storedRemembered(parsed(raw))) } : {}),
      ...(env !== undefined ? { env: envRowsOf(env) } : {}),
      ...(mcp ? { mcp } : {}),
      ...(loadSettings !== undefined ? { loadSettings } : {}),
      ...(sandbox ? { sandboxAllow: sandbox.entries.map((e) => ({ id: entryId(e), label: describeEntry(e) })), sandboxInherit: sandbox.inherit === true, sandboxOff: sandbox.sandboxOff === true } : {}),
      ...(signing ? { commitSigning: signing.allowed } : {}),
      ...(reminder ? { storageReminder: { enabled: reminder.enabled, thresholdGB: reminder.thresholdGB } } : {}),
    };
    const keys = new Set<string>(settingKeysOf(this.kindOf()));
    return Object.fromEntries(Object.entries(all).filter(([key]) => keys.has(key))) as Partial<ComputerSettingsValues>;
  }

  /** What this computer publishes for Settings (`computer` in its offers record; worker-nodes.md 18.3). */
  async computer(): Promise<ComputerPublished> {
    const extras = this.deps.extras;
    const [settings, fixed, rows, artifacts] = await Promise.all([this.computerValues(), extras?.fixed(), extras?.worktrees().catch(() => []), extras?.artifacts?.().catch(() => undefined)]);
    return {
      kind: this.kindOf(),
      settings,
      fixed: fixed ?? { sandboxAllowed: 0, sandboxInherit: false, commitSigning: true },
      ...publishedWorktreesOf(rows ?? []),
      disk: extras?.disk() ?? null,
      ...(artifacts ? { artifacts } : {}),
    };
  }

  /**
   * One setting, from another computer's Settings (`computer.settings.set`): checked against the closed list, the
   * kinds that have it and what this computer has, then carried out by the setting's own function. Answers what is
   * published now; a refusal throws `Refused`.
   */
  async setComputer(key: ComputerSettingKey, value: unknown): Promise<ComputerPublished> {
    const refusal = computerSettingRefusal(key, value, this.kindOf(), await this.has(key, value));
    if (refusal) throw new Refused(refusal);
    if (EXTRA_KEYS.includes(key) && !this.deps.extras) throw new Refused(`${this.deps.name()} cannot change that from another computer yet.`);
    await this.carryOut(key, value);
    this.changed();
    return this.computer();
  }

  /** Settings → Storage's removal, from another computer (`computer.worktrees.remove`): only what loses nothing. */
  async removeWorktrees(sessionIds: readonly string[]): Promise<WorktreesRemoved> {
    if (!this.deps.extras) throw new Refused(`${this.deps.name()} cannot remove worktrees from another computer yet.`);
    const answer = await this.deps.extras.removeWorktrees(sessionIds);
    this.changed();
    return answer;
  }

  /** Restart, from another computer: refused while a turn runs (naming the sessions) or where systemd would not start it again. */
  async restart(): Promise<NodeRestartAnswer> {
    const here = this.deps.name();
    if (this.deps.kind !== 'node') throw new Refused(notANode(here));
    const running = await this.deps.running();
    if (running.length > 0) throw new Refused(restartBusy(here, running));
    if (!(await this.deps.service())) throw new Refused(restartNoService(here));
    if (!this.restarting) {
      this.restarting = true;
      (this.deps.later ?? ((work, ms) => void setTimeout(work, ms)))(() => this.deps.restartUnit(), RESTART_AFTER_MS);
    }
    return { text: restartingText(here) };
  }

  /** What only this node can check: its agents, and the models of the agent a model is for. */
  private async has(key: ComputerSettingKey, value: unknown): Promise<NodeHas | undefined> {
    if (key === 'browserPath') {
      const browser = this.deps.browser;
      return browser ? { here: this.deps.name(), agents: [], agent: 'claude', models: () => null, isProgram: (path) => browser.isProgram(path) } : undefined;
    }
    if (key !== 'agent' && key !== 'model') return undefined;
    const agent = deskStart(await this.deps.uiState.get()).agent;
    const models = key === 'model' && value !== '' ? offeredModels(await this.deps.models(agent)).map((m) => m.id) : [];
    return { here: this.deps.name(), agents: this.deps.agents(), agent, models: (a) => (a === agent && models.length > 0 ? models : null) };
  }

  private async carryOut(key: ComputerSettingKey, value: unknown): Promise<void> {
    const extras = this.deps.extras;
    switch (key) {
      case 'keepAwake':
        return void (await extras?.keepAwake.set(value as boolean));
      case 'crashReports':
        return void (await extras?.crashReports.setEnabled(value as boolean));
      case 'startFrom':
        return this.setStartFrom(value as StartFrom);
      case 'env': {
        if (!extras) return;
        return void (await extras.env.setText(withEnvVar(await extras.env.text(), value as EnvChange)));
      }
      case 'mcp': {
        const change = value as McpSwitch;
        if (!extras) return;
        if (!(await extras.mcp.switches()).some((s) => s.name === change.name)) throw new Refused(`There is no MCP server called “${change.name}” on ${this.deps.name()}.`);
        return void (await extras.mcp.set(change.name, change.on));
      }
      case 'loadSettings':
        return void (await extras?.agentSettings.setLoaded(value as boolean));
      case 'sandboxAllow': {
        if (!extras) return;
        const change = value as SandboxAllowChange;
        if ('remove' in change) return void (await extras.sandbox.remove(change.remove));
        if ('command' in change) return void (await extras.sandbox.addCommand(change.command));
        return void (await extras.sandbox.addFolder(change.folder, change.access));
      }
      case 'sandboxInherit':
        return void (await extras?.sandbox.setInherit(value as boolean));
      case 'sandboxOff':
        return void (await extras?.sandbox.setSandboxOff(value as boolean));
      case 'commitSigning':
        return void (await extras?.commitSigning.setAllowed(value as boolean));
      case 'storageReminder':
        return void (await extras?.storageReminder.updateStorageReminder(value as StorageReminderPrefs));
      case 'name':
        return void (await this.deps.rename(value as string));
      case 'remoteStarts':
        return void (await this.deps.remoteStarts.setAllowed(value as boolean));
      case 'agent':
      case 'model':
      case 'mode':
        return this.setStart({ key, value } as NodeStartChange);
      case 'autoReviews': {
        const now = (await this.deps.reviews.current()).mode;
        const mode = reviewModeFor(value as boolean, now);
        return void (mode !== now && (await this.deps.reviews.set({ mode })));
      }
      case 'projects':
        return void (await this.deps.projects.set({ projects: value as NodeProjectPrefs['projects'] }));
      case 'push':
        return void (await this.deps.projects.set({ push: value as boolean }));
      case UPDATE_SETTING:
        return void (await this.deps.follow.set(value as boolean));
      case FACTORY_WORK_SETTING:
        return void (await this.deps.factoryWork.set(value as boolean));
      case 'browserPath':
        if (!this.deps.browser) throw new Refused(`${this.deps.name()} has no Browser setting: its browser is its window's pane.`);
        return void (await this.deps.browser.set(value as string));
    }
  }

  /** "New sessions start with": last used or fixed, as Settings → General changes it. */
  private async setStartFrom(startFrom: StartFrom): Promise<void> {
    const stored = parsed(await this.deps.uiState.get());
    await this.deps.uiState.set(JSON.stringify({ ...stored, remembered: withStartFrom(storedRemembered(stored), startFrom) }));
  }

  /** The New session box's remembered choices, changed as its own Settings changes them; the rest of the UI state kept. */
  private async setStart(change: NodeStartChange): Promise<void> {
    const raw = await this.deps.uiState.get();
    const stored = parsed(raw);
    const before = storedRemembered(stored);
    const models = change.key === 'model' ? await this.deps.models(deskStart(raw).agent) : [];
    await this.deps.uiState.set(JSON.stringify({ ...stored, remembered: withNodeStart(before, change, models) }));
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }
}

function parsed(raw: string | null): Record<string, unknown> {
  try {
    const value: unknown = raw ? JSON.parse(raw) : {};
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {}; // unreadable: written again whole, as the window's own write would
  }
}
