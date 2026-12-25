// The settings another computer of the account may change on this one (docs/designs/worker-nodes.md, section 10, "The
// closed list", and section 18, "Settings per computer"). Pure and browser-safe.
//
// Settings → the computer picked in the switcher is where these are changed: each one key of `COMPUTER_SETTINGS`, sent
// as `computer.settings.set` with one key and one value (shared/connect-ops.ts, desk only), checked here, and carried
// out on that computer by the setting's own function (node-settings/service.ts). Each key says which kinds of computer
// have it (`desktop`, `node`); a key a kind does not have is refused. The first nine were a worker node's list
// (`NODE_SETTINGS`, 2026-11-28): its name (Kestrel Connect's), "Other devices may start sessions on this computer"
// (remote-starts/prefs.ts), what its New session box starts with (the remembered choices, shared/sticky-controls.ts),
// whether reviews start on their own (Settings → Code reviews' mode, which stays each computer's), Projects and push
// (project-clone/prefs.ts) and the update switch (node-update/store.ts). Section 18.6 adds Keep awake, Crash reports,
// "New sessions start with" (last used or fixed), one environment variable at a time, and one MCP server's switch.
// Secrets never travel: an environment value with the shape of a key is never published, and never accepted.
import { isSelectableAgent, SELECTABLE_AGENTS, type Agent } from '../core/model.ts';
import { DEVICE_NAME_MAX, deviceNameOf } from '../connect/connect.ts';
import { NODE_AGENT_LABEL } from './node-agents.ts';
import type { ModelOption } from '../agents/types.ts';
import { fitToModel } from '../agents/model-choice.ts';
import type { PermissionLevel } from '../core/permissions.ts';
import type { ReviewMode } from '../reviews/review-settings.ts';
import { choicesFor, rememberPick, rememberSent, START_FROM, startControls, startFromOf, withFixed, type Remembered, type StartFrom } from '../agents/sticky-controls.ts';
import { keyShapeIn } from '../connect/setup-record.ts';
import type { FolderAccess } from '../agents/sandbox-allow.ts';
import { isDiskLevel, type DiskLevel } from './disk-space.ts';
import { orderRows, validStorageThreshold, WORKTREE_SESSION_STATUSES, type StorageReminderPrefs, type StaleReason, type WorktreeRow, type WorktreeSessionStatus } from '../delegation/stale-worktrees.ts';

/** "Clone every project of the account" (the default) or "Clone a project when a session starts in it" (9.1 alone). */
export type MirrorMode = 'every' | 'on-start';
export const MIRROR_MODES: readonly MirrorMode[] = ['every', 'on-start'];
export const MIRROR_MODE_LABEL: Record<MirrorMode, string> = { every: 'Clone every project of the account', 'on-start': 'Clone a project when a session starts in it' };
export const PUSH_LABEL = 'Push each session’s branch when a turn ends';
/** This computer's own update switch, with or without an account: Settings → General. */
export const THIS_COMPUTER_SETTINGS = '/api/computer/settings';

export const computerSettingsPath = (id: string): string => `/api/connect/devices/${encodeURIComponent(id)}/settings`;
/** This computer's own published settings, worktrees and disk (worker-nodes.md 18.3), account or not. */
export const COMPUTER_PATH = '/api/computer';
/** Settings → Storage's Remove with a computer of the account picked. */
export const computerWorktreesPath = (id: string): string => `/api/connect/devices/${encodeURIComponent(id)}/worktrees/remove`;

/** Keep the existing wire key so worker nodes and their saved choices remain compatible. */
export const UPDATE_SETTING = 'followDesktopVersion';
export const FOLLOW_LABEL = 'Restart to update when idle';

/**
 * "Takes factory work" (Settings → Factories → Computers; Factories design, sections 10 and 15): whether this computer
 * takes what arrives for a workflow that lists it. On by default. A computer of every kind has it.
 */
export const FACTORY_WORK_SETTING = 'factoryWork';
export const FACTORY_WORK_LABEL = 'Takes factory work';

/** The modes a node's New session box may start in, as another computer sets them: Manual and Auto, never Bypass. */
export type NodeStartMode = 'ask' | 'auto';
export const NODE_START_MODES: readonly NodeStartMode[] = ['ask', 'auto'];
export const NODE_START_MODE_LABEL: Record<NodeStartMode, string> = { ask: 'Manual', auto: 'Auto' };

