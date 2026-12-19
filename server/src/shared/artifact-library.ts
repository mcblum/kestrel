// The Artifacts library (docs/designs/kestrel-artifacts.md, section 10; "As built (step 2)"): what one row of the page
// says, worked out once on the server so every view of it (the Artifacts page, a project's and a factory's Artifacts tab)
// says the same, and the page's filters. Pure, and browser-safe: the window imports the shapes and the filter.
import {
  artifactKind,
  artifactName,
  artifactNameKey,
  currentVersion,
  isRemoved,
  isRunnable,
  keptVersions,
  kindLabel,
  removedAt,
  scopeKey,
  versionNumber,
  ARTIFACT_REMOVED_KEPT_MS,
  type ArtifactKind,
  type ArtifactMaker,
  type ArtifactRecord,
} from '@kestrel/agent-contract/shared/artifacts';

/** Where an artifact belongs, as a row and the Add file page name it. */
export interface ArtifactScopeChoice {
  /** `scopeKey`: `project:<account project id>`, `factory:<id>` or `account`. */
  key: string;
  kind: 'project' | 'factory' | 'account';
  /** The project's or factory's name, or "Account". */
  name: string;
  /** The project's id on this computer, when it is a project here: a project's Artifacts tab lists by it. */
  projectId?: string;
  /** The factory's id: a factory's Artifacts tab lists by it. */
  factoryId?: string;
}

/** One artifact as the library lists it. Never its bytes, a key or a hash. */
export interface ArtifactRow {
  id: string;
  name: string;
  kind: ArtifactKind;
  /** "Markdown", "Code": the kind in words, the Kind filter's choice. */
  kindLabel: string;
  /** The current version's size. */
  size: number;
  /** The current version, by number ("Version 3") and id. */
  version: number;
  versionId: string;
  /** When the current version was made. */
  at: number;
  /** Who made the current version, short: "You", "Codex", "Release checks · verify", "kestrel artifacts". */
  by: string;
  /** The Made by filter's group: "You", the agent, "Runs", "kestrel artifacts". */
  madeBy: string;
  scope: ArtifactScopeChoice;
  runnable: boolean;
  /** A held artifact's version waiting for the user, by number and id. */
  awaiting: { version: number; id: string } | null;
  /** The one quiet line when something is unusual (kept off, not synced, downloads when opened, a twin name), or null. */
  note: string | null;
  /** When it was removed, or null; a removed one is listed under Removed until it is purged. */
  removedAt: number | null;
}

/** The agents by the names a row uses. */
const AGENT_NAMES: Record<string, string> = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' };
export const agentName = (agent: string): string => AGENT_NAMES[agent] ?? (agent ? agent[0]!.toUpperCase() + agent.slice(1) : 'Agent');

/** Who made a version, as the library's column says it (shorter than `makerLine`: the title is the session's own row). */
export function shortMaker(by: ArtifactMaker): string {
  if (by.kind === 'user') return 'You';
  if (by.kind === 'session') return agentName(by.agent);
  if (by.kind === 'command') return 'kestrel artifacts';
  return `${by.title || `Run ${by.run.slice(0, 8)}`} · ${by.stage}`;
}

/** The Made by filter's group for a maker. */
export function makerGroup(by: ArtifactMaker): string {
  if (by.kind === 'user') return 'You';
  if (by.kind === 'session') return agentName(by.agent);
  if (by.kind === 'command') return 'kestrel artifacts';
  return 'Runs';
}

/** What a row needs to know beyond the record: where it belongs in words, where it stands here, whether it is held. */
export interface ArtifactRowFacts {
  scope: ArtifactScopeChoice;
  /** `artifactPlaceLine`'s line, or null. */
  placeLine: string | null;
  awaiting: { version: number; id: string } | null;
  /** Another artifact that is not removed has this name in the same scope (two saved apart on two computers). */
  twin: boolean;
}

export const TWIN_LINE = 'Another artifact here has this name · Rename one to tell them apart';
export const awaitingLine = (version: number): string => `Version ${version} awaits your approval`;

/** A row, or null for an artifact with no version kept (purged: nothing is left to list or restore). */
export function artifactRowOf(record: ArtifactRecord, facts: ArtifactRowFacts): ArtifactRow | null {
  const current = currentVersion(record);
  if (!current || keptVersions(record).length === 0) return null;
  const name = artifactName(record);
  const kind = artifactKind(name, current.mediaType);
  const removed = isRemoved(record);
  return {
    id: record.id,
    name,
    kind,
    kindLabel: kindLabel(kind),
    size: current.size,
    version: versionNumber(record, current.id),
    versionId: current.id,
    at: current.at,
    by: shortMaker(current.by),
    madeBy: makerGroup(current.by),
    scope: facts.scope,
    runnable: isRunnable(record),
    awaiting: removed ? null : facts.awaiting,
    note: removed ? null : facts.placeLine ?? (facts.twin ? TWIN_LINE : null),
    removedAt: removedAt(record),
  };
}

