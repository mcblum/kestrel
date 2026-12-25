// Workspace data kept as settings: what is archived, each project's agent setup, and each session's Autopilot.
import { NOTHING_ARCHIVED, sanitizeArchived, setArchived, type ArchiveKind, type Archived } from './shared/archive.ts';
import { sanitizeSetup, type ProjectSetup } from '@kestrel/agent-contract/connect';
import { Refused } from '@kestrel/agent-contract/core';
import type { Persistence } from './persistence/types.ts';
import { asRecord, type AutopilotRecord } from '@kestrel/agent-contract/reviews';
import { asElsewhereRecord, NO_ELSEWHERE, type ElsewhereRecord } from '@kestrel/agent-contract/delegation';

export const AUTOPILOT_KEY = 'autopilot';
/** Delegation across computers (shared/delegate-elsewhere.ts): children this computer started elsewhere, and parents elsewhere of its own sessions. */
export const ELSEWHERE_KEY = 'delegates-elsewhere';

export async function readElsewhere(db: Persistence): Promise<ElsewhereRecord> {
  const raw = await db.getSetting(ELSEWHERE_KEY);
  try {
    return asElsewhereRecord(raw ? JSON.parse(raw) : null);
  } catch {
    return NO_ELSEWHERE;
  }
}

export function saveElsewhere(db: Persistence, next: ElsewhereRecord): Promise<void> {
  return db.putSetting(ELSEWHERE_KEY, JSON.stringify(next));
}

/** Each session's Autopilot (shared/autopilot.ts), by session id; what cannot be read is left out. */
export async function readAutopilot(db: Persistence): Promise<ReadonlyMap<string, AutopilotRecord>> {
  const raw = await db.getSetting(AUTOPILOT_KEY);
  const out = new Map<string, AutopilotRecord>();
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (typeof parsed === 'object' && parsed !== null) {
      for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
        const record = asRecord(value);
        if (record) out.set(id, record);
      }
    }
  } catch {
    // Unreadable: none, and the next write replaces it.
  }
  return out;
}

export function saveAutopilot(db: Persistence, all: ReadonlyMap<string, AutopilotRecord>): Promise<void> {
  return db.putSetting(AUTOPILOT_KEY, JSON.stringify(Object.fromEntries(all)));
}

export async function readArchived(db: Persistence): Promise<Archived> {
  const raw = await db.getSetting('archived');
  try {
    return sanitizeArchived(raw ? JSON.parse(raw) : null);
  } catch {
    return NOTHING_ARCHIVED;
  }
}

export function saveArchived(db: Persistence, next: Archived): Promise<void> {
  return db.putSetting('archived', JSON.stringify(next));
}

/** Takes something deleted off the archive list; writes only when it was on it. Call inside the deleting transaction. */
export async function unarchive(tx: Persistence, kind: ArchiveKind, id: string): Promise<void> {
  const current = await readArchived(tx);
  const next = setArchived(current, kind, id, false);
  if (next !== current) await saveArchived(tx, next);
}

// ---- what of the user's agent setup each project's sessions get -------------------------

export interface SetupChoice {
  setup: ProjectSetup;
  inherits: boolean;
}

/** The key the defaults are stored under, beside the per-project overrides. Not a project id. */
const DEFAULTS = '*';

