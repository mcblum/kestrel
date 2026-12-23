// Session presets: named starting points for one project's New session box (design/session-presets/). Pure and
// browser-safe.
//
// A preset names a project (and folder), an agent and model (or one of the project's named agents), the branch a new
// worktree is cut from, whether the session is pinned, and the tags it gets. An Unscoped preset names no project, so
// no folder, named agent or branch either. Applying one changes one draft only;
// nothing starts until the user sends. They are the account's ("There is always one set of things", CLAUDE.md): kept in
// the settings book under `session-presets`, one field per preset (shared/account-settings.ts), with the project named by
// the scope every computer knows it by and the folder by its name. A preset of a plain folder stays on its computer.
import { isSelectableAgent, type Agent } from '../core/model.ts';
import { startBranchProblem } from '@kestrel/git-defaults';
import { parseTag, addTag } from '@kestrel/session-tags';

/** The settings key, and the book's field prefix. */
export const SESSION_PRESETS_KEY = 'session-presets';
/** The account's presets, every computer's together (Matt, 2026-12-19). A book already holding more keeps them all. */
export const SESSION_PRESETS_MAX = 10;
export const PRESET_NAME_MAX = 80;
export const PRESET_TAGS_MAX = 10;
const MODEL_MAX = 200;
const ID_MAX = 100;

/** A preset as this computer shows it: its project and folder by their ids here. */
export interface SessionPreset {
  id: string;
  name: string;
  /** Null for an Unscoped preset. */
  projectId: string | null;
  /** The project directory; null for its default. */
  folderId: string | null;
  /** One of the project's named agents (the agents' book), or null for the plain agent and model below. */
  projectAgent: string | null;
  agent: Agent;
  model: string;
  effort: string;
  fast: boolean;
  /** The branch a new worktree is cut from; empty for an Unscoped preset. */
  startBranch: string;
  pinned: boolean;
  tags: string[];
}

/** A preset as the book keeps it: the project by its account scope, the folder by its name. */
export interface StoredPreset extends Omit<SessionPreset, 'id' | 'projectId' | 'folderId'> {
  /** The project's account scope; null for an Unscoped preset. */
  project: string | null;
  folder: string | null;
}

const obj = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Why these tags cannot be saved, or the cleaned list. */
function cleanTags(raw: unknown): { tags: string[] } | { reason: string } {
  if (raw === undefined) return { tags: [] };
  if (!Array.isArray(raw)) return { reason: 'Tags must be a list.' };
  let tags: readonly string[] = [];
  for (const one of raw) {
    const parsed = parseTag(one);
    if ('reason' in parsed) return parsed;
    tags = addTag(tags, parsed.tag);
  }
  if (tags.length > PRESET_TAGS_MAX) return { reason: `A preset has at most ${PRESET_TAGS_MAX} tags.` };
  return { tags: [...tags] };
}

/** The fields a preset shares between its two forms, checked; or the reason they cannot be saved. */
function commonOf(v: Record<string, unknown>, scoped: boolean): { value: Omit<StoredPreset, 'project' | 'folder'> } | { reason: string } {
  const name = text(v.name).trim().replace(/\s+/g, ' ');
  if (!name) return { reason: 'Give the preset a name.' };
  if (name.length > PRESET_NAME_MAX) return { reason: `A preset's name is at most ${PRESET_NAME_MAX} characters.` };
  if (!isSelectableAgent(v.agent)) return { reason: 'Choose the agent the preset starts on.' };
  if (v.projectAgent !== null && (typeof v.projectAgent !== 'string' || !v.projectAgent || v.projectAgent.length > ID_MAX)) return { reason: 'Choose an agent for the preset.' };
  if (!scoped && v.projectAgent !== null) return { reason: 'A named agent belongs to a project. Choose a project for the preset, or an agent and model.' };
  // Only a project's preset cuts a worktree, so only it names a branch.
  const startBranch = scoped ? text(v.startBranch).trim() : '';
  const branch = scoped ? startBranchProblem(startBranch) : null;
  if (branch) return { reason: branch };
  if (typeof v.model !== 'string' || v.model.length > MODEL_MAX) return { reason: 'Choose a model for the preset.' };
  if (v.effort !== undefined && (typeof v.effort !== 'string' || v.effort.length > MODEL_MAX)) return { reason: 'Choose an effort for the preset.' };
  const tags = cleanTags(v.tags);
  if ('reason' in tags) return tags;
  return { value: { name, projectAgent: v.projectAgent as string | null, agent: v.agent, model: v.model, effort: text(v.effort), fast: v.fast === true, startBranch, pinned: v.pinned === true, tags: tags.tags } };
}