/** The ids of artifacts that share a name with another one in the same scope, neither removed. */
export function twinIds(records: readonly ArtifactRecord[]): Set<string> {
  const seen = new Map<string, string[]>();
  for (const r of records) {
    if (isRemoved(r) || !keptVersions(r).length) continue;
    const key = `${scopeKey(r.scope)}|${artifactNameKey(artifactName(r))}`;
    seen.set(key, [...(seen.get(key) ?? []), r.id]);
  }
  return new Set([...seen.values()].filter((ids) => ids.length > 1).flat());
}

/** "Deleted in 12 days": how long a removed artifact is still kept (section 9). */
export function keptForLine(removed: number, now: number): string {
  const left = Math.max(0, removed + ARTIFACT_REMOVED_KEPT_MS - now);
  const days = Math.ceil(left / (24 * 60 * 60 * 1000));
  return days <= 1 ? 'Deleted within a day' : `Deleted in ${days} days`;
}

/** What the library route answers: every row this computer lists, and where a file may be added. */
export interface ArtifactLibrary {
  artifacts: ArtifactRow[];
  /** Where the user may add a file: the projects, the factories while Factories is on, the account. */
  scopes: ArtifactScopeChoice[];
}

// ---- the page's filters ---------------------------------------------------------------------------------------------

/** The library's toolbar (section 10): search, and scope, kind and who made it. Empty means any. */
export interface ArtifactFilters {
  text: string;
  scope: string;
  kind: string;
  by: string;
}

export const NO_ARTIFACT_FILTERS: ArtifactFilters = { text: '', scope: '', kind: '', by: '' };

export const isFilteringArtifacts = (f: ArtifactFilters): boolean => !!(f.text.trim() || f.scope || f.kind || f.by);

/** Filters read back from where they were kept, anything else dropped. */
export function asArtifactFilters(raw: unknown): ArtifactFilters {
  const v = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const s = (x: unknown) => (typeof x === 'string' && x.length <= 200 ? x : '');
  return { text: s(v.text), scope: s(v.scope), kind: s(v.kind), by: s(v.by) };
}

/** Forgiving search: every word somewhere in the name, the kind, where it belongs or who made it. */
export function matchesArtifact(row: ArtifactRow, f: ArtifactFilters): boolean {
  if (f.scope && row.scope.key !== f.scope) return false;
  if (f.kind && row.kindLabel !== f.kind) return false;
  if (f.by && row.madeBy !== f.by) return false;
  const words = f.text.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = `${row.name} ${row.kindLabel} ${row.scope.name} ${row.by}`.toLowerCase();
  return words.every((w) => hay.includes(w));
}

/** The rows of one list: All (not removed) or Removed, optionally one owner's, filtered, the newest first. */
export function libraryRows(rows: readonly ArtifactRow[], list: 'all' | 'removed', filters: ArtifactFilters, owner?: { projectId?: string; factoryId?: string }): ArtifactRow[] {
  return rows
    .filter((r) => (list === 'removed') === (r.removedAt !== null))
    .filter((r) => !owner || (owner.projectId ? r.scope.projectId === owner.projectId : owner.factoryId ? r.scope.factoryId === owner.factoryId : true))
    .filter((r) => matchesArtifact(r, filters))
    .sort((a, b) => (list === 'removed' ? (b.removedAt ?? 0) - (a.removedAt ?? 0) : b.at - a.at) || (a.name < b.name ? -1 : 1));
}

/** The choices a filter offers: only what the rows have. */
export function filterChoices(rows: readonly ArtifactRow[]): { scopes: ArtifactScopeChoice[]; kinds: string[]; makers: string[] } {
  const scopes = new Map<string, ArtifactScopeChoice>();
  for (const r of rows) scopes.set(r.scope.key, r.scope);
  return {
    scopes: [...scopes.values()].sort((a, b) => a.name.localeCompare(b.name)),
    kinds: [...new Set(rows.map((r) => r.kindLabel))].sort(),
    makers: [...new Set(rows.map((r) => r.madeBy))].sort((a, b) => (a === 'You' ? -1 : b === 'You' ? 1 : a.localeCompare(b))),
  };
}

/** "Release engineering · Factory", as the Add file page's Save to lists a scope. */
export const scopeChoiceLabel = (s: ArtifactScopeChoice): string => (s.kind === 'account' ? s.name : `${s.name} · ${s.kind === 'factory' ? 'Factory' : 'Project'}`);