/** A node's settings as its offers record carries them and its page shows them. */
export interface NodeSettingsValues {
  name: string;
  /** "Other devices may start sessions on this node". */
  remoteStarts: boolean;
  /** What its New session box starts with. */
  agent: Agent;
  /** A model of `agent` ('' is the agent's own default). */
  model: string;
  mode: NodeStartMode;
  /** Settings → Code reviews is "Start reviews on their own" (or "Review and reply on their own"). */
  autoReviews: boolean;
  projects: MirrorMode;
  push: boolean;
  followDesktopVersion: boolean;
  /**
   * Browser: the path of another Chromium for the `browser_*` tools, or '' for the one Kestrel installs. Absent from a
   * node from before it, and on a desktop, whose browser is its window's pane.
   */
  browserPath?: string;
  /** "Takes factory work". Absent from a computer from before it: on. */
  factoryWork?: boolean;
}

export type NodeSettingKey = keyof NodeSettingsValues;

/** What the node has, for the checks only the node can make: its agents, and each one's models. */
export interface NodeHas {
  /** The node, as other devices call it. */
  here: string;
  /** The agents Kestrel runs there. */
  agents: readonly Agent[];
  /** The New session box's agent now: the one a model is checked against. */
  agent: Agent;
  /** The model ids an agent offers there; null when it cannot list them now (then only its default may be chosen). */
  models(agent: Agent): readonly string[] | null;
  /** Whether a path is a program there (the Browser setting); absent: not checked. */
  isProgram?(path: string): boolean;
}

interface SettingSpec {
  /** The setting's words, as the page shows it. */
  label: string;
  /** Why this value cannot be this setting, or null. `has`: the node's own checks too (only the node passes it). */
  refusal(value: unknown, has?: NodeHas): string | null;
}

const MODEL_ID_MAX = 300;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

const storageReminderRefusal = (value: unknown): string | null => {
  const o = obj(value);
  return o && typeof o.enabled === 'boolean' && validStorageThreshold(o.thresholdGB) && Object.keys(o).length === 2 ? null : 'The clean-up reminder is { enabled, thresholdGB }: on or off, and a threshold greater than zero in GB.';
};
const onOrOff = (label: string) => (value: unknown): string | null => (typeof value === 'boolean' ? null : `"${label}" is on or off: give true or false.`);