/** A preset sent by the window, checked; or the reason it cannot be saved. */
export function asSessionPreset(raw: unknown): { preset: SessionPreset } | { reason: string } {
  const v = obj(raw);
  if (!v) return { reason: 'Send a preset.' };
  const id = text(v.id);
  if (!id || id.length > ID_MAX || id.includes('|')) return { reason: 'A preset needs an id.' };
  // Unscoped is said with null; anything else must name a project.
  if (v.projectId !== null && !text(v.projectId)) return { reason: 'Choose a project for the preset, or Unscoped.' };
  const projectId = v.projectId === null ? null : text(v.projectId);
  const folderId = projectId === null || v.folderId === null || v.folderId === undefined ? null : text(v.folderId) || null;
  const common = commonOf(v, projectId !== null);
  return 'reason' in common ? common : { preset: { id, projectId, folderId, ...common.value } };
}

/** A preset as the book holds it, or null for one that is not well formed (left out, never shown). */
export function asStoredPreset(raw: unknown): StoredPreset | null {
  const v = obj(raw);
  if (!v || (v.project !== null && !text(v.project))) return null;
  const project = v.project === null ? null : text(v.project);
  const common = commonOf(v, project !== null);
  if ('reason' in common) return null;
  return { ...common.value, project, folder: project !== null && typeof v.folder === 'string' && v.folder ? v.folder : null };
}

/** The presets a stored value holds, by id; whatever is not well formed is left out. */
export function storedPresets(raw: unknown): Record<string, StoredPreset> {
  const out: Record<string, StoredPreset> = {};
  for (const [id, value] of Object.entries(obj(raw) ?? {})) {
    const preset = asStoredPreset(value);
    if (preset) out[id] = preset;
  }
  return out;
}

/** What a project looks like to the conversion: its id and its folders' ids and names. */
export interface PresetProject {
  id: string;
  folders: readonly { id: string; name: string }[];
}