async function allSetups(db: Pick<Persistence, 'getSetting'>): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = JSON.parse((await db.getSetting('project-setup')) ?? '{}');
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Imported source switches can differ by project while the rest of its setup follows defaults. */
function importSwitches(raw: unknown): Record<string, boolean> | null {
  if (!raw || typeof raw !== 'object' || !('importSwitches' in raw)) return null;
  const values = raw.importSwitches;
  if (!values || typeof values !== 'object') return null;
  return Object.fromEntries(Object.entries(values).filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean'));
}

function effectiveSetup(raw: unknown, defaults: ProjectSetup): SetupChoice {
  const switches = importSwitches(raw);
  if (!switches) return raw === undefined ? { setup: defaults, inherits: true } : { setup: sanitizeSetup(raw), inherits: false };
  const names = new Set(defaults.mcpServers);
  for (const [name, enabled] of Object.entries(switches)) {
    if (enabled) names.add(name);
    else names.delete(name);
  }
  return { setup: { ...defaults, mcpServers: [...names] }, inherits: true };
}

/** Explicit changes to these servers supersede the one-time decisions migrated on import. */
function clearImportSwitches(all: Record<string, unknown>, names: readonly string[]) {
  for (const [id, raw] of Object.entries(all)) {
    const switches = importSwitches(raw);
    if (!switches) continue;
    for (const name of names) delete switches[name];
    if (Object.keys(switches).length) all[id] = { importSwitches: switches };
    else delete all[id];
  }
}

export async function defaultSetup(db: Persistence): Promise<ProjectSetup> {
  return sanitizeSetup((await allSetups(db))[DEFAULTS]);
}

// Setup is not part of the pushed workspace state: the UI asks for it by route (`useResource`, asked
// again whenever a setup view opens) and a save writes the server's answer back into that entry, so
// these writes call no `changed()`. The setting holds every project's setup in one value, so each
// read-modify-write runs in one transaction and two saves cannot drop each other's change.

export async function setDefaultSetup(db: Persistence, setup: unknown): Promise<ProjectSetup> {
  const next = sanitizeSetup(setup);
  await db.transaction(async tx => {
    const all = await allSetups(tx);
    const before = sanitizeSetup(all[DEFAULTS]).mcpServers;
    clearImportSwitches(all, [...before, ...next.mcpServers].filter(n => before.includes(n) !== next.mcpServers.includes(n)));
    await tx.putSetting('project-setup', JSON.stringify({ ...all, [DEFAULTS]: next }));
  });
  return next;
}

/** Merge a settings control's change with the defaults stored at the time of the write. */
export function patchDefaultSetup(db: Persistence, change: Record<string, unknown>): Promise<ProjectSetup> {
  return db.transaction(async tx => {
    const all = await allSetups(tx);
    const setup = sanitizeSetup(all[DEFAULTS]);
    if (typeof change.loadSettings === 'boolean') setup.loadSettings = change.loadSettings;
    if (Array.isArray(change.names) && typeof change.enabled === 'boolean') {
      const names = new Set(change.names.filter((name): name is string => typeof name === 'string'));
      clearImportSwitches(all, [...names]);
      setup.mcpServers = setup.mcpServers.filter(name => !names.has(name));
      if (change.enabled) setup.mcpServers.push(...names);
    }
    const next = sanitizeSetup(setup);
    await tx.putSetting('project-setup', JSON.stringify({ ...all, [DEFAULTS]: next }));
    return next;
  });
}

export async function projectSetup(db: Persistence, projectId: string | null): Promise<SetupChoice> {
  const all = await allSetups(db);
  const own = projectId ? all[projectId] : undefined;
  return effectiveSetup(own, sanitizeSetup(all[DEFAULTS]));
}

export function setProjectSetup(db: Persistence, projectId: string, setup: unknown | null): Promise<SetupChoice> {
  return db.transaction(async (tx) => {
    if (!(await tx.listProjects()).some((p) => p.id === projectId)) throw new Refused('No such project.');
    const { [projectId]: _old, ...others } = await allSetups(tx);
    const all = setup === null ? others : { ...others, [projectId]: sanitizeSetup(setup) };
    await tx.putSetting('project-setup', JSON.stringify(all));
    return projectSetup(tx, projectId);
  });
}

/**
 * Switches one MCP server on or off in the defaults and in every project that has a setup of its own,
 * in the caller's transaction: a server of Kestrel's list added for every project is on everywhere
 * (each project can switch it off again), and one removed or moved to one project is on nowhere.
 */
export async function switchServerEverywhere(tx: Persistence, name: string, on: boolean): Promise<void> {
  const all = await allSetups(tx);
  clearImportSwitches(all, [name]);
  const next = Object.fromEntries(
    [DEFAULTS, ...Object.keys(all)].map((key) => {
      if (importSwitches(all[key])) return [key, all[key]];
      const setup = sanitizeSetup(all[key]);
      const names = setup.mcpServers.filter((n) => n !== name);
      return [key, { ...setup, mcpServers: on ? [...names, name] : names }];
    }),
  );
  await tx.putSetting('project-setup', JSON.stringify(next));
}

/**
 * Where a server for every project is switched on, for the move from default switches to the computers and projects
 * chosen on the server itself: `null` when it is on in the defaults, else the projects it is on in all the same.
 */
export async function switchedOnIn(db: Pick<Persistence, 'getSetting'>, names: readonly string[]): Promise<Map<string, string[] | null>> {
  const all = await allSetups(db);
  const defaults = sanitizeSetup(all[DEFAULTS]);
  const own = Object.keys(all).filter((key) => key !== DEFAULTS).map((id) => [id, effectiveSetup(all[id], defaults).setup.mcpServers] as const);
  return new Map(names.map((name) => [name, defaults.mcpServers.includes(name) ? null : own.filter(([, on]) => on.includes(name)).map(([id]) => id)]));
}

/** A server of Kestrel's list renamed: on wherever it was on, off wherever it was off, in the caller's transaction. */
export async function renameServerSwitches(tx: Persistence, from: string, to: string): Promise<void> {
  const renamed = (names: readonly string[]) => [...new Set(names.filter((n) => n !== to).map((n) => (n === from ? to : n)))];
  const next = Object.fromEntries(Object.entries(await allSetups(tx)).map(([key, raw]) => {
    const switches = importSwitches(raw);
    if (switches) return [key, { importSwitches: Object.fromEntries(Object.entries(switches).filter(([n]) => n !== to).map(([n, on]) => [n === from ? to : n, on])) }];
    const setup = sanitizeSetup(raw);
    return [key, { ...setup, mcpServers: renamed(setup.mcpServers) }];
  }));
  await tx.putSetting('project-setup', JSON.stringify(next));
}

/** Translate the effective switch for each project before hiding the imported source. */
export async function migrateImportedSwitches(tx: Persistence, source: {
  name: string; appliesTo: (folder: string | null) => boolean; keepOriginal: boolean;
}, name: string, shadowedByKestrel: boolean): Promise<void> {
  const setups = await allSetups(tx);
  const previous = sanitizeSetup(setups[DEFAULTS]);
  function migrated(setup: ProjectSetup, applies: boolean): ProjectSetup {
    const enabled = applies && !shadowedByKestrel && setup.mcpServers.includes(source.name);
    const removeOriginal = applies && !shadowedByKestrel && !source.keepOriginal;
    const names = setup.mcpServers.filter(n => n !== name && !(removeOriginal && n === source.name));
    if (enabled) names.push(name);
    return { ...setup, mcpServers: names };
  }
  const defaults = migrated(previous, source.appliesTo(null));
  for (const project of await tx.listProjects()) {
    const own = setups[project.id];
    const applies = project.folders.some(folder => source.appliesTo(folder.path));
    const current = effectiveSetup(own, previous);
    const next = migrated(current.setup, applies);
    if (!current.inherits) {
      setups[project.id] = next;
      continue;
    }
    const names = new Set([...next.mcpServers, ...defaults.mcpServers]);
    const differences = [...names].filter(n => next.mcpServers.includes(n) !== defaults.mcpServers.includes(n));
    if (differences.length) setups[project.id] = { importSwitches: Object.fromEntries(differences.map(n => [n, next.mcpServers.includes(n)])) };
    else delete setups[project.id];
  }
  setups[DEFAULTS] = defaults;
  await tx.putSetting('project-setup', JSON.stringify(setups));
  // Used by no session until now: bringing it in is the choice to use it, for every project, or for the folder's own.
  if ((await switchedOnIn(tx, [name])).get(name)?.length !== 0) return;
  if (source.appliesTo(null)) return switchServerEverywhere(tx, name, true);
  const folders = (await tx.listProjects()).filter((p) => p.folders.some((folder) => source.appliesTo(folder.path)));
  if (!folders.length) return switchServerEverywhere(tx, name, true);
  for (const { id } of folders) {
    const own = importSwitches(setups[id]);
    if (own || setups[id] === undefined) setups[id] = { importSwitches: { ...own, [name]: true } };
    else {
      const setup = sanitizeSetup(setups[id]);
      setups[id] = { ...setup, mcpServers: [...setup.mcpServers, name] };
    }
  }
  await tx.putSetting('project-setup', JSON.stringify(setups));
}