function nameRefusal(value: unknown): string | null {
  if (typeof value !== 'string') return `A worker node's name is text of at most ${DEVICE_NAME_MAX} characters.`;
  try {
    return deviceNameOf(value) ? null : 'A worker node needs a name.';
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function agentRefusal(value: unknown, has?: NodeHas): string | null {
  if (!isSelectableAgent(value)) return `The agent is one of: ${SELECTABLE_AGENTS.join(', ')}.`;
  if (has && !has.agents.includes(value)) return `${NODE_AGENT_LABEL[value]} is not on ${has.here}.`;
  return null;
}

function modelRefusal(value: unknown, has?: NodeHas): string | null {
  if (typeof value !== 'string' || value.length > MODEL_ID_MAX || CONTROL.test(value)) return `The model is a model id of at most ${MODEL_ID_MAX} characters.`;
  if (!has || value === '') return null;
  const models = has.models(has.agent);
  return models?.includes(value) ? null : `That model is not one of the models ${NODE_AGENT_LABEL[has.agent]} offers on ${has.here}. Pick another.`;
}

const modeRefusal = (value: unknown): string | null => (NODE_START_MODES.includes(value as NodeStartMode) ? null : value === 'bypass' ? 'New sessions on a worker node start in Manual or Auto, never Bypass.' : 'The mode is Manual (ask) or Auto (auto).');
/** The longest path the Browser setting takes. */
export const BROWSER_PATH_MAX = 1000;
export const BROWSER_PATH_LABEL = 'Browser';

function browserPathRefusal(value: unknown, has?: NodeHas): string | null {
  if (typeof value !== 'string' || value.length > BROWSER_PATH_MAX || CONTROL.test(value)) return `The browser is the path of a Chromium program of at most ${BROWSER_PATH_MAX} characters, or empty for the one Kestrel installs.`;
  if (value === '') return null;
  if (!value.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(value)) return `The browser's path must be a full path, like /usr/bin/chromium.`;
  if (has?.isProgram && !has.isProgram(value)) return `${value} is not a program on ${has.here}.`;
  return null;
}

const projectsRefusal = (value: unknown): string | null => (MIRROR_MODES.includes(value as MirrorMode) ? null : `Projects is one of: ${MIRROR_MODES.join(', ')}.`);

/** The kinds of computer of the account: a desktop (the app's window) or a worker node. */
export type ComputerKind = 'desktop' | 'node';
const BOTH: readonly ComputerKind[] = ['desktop', 'node'];
const NODE_ONLY: readonly ComputerKind[] = ['node'];
const DESKTOP_ONLY: readonly ComputerKind[] = ['desktop'];

/** One environment variable as another computer sets it: `value` null removes it. */
export interface EnvChange {
  name: string;
  value: string | null;
}

/** One MCP server's switch in the setup every project follows: on or off for its sessions. */
export interface McpSwitch {
  name: string;
  on: boolean;
}

/** One environment variable as it is published: `value` null is a secret, shown only as Set. */
export interface EnvRow {
  name: string;
  value: string | null;
}

/** Every setting of the closed list, as a computer publishes it (only those its kind has) and its page shows it. */
export interface ComputerSettingsValues extends NodeSettingsValues {
  keepAwake: boolean;
  crashReports: boolean;
  startFrom: StartFrom;
  /** The environment every session gets (Settings → Environment), one row per variable. */
  env: EnvRow[];
  /** The account's MCP servers for every project and whether each runs there, by name: shown and switched by a Kestrel from before the account's list. */
  mcp: McpSwitch[];
  /** Whether sessions load the agents' own settings and instruction files (Settings → Environment). */
  loadSettings: boolean;
  /** Settings → Permissions: the entries always allowed outside the sandbox, each by its id and in words. */
  sandboxAllow: SandboxAllowRow[];
  /** "Sessions started by another session may leave the sandbox as their starter could". */
  sandboxInherit: boolean;
  /** "Turn off the sandbox for sessions started by another session" (`SANDBOX_OFF_LABEL`). */
  sandboxOff: boolean;
  /** Commit signing: a confined session may reach the signing agent. */
  commitSigning: boolean;
  /** Settings → Storage's clean-up reminder for this computer's worktrees: shown or not, and past what size. */
  storageReminder: StorageReminderPrefs;
}

/** One entry of the always-allowed list as another computer shows it: its id (`entryId`) and its words (`describeEntry`). */
export interface SandboxAllowRow {
  id: string;
  label: string;
}

/** A change to the always-allowed list from another computer: a command as typed, a folder there with its access, or an entry removed by its id. */
export type SandboxAllowChange = { command: string } | { folder: string; access: FolderAccess } | { remove: string };

export type ComputerSettingKey = keyof ComputerSettingsValues;

interface ComputerSettingSpec extends SettingSpec {
  /** The kinds of computer that have it. */
  kinds: readonly ComputerKind[];
}

export const SANDBOX_INHERIT_LABEL = 'Sessions started by another session may leave the sandbox as their starter could';
/** The words of `SANDBOX_OFF_LABEL` (agent-host's shared/sandbox-inherit.ts), which this package cannot import. */
const SANDBOX_OFF_SETTING_LABEL = 'Turn off the sandbox for sessions started by another session';

export const AGENT_SETTINGS_LABEL = 'Load your agents’ own settings';

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
export const ENV_VALUE_MAX = 4000;
const MCP_NAME_MAX = 200;

function envRefusal(value: unknown): string | null {
  const o = obj(value);
  if (!o || typeof o.name !== 'string' || !ENV_NAME.test(o.name)) return 'An environment variable is { name, value }: a name of letters, digits and _, not starting with a digit.';
  if (o.value === null) return null;
  // A value with the shape of a secret is set too: it goes sealed to that computer alone in the request, and that
  // computer publishes it only as set (`envRowsOf`), never its value.
  return typeof o.value !== 'string' || o.value.length > ENV_VALUE_MAX || /[\r\n]/.test(o.value) ? `A value is one line of at most ${ENV_VALUE_MAX} characters, or null to remove the variable.` : null;
}

const SANDBOX_TEXT_MAX = 1000;
const FOLDER_ACCESS: readonly FolderAccess[] = ['read', 'read-write'];
const oneLine = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= SANDBOX_TEXT_MAX && !CONTROL.test(v);

function sandboxAllowRefusal(value: unknown): string | null {
  const o = obj(value);
  if (o && Object.keys(o).length === 1 && oneLine(o.command)) return null;
  if (o && Object.keys(o).length === 1 && oneLine(o.remove)) return null;
  if (o && Object.keys(o).length === 2 && oneLine(o.folder)) return FOLDER_ACCESS.includes(o.access as FolderAccess) ? null : `A folder's access is one of: ${FOLDER_ACCESS.join(', ')}.`;
  return `An always-allowed change is { command }, { folder, access } or { remove }, each one line of at most ${SANDBOX_TEXT_MAX} characters.`;
}

function mcpRefusal(value: unknown): string | null {
  const o = obj(value);
  if (!o || typeof o.name !== 'string' || o.name.length === 0 || o.name.length > MCP_NAME_MAX || CONTROL.test(o.name)) return 'An MCP server switch is { name, on }.';
  return typeof o.on === 'boolean' ? null : 'An MCP server switch is on or off: give true or false.';
}

const startFromRefusal = (value: unknown): string | null => (START_FROM.includes(value as StartFrom) ? null : `"New sessions start with" is one of: ${START_FROM.join(', ')}.`);

/**
 * The closed list: every setting another computer of the account may change on this one, with the kinds that have it
 * and each value's check. Nothing else. Adding a key is a design change (worker-nodes.md 18).
 */
export const COMPUTER_SETTINGS: { readonly [K in ComputerSettingKey]: ComputerSettingSpec } = {
  name: { label: 'Name', kinds: BOTH, refusal: nameRefusal },
  remoteStarts: { label: 'Other devices may start sessions on this computer', kinds: BOTH, refusal: onOrOff('Other devices may start sessions on this computer') },
  agent: { label: 'Agent', kinds: BOTH, refusal: agentRefusal },
  model: { label: 'Model', kinds: BOTH, refusal: modelRefusal },
  mode: { label: 'Mode', kinds: BOTH, refusal: modeRefusal },
  autoReviews: { label: 'Start reviews on its own', kinds: BOTH, refusal: onOrOff('Start reviews on its own') },
  projects: { label: 'Projects', kinds: NODE_ONLY, refusal: projectsRefusal },
  push: { label: PUSH_LABEL, kinds: NODE_ONLY, refusal: onOrOff(PUSH_LABEL) },
  [UPDATE_SETTING]: { label: FOLLOW_LABEL, kinds: BOTH, refusal: onOrOff(FOLLOW_LABEL) },
  browserPath: { label: BROWSER_PATH_LABEL, kinds: NODE_ONLY, refusal: browserPathRefusal },
  [FACTORY_WORK_SETTING]: { label: FACTORY_WORK_LABEL, kinds: BOTH, refusal: onOrOff(FACTORY_WORK_LABEL) },
  keepAwake: { label: 'Keep this computer awake during a session', kinds: DESKTOP_ONLY, refusal: onOrOff('Keep this computer awake during a session') },
  crashReports: { label: 'Send crash reports', kinds: BOTH, refusal: onOrOff('Send crash reports') },
  startFrom: { label: 'New sessions start with', kinds: BOTH, refusal: startFromRefusal },
  env: { label: 'Environment variable', kinds: BOTH, refusal: envRefusal },
  mcp: { label: 'MCP server', kinds: BOTH, refusal: mcpRefusal },
  loadSettings: { label: AGENT_SETTINGS_LABEL, kinds: BOTH, refusal: onOrOff(AGENT_SETTINGS_LABEL) },
  sandboxAllow: { label: 'Always allowed outside the sandbox', kinds: BOTH, refusal: sandboxAllowRefusal },
  sandboxInherit: { label: SANDBOX_INHERIT_LABEL, kinds: BOTH, refusal: onOrOff(SANDBOX_INHERIT_LABEL) },
  sandboxOff: { label: SANDBOX_OFF_SETTING_LABEL, kinds: BOTH, refusal: onOrOff(SANDBOX_OFF_SETTING_LABEL) },
  commitSigning: { label: 'Commit signing', kinds: BOTH, refusal: onOrOff('Commit signing') },
  storageReminder: { label: 'Worktree clean-up reminder', kinds: BOTH, refusal: storageReminderRefusal },
};

export const COMPUTER_SETTING_KEYS = Object.keys(COMPUTER_SETTINGS) as ComputerSettingKey[];
export const isComputerSettingKey = (value: unknown): value is ComputerSettingKey => typeof value === 'string' && Object.hasOwn(COMPUTER_SETTINGS, value);
/** The keys a kind of computer has. */
export const settingKeysOf = (kind: ComputerKind): ComputerSettingKey[] => COMPUTER_SETTING_KEYS.filter((key) => COMPUTER_SETTINGS[key].kinds.includes(kind));

const KIND_WORDS: Record<ComputerKind, string> = { desktop: 'a desktop', node: 'a worker node' };

/**
 * Why `key` cannot be set to `value` on a computer of `kind`, or null when it can: a key not on the list, a key that
 * kind does not have, or a value out of range. Without `kind`, any kind (the request's shape only); without `has`, the
 * value's shape only. The receiving computer passes both.
 */
export function computerSettingRefusal(key: unknown, value: unknown, kind?: ComputerKind, has?: NodeHas): string | null {
  if (!isComputerSettingKey(key)) return `"${String(key).slice(0, 60)}" is not a setting another computer may change.`;
  const spec = COMPUTER_SETTINGS[key];
  if (kind && !spec.kinds.includes(kind)) return `"${spec.label}" is not a setting of ${KIND_WORDS[kind]}.`;
  return spec.refusal(value, has);
}

/** The nine keys a worker node's list had, and the record shape its page read (`node` in its offers record). */
export const NODE_SETTING_KEYS: NodeSettingKey[] = ['name', 'remoteStarts', 'agent', 'model', 'mode', 'autoReviews', 'projects', 'push', UPDATE_SETTING, 'browserPath', FACTORY_WORK_SETTING];
/** Keys a computer from before them does not publish. */
const OPTIONAL_KEYS: readonly NodeSettingKey[] = ['browserPath', FACTORY_WORK_SETTING];
export const NODE_SETTINGS: { readonly [K in NodeSettingKey]: SettingSpec } = Object.fromEntries(NODE_SETTING_KEYS.map((k) => [k, COMPUTER_SETTINGS[k]])) as unknown as { readonly [K in NodeSettingKey]: SettingSpec };
export const isNodeSettingKey = (value: unknown): value is NodeSettingKey => typeof value === 'string' && (NODE_SETTING_KEYS as string[]).includes(value);

/** `computerSettingRefusal` for a node's nine keys only, as the node's list was checked before section 18. */
export function nodeSettingRefusal(key: unknown, value: unknown, has?: NodeHas): string | null {
  if (!isNodeSettingKey(key)) return `"${String(key).slice(0, 60)}" is not a setting another computer may change on a worker node.`;
  return COMPUTER_SETTINGS[key].refusal(value, has);
}

export interface DesktopUpdateSettings {
  restartWhenIdle: boolean;
  /** "Takes factory work". Absent from a desktop from before it: on. */
  factoryWork?: boolean;
}

export function asDesktopUpdateSettings(raw: unknown): DesktopUpdateSettings | null {
  const o = obj(raw);
  const value = o?.restartWhenIdle;
  if (typeof value !== 'boolean') return null;
  return { restartWhenIdle: value, ...(typeof o?.factoryWork === 'boolean' ? { factoryWork: o.factoryWork } : {}) };
}

// ---- what a computer publishes for its Settings, read only ---------------------------------------------------

/** What a computer from before its Permissions rows were on the closed list publishes of them (worker-nodes.md 18.2). */
export interface ComputerFixedRows {
  /** How many entries its always-allowed sandbox list has. */
  sandboxAllowed: number;
  /** "Sessions started by another session may leave the sandbox as their starter could". */
  sandboxInherit: boolean;
  /** "Turn off the sandbox for sessions started by another session" (`SANDBOX_OFF_LABEL`); absent when off or from an older computer. */
  sandboxOff?: boolean;
  /** Commit signing: a confined session may reach the signing agent. */
  commitSigning: boolean;
}


/** An environment variables text (`KEY=value` lines) as published: a value with the shape of a key becomes a secret. */
export function envRowsOf(text: string): EnvRow[] {
  const rows: EnvRow[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim().replace(/^export\s+/, '');
    if (!line || line.startsWith('#')) continue;
    const cut = line.indexOf('=');
    if (cut <= 0) continue;
    const name = line.slice(0, cut).trim();
    if (!ENV_NAME.test(name)) continue;
    const value = line.slice(cut + 1).trim().replace(/^(['"])(.*)\1$/, '$2');
    rows.push({ name, value: keyShapeIn(value) ? null : value.slice(0, ENV_VALUE_MAX) });
  }
  return rows;
}

/** The variables text with one variable set, added at its end, or (value null) removed; every other line kept as it was. */
export function withEnvVar(text: string, change: EnvChange): string {
  const lines = text.split('\n');
  const isIt = (line: string) => {
    const l = line.trim().replace(/^export\s+/, '');
    const cut = l.indexOf('=');
    return cut > 0 && l.slice(0, cut).trim() === change.name;
  };
  const kept = lines.filter((l) => !isIt(l));
  const at = lines.findIndex(isIt);
  if (change.value === null) return kept.join('\n').replace(/\n+$/, '');
  const line = `${change.name}=${change.value}`;
  if (at < 0) return [...kept.filter((l, i) => l.trim() !== '' || i < kept.length - 1), line].join('\n').replace(/^\n+/, '');
  return [...lines.slice(0, at), line, ...lines.slice(at + 1).filter((l) => !isIt(l))].join('\n');
}

// ---- the settings that are a computer's own: what a node's value means in them ---------------------------------

/** Whether reviews start on their own, from Settings → Code reviews' mode. */
export const autoReviewsOf = (mode: ReviewMode): boolean => mode === 'start' || mode === 'reply';

/**
 * The Code reviews mode the switch makes: on, a node that only listed starts them ("reply", which posts in the user's
 * name, is never chosen from another computer, but is kept where it was chosen there); off, it lists them. Unchanged
 * when the switch says what the mode already does.
 */
export function reviewModeFor(on: boolean, now: ReviewMode): ReviewMode {
  if (on === autoReviewsOf(now)) return now;
  return on ? 'start' : 'list';
}

/** A New session box's mode as the node's page shows it: Auto is Auto, anything else starts as Manual. */
export const nodeStartModeOf = (permission: PermissionLevel): NodeStartMode => (permission === 'auto' ? 'auto' : 'ask');

/** A change to what a node's New session box starts with: its agent, its model, or its mode. */
export type NodeStartChange = { key: 'agent'; value: Agent } | { key: 'model'; value: string } | { key: 'mode'; value: NodeStartMode };

/**
 * The New session box's remembered choices after a change from the node's page, made as the box's own Settings makes
 * them (shared/sticky-controls.ts), so the node's New session box and Settings → General read the same thing. The
 * agent: the one new sessions start on (with "Always this", the fixed start's, taking that agent's last picks). The
 * model, fitted to the efforts and fast mode `models` say it takes: picked on the box's agent, and the fixed start's
 * model too. The mode: picked on the box's agent. Pure.
 */
export function withNodeStart(r: Remembered, change: NodeStartChange, models: readonly ModelOption[] = []): Remembered {
  const now = startControls(r);
  const fixed = startFromOf(r) === 'fixed' ? r.fixed! : null;
  if (change.key === 'agent') {
    if (!fixed) return rememberSent({ agent: change.value, projectId: r.projectId }, r);
    const c = choicesFor(r, change.value);
    return withFixed(r, { agent: change.value, model: c.model, effort: c.effort, fast: c.fast, projectId: fixed.projectId });
  }
  if (change.key === 'mode') return rememberPick(r, { agent: now.agent, permission: change.value });
  const fitted = fitToModel(models, { model: change.value, effort: now.effort ?? '', fast: now.fast ?? false });
  const picked = rememberPick(r, { agent: now.agent, model: change.value, effort: fitted.effort ?? '', fast: fitted.fast === true });
  return fixed ? withFixed(picked, { agent: fixed.agent, model: change.value, effort: fitted.effort ?? '', fast: fitted.fast === true, projectId: fixed.projectId }) : picked;
}

// ---- the record's reader ------------------------------------------------------------------------------------

const obj = (value: unknown): Record<string, unknown> | null => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

/** The settings as a reader may use them; null when any of them is not one. */
export function asNodeSettings(raw: unknown): NodeSettingsValues | null {
  const o = obj(raw);
  if (!o) return null;
  // A computer from before the Browser setting, or "Takes factory work", publishes none of it.
  for (const key of NODE_SETTING_KEYS) if (!(OPTIONAL_KEYS.includes(key) && o[key] === undefined) && nodeSettingRefusal(key, o[key]) !== null) return null;
  return {
    name: o.name as string,
    remoteStarts: o.remoteStarts as boolean,
    agent: o.agent as Agent,
    model: o.model as string,
    mode: o.mode as NodeStartMode,
    autoReviews: o.autoReviews as boolean,
    projects: o.projects as MirrorMode,
    push: o.push as boolean,
    followDesktopVersion: o.followDesktopVersion as boolean,
    ...(typeof o.browserPath === 'string' ? { browserPath: o.browserPath } : {}),
    ...(typeof o.factoryWork === 'boolean' ? { factoryWork: o.factoryWork } : {}),
  };
}

// ---- the two actions --------------------------------------------------------------------------------------

/** What `node.restart` answers when it restarts. */
export interface NodeRestartAnswer {
  text: string;
}

/** `node.restart` while a turn runs, naming the sessions. */
export const restartBusy = (here: string, sessions: readonly string[]): string =>
  `${here} has ${sessions.length === 1 ? 'a turn' : 'turns'} running in ${sessions.map((s) => `“${s}”`).join(', ')}. Restart it when ${sessions.length === 1 ? 'that turn ends' : 'they end'}, or stop ${sessions.length === 1 ? 'it' : 'them'} first.`;

/** `node.restart` where systemd does not run the node, so nothing would start it again. */
export const restartNoService = (here: string): string => `${here} does not run under its systemd service, so a restart would leave it stopped. Restart it in its terminal.`;

/** What a restart that was started says. */
export const restartingText = (here: string): string => `${here} is restarting. It is back in a few seconds.`;

/** `node.settings.set` or `node.restart` asked of a computer that is not a worker node. */
export const notANode = (here: string): string => `${here} is not a worker node: its settings are changed in its own window.`;

// ---- what every computer publishes for Settings (worker-nodes.md 18.3) ---------------------------------------

/** As many worktrees as a computer publishes: the largest and stalest first (`orderRows`). */
export const PUBLISHED_WORKTREES_MAX = 200;

/** One worktree as another computer's Storage page shows it: never its path. */
export interface PublishedWorktree {
  sessionId: string;
  title: string;
  branch: string;
  project: string | null;
  bytes: number | null;
  reason: StaleReason | null;
  uncommitted: number;
  unpushed: number;
  /** Removing it loses nothing (`removableInBulk`). */
  safe: boolean;
  lastActivityAt: number;
  /** Where the session that made it stands; null from a computer whose Kestrel does not publish it yet. */
  session: WorktreeSessionStatus | null;
}

/** A computer's disk where it keeps its worktrees. */
export interface PublishedDisk {
  level: DiskLevel;
  free: number;
  total: number;
}

/**
 * What a computer publishes for its Settings in its offers record (`computer`): the keys of the closed list its kind
 * has (secrets as set or not set only), the rows that cannot be changed from another computer, its worktrees and its
 * disk. Rewritten when one changes, never on a timer.
 */
export interface ComputerPublished {
  kind: ComputerKind;
  settings: Partial<ComputerSettingsValues>;
  fixed: ComputerFixedRows;
  worktrees: PublishedWorktree[];
  /** How many worktrees it has in all (more than `worktrees` holds past `PUBLISHED_WORKTREES_MAX`). */
  worktreesTotal: number;
  disk: PublishedDisk | null;
  /** What artifacts take there and on Kestrel Connect (GET /api/artifacts/storage's answer; the reader checks it). Absent from a computer before it. */
  artifacts?: unknown;
}

/** The worktree rows as they leave a computer: ordered, at most `PUBLISHED_WORKTREES_MAX`, without paths. */
export function publishedWorktreesOf(rows: readonly WorktreeRow[]): { worktrees: PublishedWorktree[]; worktreesTotal: number } {
  const worktrees = orderRows(rows).slice(0, PUBLISHED_WORKTREES_MAX).map((r): PublishedWorktree => ({ sessionId: r.sessionId, title: r.title, branch: r.branch, project: r.project, bytes: r.bytes, reason: r.reason, uncommitted: finite(r.uncommitted), unpushed: finite(r.unpushed), safe: r.safe, lastActivityAt: r.lastActivityAt, session: r.session }));
  return { worktrees, worktreesTotal: rows.length };
}

/** An unknown count (NaN, git could not be asked) is published as -1, which JSON keeps. */
const finite = (n: number): number => (Number.isFinite(n) ? n : -1);
const REASONS: readonly StaleReason[] = ['merged', 'complete', 'archived', 'idle'];
const TEXT_MAX = 500;
const isText = (v: unknown): v is string => typeof v === 'string' && v.length <= TEXT_MAX;
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function asPublishedWorktree(raw: unknown): PublishedWorktree | null {
  const o = obj(raw);
  if (!o || !isText(o.sessionId) || !isText(o.title) || !isText(o.branch) || !(o.project === null || isText(o.project))) return null;
  if (!(o.bytes === null || isCount(o.bytes)) || !(o.reason === null || REASONS.includes(o.reason as StaleReason)) || !isCount(o.uncommitted) || !isCount(o.unpushed) || typeof o.safe !== 'boolean' || !isCount(o.lastActivityAt)) return null;
  return { sessionId: o.sessionId, title: o.title, branch: o.branch, project: o.project as string | null, bytes: o.bytes as number | null, reason: o.reason as StaleReason | null, uncommitted: o.uncommitted, unpushed: o.unpushed, safe: o.safe, lastActivityAt: o.lastActivityAt, session: WORKTREE_SESSION_STATUSES.includes(o.session as WorktreeSessionStatus) ? (o.session as WorktreeSessionStatus) : null };
}

function asSettingValues(raw: unknown, kind: ComputerKind): Partial<ComputerSettingsValues> {
  const o = obj(raw) ?? {};
  const out: Record<string, unknown> = {};
  for (const key of settingKeysOf(kind)) {
    const v = o[key];
    if (v === undefined) continue;
    if (key === 'env') {
      if (Array.isArray(v)) out.env = v.flatMap((r) => ((x) => (x && isText(x.name) && (x.value === null || typeof x.value === 'string') ? [{ name: x.name, value: x.value }] : []))(obj(r))).slice(0, 500);
      continue;
    }
    if (key === 'mcp') {
      if (Array.isArray(v)) out.mcp = v.flatMap((r) => ((x) => (x && mcpRefusal(x) === null ? [{ name: x.name, on: x.on }] : []))(obj(r))).slice(0, 500);
      continue;
    }
    if (key === 'sandboxAllow') {
      if (Array.isArray(v)) out.sandboxAllow = v.flatMap((r) => ((x) => (x && oneLine(x.id) && oneLine(x.label) ? [{ id: x.id, label: x.label }] : []))(obj(r))).slice(0, 500);
      continue;
    }
    if (computerSettingRefusal(key, v, kind) === null) out[key] = v;
  }
  return out as Partial<ComputerSettingsValues>;
}

/** The `computer` part of an offers record as a reader may use it, or null when it is not one. */
export function asComputerPublished(raw: unknown): ComputerPublished | null {
  const o = obj(raw);
  if (!o || (o.kind !== 'desktop' && o.kind !== 'node')) return null;
  const fixed = obj(o.fixed);
  const disk = obj(o.disk);
  const kind = o.kind;
  return {
    kind,
    settings: asSettingValues(o.settings, kind),
    fixed: { sandboxAllowed: isCount(fixed?.sandboxAllowed) ? fixed!.sandboxAllowed as number : 0, sandboxInherit: fixed?.sandboxInherit === true, ...(fixed?.sandboxOff === true ? { sandboxOff: true } : {}), commitSigning: fixed?.commitSigning !== false },
    worktrees: Array.isArray(o.worktrees) ? o.worktrees.slice(0, PUBLISHED_WORKTREES_MAX).flatMap((w) => asPublishedWorktree(w) ?? []) : [],
    worktreesTotal: isCount(o.worktreesTotal) ? o.worktreesTotal : 0,
    disk: disk && isDiskLevel(disk.level) && isCount(disk.free) && isCount(disk.total) ? { level: disk.level, free: disk.free, total: disk.total } : null,
    ...(obj(o.artifacts) ? { artifacts: o.artifacts } : {}),
  };
}