/** The presets this computer can show: the Unscoped ones and those whose project it has, ordered by name. */
export function localPresets(stored: Record<string, StoredPreset>, idsOf: (scope: string) => readonly string[], projects: readonly PresetProject[]): SessionPreset[] {
  const out: SessionPreset[] = [];
  for (const [id, { project, folder, ...rest }] of Object.entries(stored)) {
    if (project === null) {
      out.push({ id, ...rest, projectId: null, folderId: null });
      continue;
    }
    const here = idsOf(project).map((pid) => projects.find((p) => p.id === pid)).find(Boolean);
    if (!here) continue;
    out.push({ id, ...rest, projectId: here.id, folderId: (folder && here.folders.find((f) => f.name === folder)?.id) || null });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/** A preset as the book keeps it, or null when its project has no scope here. */
export function toStored(preset: SessionPreset, scopeOf: (projectId: string) => string | null, projects: readonly PresetProject[]): StoredPreset | null {
  if (preset.projectId === null) {
    const { id: _id, projectId: _p, folderId: _f, ...rest } = preset;
    return { ...rest, projectAgent: null, startBranch: '', project: null, folder: null };
  }
  const project = scopeOf(preset.projectId);
  if (!project) return null;
  const { id: _id, projectId: _p, folderId, ...rest } = preset;
  const folder = folderId ? (projects.find((p) => p.id === preset.projectId)?.folders.find((f) => f.id === folderId)?.name ?? null) : null;
  return { ...rest, project, folder };
}

// ---- the draft ------------------------------------------------------------------------------

/** What a draft held before a preset was applied, so Clear preset puts it back. */
export interface PresetBefore {
  agent: Agent;
  model: string;
  effort?: string;
  fast?: boolean;
  projectAgent?: string | null;
  projectRole?: string;
  modelChosen?: boolean;
  smart?: boolean;
  pinned?: boolean;
  pinEdited?: boolean;
}

/**
 * The session preset a fresh New session draft opens with, until the account's presets have been read (Matt,
 * 2026-12-22: a new draft opens with the preset the last session was started with). `project` is present when the
 * draft's entry point named a project (null: Unscoped): only a preset of that project is applied then. `pinned` is present
 * when the entry point chose the pin itself (New pinned session): that choice wins over the preset's.
 */
export interface PresetToOpen {
  id: string;
  project?: string | null;
  pinned?: boolean;
}

/** The draft fields a preset sets; a structural copy of the composer's Controls so this module stays standalone. */
export interface PresetDraft extends PresetBefore {
  projectId: string | null;
  purpose?: string;
  teaches?: string;
  presetToOpen?: PresetToOpen;
  folderId?: string | null;
  machine?: string | null;
  startBranch?: string;
  tags?: string[];
  sessionPreset?: string;
  presetBefore?: PresetBefore;
}

const BEFORE_KEYS = ['agent', 'model', 'effort', 'fast', 'projectAgent', 'projectRole', 'modelChosen', 'smart', 'pinned', 'pinEdited'] as const;

function beforeOf(draft: PresetDraft): PresetBefore {
  const out: Record<string, unknown> = {};
  for (const key of BEFORE_KEYS) if (draft[key] !== undefined) out[key] = draft[key];
  return out as unknown as PresetBefore;
}

/** The draft with only the preset's own marks taken off, nothing restored. */
export function withoutPresetFields<T extends PresetDraft>(draft: T): T {
  const { sessionPreset: _s, presetBefore: _b, startBranch: _sb, tags: _t, presetToOpen: _o, ...rest } = draft;
  return rest as T;
}

/** The draft with a preset applied: what it held before is kept once, so a second preset still clears to it. */
export function applySessionPreset<T extends PresetDraft>(draft: T, preset: SessionPreset): T {
  const before = draft.presetBefore ?? beforeOf(draft);
  const { modelChosen: _m, smart: _s, projectRole: _r, pinEdited: _e, ...rest } = withoutPresetFields(draft);
  const where = preset.projectId === null ? { projectId: null, folderId: null } : { projectId: preset.projectId, ...(preset.folderId ? { folderId: preset.folderId } : {}), startBranch: preset.startBranch };
  return { ...rest, ...where, agent: preset.agent, model: preset.model, effort: preset.effort, fast: preset.fast, projectAgent: preset.projectAgent, pinned: preset.pinned, tags: [...preset.tags], sessionPreset: preset.id, presetBefore: before } as T;
}

/**
 * Which session preset a draft opens with: the one it was opened to look for (`presetToOpen`), when it still exists,
 * belongs to the project the draft was opened for (if its entry point named one), and the draft is a regular one (not
 * teaching an agent, not Set up this computer's) holding no preset yet. Otherwise none, and nothing is put in its place.
 */
export function openingPreset(draft: PresetDraft, presets: readonly SessionPreset[]): SessionPreset | null {
  const wanted = draft.presetToOpen;
  if (!wanted || draft.sessionPreset || draft.teaches || draft.purpose) return null;
  const preset = presets.find((p) => p.id === wanted.id);
  if (!preset) return null;
  if ('project' in wanted && wanted.project !== preset.projectId) return null;
  return preset;
}

/**
 * The draft once the presets have been read: the preset it opens with applied (`applySessionPreset`, so Clear preset
 * puts back the draft's own choices), and the mark taken off either way. The same draft while they are unread, or
 * when it was not opened to look for one.
 */
export function openedDraft<T extends PresetDraft>(draft: T, presets: readonly SessionPreset[] | null): T {
  if (!draft.presetToOpen || !presets) return draft;
  const preset = openingPreset(draft, presets);
  const { presetToOpen: wanted, ...plain } = draft;
  if (!preset) return plain as T;
  const applied = applySessionPreset(plain as T, preset);
  // An entry point that chose the pin (New pinned session) keeps it: the preset was not picked here, the pin was.
  return wanted.pinned === undefined ? applied : { ...applied, pinned: wanted.pinned };
}

/** The draft as it was before its preset (its text, attachments and mode are not in the draft and stay). */
export function clearSessionPreset<T extends PresetDraft>(draft: T): T {
  if (!draft.sessionPreset && !draft.presetBefore) return draft;
  const before = draft.presetBefore;
  const rest = withoutPresetFields(draft);
  if (!before) return rest;
  const cleared = { ...rest } as Record<string, unknown>;
  for (const key of BEFORE_KEYS) delete cleared[key];
  return { ...cleared, ...before } as T;
}

/**
 * The draft after its controls were changed by hand. A change of project, folder or computer clears the preset and its
 * branch; a change of agent or model leaves the agent chosen and drops the preset's branch and tags (its pin as it was
 * before); anything else (the mode, the pin) keeps the preset.
 */
export function reconcilePreset<T extends PresetDraft>(before: T, next: T): T {
  if (!before.sessionPreset) return next;
  const moved = next.projectId !== before.projectId || (next.folderId ?? null) !== (before.folderId ?? null) || (next.machine ?? null) !== (before.machine ?? null);
  if (moved) return withoutPresetFields(next);
  const runner = next.agent !== before.agent || next.model !== before.model || (next.effort ?? '') !== (before.effort ?? '') || Boolean(next.fast) !== Boolean(before.fast) || (next.projectAgent ?? null) !== (before.projectAgent ?? null) || Boolean(next.smart) !== Boolean(before.smart);
  if (!runner) return next;
  const pin = next.pinEdited ? {} : { pinned: before.presetBefore?.pinned, pinEdited: before.presetBefore?.pinEdited };
  const plain = withoutPresetFields(next) as Record<string, unknown>;
  for (const [key, value] of Object.entries(pin)) {
    if (value === undefined) delete plain[key];
    else plain[key] = value;
  }
  return plain as T;
}

/** Why a draft's preset cannot start as it is, or null. */
export function presetStartProblem(draft: PresetDraft, presets: readonly SessionPreset[] | null, agentMissing: boolean): string | null {
  if (!draft.sessionPreset) return null;
  const preset = presets?.find((p) => p.id === draft.sessionPreset);
  if (presets && !preset) return 'The session preset applied to this draft was deleted. Clear preset or choose another before starting.';
  if (agentMissing) return `The agent saved in ${preset?.name ?? 'this preset'} is not available in this project. Edit the preset or clear it before starting.`;
  return null;
}
