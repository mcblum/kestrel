// The Artifacts library (docs/designs/kestrel-artifacts.md, section 10; "As built (step 2)"): what one row of the page
// says, worked out once on the server so every view of it (the Artifacts page, a project's and a factory's Artifacts tab)
// says the same, the page's filters and its folders. Pure, and browser-safe: the window imports the shapes, the filter and
// the folder model.
import {
  artifactKind,
  artifactName,
  artifactNameKey,
  currentVersion,
  expiresAt,
  isRemoved,
  isRunnable,
  keptVersions,
  kindLabel,
  removedAt,
  scopeKey,
  versionNumber,
  ARTIFACT_NAME_MAX,
  ARTIFACT_REMOVED_KEPT_MS,
  type ArtifactKind,
  type ArtifactMaker,
  type ArtifactRecord,
} from '@kestrel/agent-contract/artifacts';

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
  /** "Markdown", "JSON", "CSV": the file type in words (`fileTypeLabel`), the File type filter's choice. */
  kindLabel: string;
  /** The current version's size. */
  size: number;
  /** The current version, by number ("Version 3") and id. */
  version: number;
  versionId: string;
  /** When the current version was made. */
  at: number;
  /** When the artifact was first made. */
  createdAt: number;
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
  /** When it moves to Removed by itself (ms since the epoch), or null: never. */
  expires: number | null;
  /**
   * How its thumbnail may be drawn from the copy on this computer (`artifactPreviewKind`), or null for the kind's icon:
   * not on this computer, too large to read for a thumbnail, or a kind with no picture (an archive, a binary file).
   */
  preview?: ArtifactPreviewKind | null;
}

/** A thumbnail's source: a few lines of text, a picture, a PDF's first page. */
export type ArtifactPreviewKind = 'text' | 'image' | 'pdf';

/** The largest current version read for a thumbnail, by kind: past it, the kind's icon. */
export const ARTIFACT_PREVIEW_MAX_BYTES: Record<ArtifactPreviewKind, number> = { text: 2 * 1024 * 1024, image: 8 * 1024 * 1024, pdf: 16 * 1024 * 1024 };

/**
 * How a version's thumbnail may be drawn: only from bytes on this computer (a thumbnail never downloads), only under the
 * kind's bound, and HTML as its text (a thumbnail never renders a page).
 */
export function artifactPreviewKind(kind: ArtifactKind, size: number, here: boolean): ArtifactPreviewKind | null {
  if (!here) return null;
  const preview: ArtifactPreviewKind | null = kind === 'image' || kind === 'svg' ? 'image' : kind === 'pdf' ? 'pdf' : kind === 'markdown' || kind === 'code' || kind === 'text' || kind === 'html' ? 'text' : null;
  return preview && size <= ARTIFACT_PREVIEW_MAX_BYTES[preview] ? preview : null;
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
  /** The current version's bytes are on this computer (a thumbnail is drawn only from them). */
  here?: boolean;
}

export const TWIN_LINE = 'Another artifact here has this name · Rename one to tell them apart';
export const awaitingLine = (version: number): string => `Version ${version} awaits your approval`;

/** The kinds that hold many file types, told apart by the name's ending. */
const MIXED_KINDS: ReadonlySet<ArtifactKind> = new Set(['code', 'text', 'file']);
/** An ending that reads as a file type; anything else ("report.2026-12-01") is only part of the name. */
const FILE_TYPE = /\.([a-z][a-z0-9]{0,7})$/i;
/** Endings that are one type under several names, or that read better as a word. */
const FILE_TYPE_NAMES: Record<string, string> = { txt: 'Text', yml: 'YAML', bash: 'Shell', sh: 'Shell', zsh: 'Shell', py: 'Python', js: 'JavaScript', mjs: 'JavaScript', jsx: 'JavaScript', ts: 'TypeScript', tsx: 'TypeScript', rb: 'Ruby', go: 'Go', rs: 'Rust', diff: 'Diff', patch: 'Diff', log: 'Log' };

/** The file type a row says and the filter offers: the kind in words, or the ending where a kind holds many ("JSON", "CSV"). */
export function fileTypeLabel(name: string, kind: ArtifactKind): string {
  const ending = MIXED_KINDS.has(kind) ? FILE_TYPE.exec(artifactBaseName(name))?.[1]?.toLowerCase() : undefined;
  if (!ending) return kindLabel(kind);
  return Object.hasOwn(FILE_TYPE_NAMES, ending) ? FILE_TYPE_NAMES[ending]! : ending.toUpperCase();
}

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
    kindLabel: fileTypeLabel(name, kind),
    size: current.size,
    version: versionNumber(record, current.id),
    versionId: current.id,
    at: current.at,
    createdAt: record.createdAt,
    by: shortMaker(current.by),
    madeBy: makerGroup(current.by),
    scope: facts.scope,
    runnable: isRunnable(record),
    awaiting: removed ? null : facts.awaiting,
    note: removed ? null : facts.placeLine ?? (facts.twin ? TWIN_LINE : null),
    removedAt: removedAt(record),
    expires: expiresAt(record),
    preview: artifactPreviewKind(kind, current.size, facts.here ?? false),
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
  /** The folders the user made by hand, which stay with nothing in them (`MadeArtifactFolder`). */
  folders?: MadeArtifactFolder[];
}

// ---- the page's filters ---------------------------------------------------------------------------------------------

/** The library's toolbar (section 10): search, and scope, file type and who made it. Empty means any. */
export interface ArtifactFilters {
  text: string;
  scope: string;
  /** A row's file type (`fileTypeLabel`), or one of `WHOLE_KINDS`' values. */
  type: string;
  by: string;
}

export const NO_ARTIFACT_FILTERS: ArtifactFilters = { text: '', scope: '', type: '', by: '' };

/**
 * Before 2026-12-27 the filter chose a kind and was kept as `kind`. Three kinds have been many file types since, two of
 * them under names that are also a type's (Text, File), so an old choice of one is read as the whole kind, apart from any
 * type. It is offered only while it is the one chosen.
 */
const WHOLE_KINDS: Readonly<Record<string, { value: string; kind: ArtifactKind; label: string }>> = {
  Code: { value: 'kind:code', kind: 'code', label: 'All code' },
  Text: { value: 'kind:text', kind: 'text', label: 'All text' },
  File: { value: 'kind:file', kind: 'file', label: 'All other files' },
};
const wholeKind = (type: string) => Object.values(WHOLE_KINDS).find(({ value }) => value === type);

/** The File type menu's choices for the types there are, and the whole kind chosen before, while it is. */
export function fileTypeChoices(types: readonly string[], chosen: string): { value: string; label: string }[] {
  const whole = wholeKind(chosen);
  return [...(whole ? [{ value: whole.value, label: whole.label }] : []), ...types.map((type) => ({ value: type, label: type }))];
}

export const isFilteringArtifacts = (f: ArtifactFilters): boolean => !!(f.text.trim() || f.scope || f.type || f.by);

/** Filters read back from where they were kept, anything else dropped. */
export function asArtifactFilters(raw: unknown): ArtifactFilters {
  const v = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const s = (x: unknown) => (typeof x === 'string' && x.length <= 200 ? x : '');
  const kind = s(v.kind);
  return { text: s(v.text), scope: s(v.scope), type: s(v.type) || (Object.hasOwn(WHOLE_KINDS, kind) ? WHOLE_KINDS[kind]!.value : kind), by: s(v.by) };
}

/** Forgiving search: every word somewhere in the name, the file type or kind, where it belongs or who made it. */
export function matchesArtifact(row: ArtifactRow, f: ArtifactFilters): boolean {
  if (f.scope && row.scope.key !== f.scope) return false;
  const whole = wholeKind(f.type);
  if (whole ? row.kind !== whole.kind : f.type && row.kindLabel !== f.type) return false;
  if (f.by && row.madeBy !== f.by) return false;
  const words = f.text.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = `${row.name} ${row.kindLabel} ${kindLabel(row.kind)} ${row.scope.name} ${row.by}`.toLowerCase();
  return words.every((w) => hay.includes(w));
}

// ---- the page's order -----------------------------------------------------------------------------------------------

/** What the files are ordered by; `removed` is only Removed's. */
export type ArtifactSortBy = 'updated' | 'created' | 'removed' | 'name' | 'size';
export interface ArtifactSort {
  by: ArtifactSortBy;
  descending: boolean;
}

const SORT_LABELS: readonly { sort: ArtifactSort; label: string }[] = [
  { sort: { by: 'removed', descending: true }, label: 'Removed · newest first' },
  { sort: { by: 'removed', descending: false }, label: 'Removed · oldest first' },
  { sort: { by: 'updated', descending: true }, label: 'Updated · newest first' },
  { sort: { by: 'updated', descending: false }, label: 'Updated · oldest first' },
  { sort: { by: 'created', descending: true }, label: 'Created · newest first' },
  { sort: { by: 'created', descending: false }, label: 'Created · oldest first' },
  { sort: { by: 'name', descending: false }, label: 'Name · A to Z' },
  { sort: { by: 'name', descending: true }, label: 'Name · Z to A' },
  { sort: { by: 'size', descending: true }, label: 'Size · largest first' },
  { sort: { by: 'size', descending: false }, label: 'Size · smallest first' },
];

export interface ArtifactSortChoice {
  /** What is kept, and the menu's value: `updated-desc`. */
  value: string;
  label: string;
  sort: ArtifactSort;
}

/** The orders a list offers, its own first: newest updated for All, newest removed for Removed. */
export const artifactSorts = (list: 'all' | 'removed'): readonly ArtifactSortChoice[] =>
  SORT_LABELS.filter(({ sort }) => list === 'removed' || sort.by !== 'removed').map(({ sort, label }) => ({ value: `${sort.by}-${sort.descending ? 'desc' : 'asc'}`, label, sort }));

/** The order kept for a list, or the list's own when none is, or it is one the list does not have. */
export function artifactSortFrom(list: 'all' | 'removed', kept: string): ArtifactSortChoice {
  const sorts = artifactSorts(list);
  return sorts.find((s) => s.value === kept) ?? sorts[0]!;
}

const byName = (a: ArtifactRow, b: ArtifactRow): number =>
  artifactBaseName(a.name).localeCompare(artifactBaseName(b.name), undefined, { numeric: true, sensitivity: 'base' }) || a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1);

const SORT_VALUE: Record<Exclude<ArtifactSortBy, 'name'>, (row: ArtifactRow) => number> = {
  updated: (r) => r.at,
  created: (r) => r.createdAt,
  removed: (r) => r.removedAt ?? 0,
  size: (r) => r.size,
};

/** Two files in an order; the same time or size is settled by name, A to Z either way. */
export function compareArtifacts(a: ArtifactRow, b: ArtifactRow, { by, descending }: ArtifactSort): number {
  const sign = descending ? -1 : 1;
  if (by === 'name') return sign * byName(a, b);
  const value = SORT_VALUE[by];
  return sign * (value(a) - value(b)) || byName(a, b);
}

/** The rows of one list: All (not removed) or Removed, optionally one owner's, filtered, in the order asked for or the list's own. */
export function libraryRows(rows: readonly ArtifactRow[], list: 'all' | 'removed', filters: ArtifactFilters, owner?: { projectId?: string; factoryId?: string }, sort: ArtifactSort = artifactSorts(list)[0]!.sort): ArtifactRow[] {
  return rows
    .filter((r) => (list === 'removed') === (r.removedAt !== null))
    .filter((r) => !owner || (owner.projectId ? r.scope.projectId === owner.projectId : owner.factoryId ? r.scope.factoryId === owner.factoryId : true))
    .filter((r) => matchesArtifact(r, filters))
    .sort((a, b) => compareArtifacts(a, b, sort));
}

/** The choices a filter offers: only what the rows have, and the owners of folders made by hand (one may hold nothing else). */
export function filterChoices(rows: readonly ArtifactRow[], made: readonly MadeArtifactFolder[] = []): { scopes: ArtifactScopeChoice[]; types: string[]; makers: string[] } {
  const scopes = new Map<string, ArtifactScopeChoice>();
  for (const { scope } of [...made, ...rows]) scopes.set(scope.key, scope);
  return {
    scopes: [...scopes.values()].sort((a, b) => a.name.localeCompare(b.name)),
    types: [...new Set(rows.map((r) => r.kindLabel))].sort(),
    makers: [...new Set(rows.map((r) => r.madeBy))].sort((a, b) => (a === 'You' ? -1 : b === 'You' ? 1 : a.localeCompare(b))),
  };
}

/** "Release engineering · Factory", as the Add file page's Save to lists a scope. */
export const scopeChoiceLabel = (s: ArtifactScopeChoice): string => (s.kind === 'account' ? s.name : `${s.name} · ${s.kind === 'factory' ? 'Factory' : 'Project'}`);

// ---- folders (Additions after approval, 2026-12-22) -----------------------------------------------------------------
//
// A folder is a `/` prefix of artifact names, so saving or renaming to `Findings/report.md` makes it and the last file
// leaving it ends it. One the user made by hand (New folder) is also kept as such, so it stays with nothing in it until
// the user removes it (Matt, 2026-12-22). The library shows one file tree: a folder is its
// path, whoever owns the files in it (two owners' Reports are one Reports folder; the owner is the row's, and the
// scope filter narrows to one). Corrected by Matt on 2026-12-22: "It's just a file tree / list of folders."

/** Where the listing is: the root (`null`: the files in no folder), or one folder by its path. */
export type ArtifactFolderPlace = { path: string } | null;

/** The last part of a name: the file, shown in a row whose folder is the breadcrumb or the rail. */
export const artifactBaseName = (name: string): string => name.split('/').pop() || name;
/** The folders before the file, `Findings/December`, or '' for a loose file. */
export const artifactFolderOf = (name: string): string => name.split('/').slice(0, -1).join('/');

/** A folder as the rail and the listing show it. */
export interface ArtifactFolder {
  /** Its path: unique in the tree. */
  key: string;
  /** `Findings/December`. */
  path: string;
  /** `December`. */
  name: string;
  /** 0 for a folder at the root. */
  depth: number;
  /** Files in it and every folder under it. */
  count: number;
}

/** A folder the user made by hand: its path and whose it is. It stays, empty or not, until the user removes it. */
export interface MadeArtifactFolder {
  path: string;
  scope: ArtifactScopeChoice;
}

/** A path and every folder above it, outermost first: `A/b` is `A` and `A/b`. */
export const folderPaths = (path: string): string[] => path.split('/').map((_, i, parts) => parts.slice(0, i + 1).join('/'));
/** The folder a path is in, or '' at the root. */
export const parentFolder = (path: string): string => artifactFolderOf(path);
/** A folder's or file's name joined to the folder it is in ('' is the root). */
export const inFolder = (folder: string, name: string): string => (folder ? `${folder}/${name}` : name);
/** Whether `path` is that folder or a folder under it. */
export const isFolderWithin = (path: string, folder: string): boolean => path === folder || path.startsWith(`${folder}/`);
/** A path moved with the folder it is in or is, `from` becoming `to`; any other path is itself. */
export const movedPath = (path: string, from: string, to: string): string => (isFolderWithin(path, from) ? to + path.slice(from.length) : path);

/** Every folder of these rows, and those made by hand, in tree order, with recursive counts (0: empty). */
export function artifactFolders(rows: readonly ArtifactRow[], made: readonly MadeArtifactFolder[] = []): ArtifactFolder[] {
  const counts = new Map<string, number>();
  for (const { path } of made) for (const p of folderPaths(path)) counts.set(p, 0);
  for (const row of rows) {
    const parts = row.name.split('/').slice(0, -1);
    for (let i = 1; i <= parts.length; i++) {
      const path = parts.slice(0, i).join('/');
      counts.set(path, (counts.get(path) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort(([a], [b]) => comparePaths(a, b))
    .map(([path, count]) => ({ key: path, path, name: path.split('/').pop()!, depth: path.split('/').length - 1, count }));
}

/** Paths in tree order, case-insensitively by part: `A`, `A/b`, `B`. */
function comparePaths(a: string, b: string): number {
  const x = a.split('/');
  const y = b.split('/');
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const c = x[i]!.localeCompare(y[i]!, undefined, { sensitivity: 'base' }) || x[i]!.localeCompare(y[i]!);
    if (c) return c;
  }
  return x.length - y.length;
}

/** Whether a row is directly in a place (the root: in no folder). */
export const isDirectlyIn = (row: ArtifactRow, place: ArtifactFolderPlace): boolean =>
  artifactFolderOf(row.name) === (place?.path ?? '');

/** Whether a row is in a place or any folder under it (the root: anywhere). */
export const isWithin = (row: ArtifactRow, place: ArtifactFolderPlace): boolean =>
  place === null || artifactFolderOf(row.name) === place.path || row.name.startsWith(`${place.path}/`);

/** The folders a place shows as entries, before its files: the root's top folders, a folder's own subfolders. */
export function childFolders(rows: readonly ArtifactRow[], place: ArtifactFolderPlace, made: readonly MadeArtifactFolder[] = []): ArtifactFolder[] {
  const all = artifactFolders(rows, made);
  if (place === null) return all.filter((f) => f.depth === 0);
  const depth = place.path.split('/').length;
  return all.filter((f) => f.depth === depth && f.path.startsWith(`${place.path}/`));
}

/** The place itself when it still holds a file or was made by hand, else its nearest ancestor that does, else the root. */
export function nearestPlace(rows: readonly ArtifactRow[], place: ArtifactFolderPlace, made: readonly MadeArtifactFolder[] = []): ArtifactFolderPlace {
  if (place === null) return null;
  const parts = place.path.split('/');
  for (let n = parts.length; n > 0; n--) {
    const path = parts.slice(0, n).join('/');
    if (rows.some((r) => isWithin(r, { path })) || made.some((m) => isFolderWithin(m.path, path))) return { path };
  }
  return null;
}

// The library as it is once a change is made, drawn at the click while the server makes it (ui/src/artifacts/library.ts).
// Each says the same however often it is applied, so it can be laid over an answer from before or after the change.

/** Whether a scope is one the change is about: every one, or one owner's (its `scopeKey`). */
const isOwners = (scope: ArtifactScopeChoice, owner: string | null) => owner === null || scope.key === owner;

/** A folder renamed: every file under it that is not removed, and the folders made by hand, of one owner or of all. */
export function withFolderRenamed(library: ArtifactLibrary, from: string, to: string, owner: string | null): ArtifactLibrary {
  const folders = (library.folders ?? []).map((f) => (isOwners(f.scope, owner) ? { ...f, path: movedPath(f.path, from, to) } : f));
  return {
    ...library,
    artifacts: library.artifacts.map((r) => (r.removedAt === null && isOwners(r.scope, owner) && r.name.startsWith(`${from}/`) ? { ...r, name: movedPath(r.name, from, to) } : r)),
    folders: folders.filter((f, i) => folders.findIndex((g) => g.path === f.path && g.scope.key === f.scope.key) === i),
  };
}

/** A folder made by hand, there once. */
export function withFolderMade(library: ArtifactLibrary, folder: MadeArtifactFolder): ArtifactLibrary {
  const folders = library.folders ?? [];
  return folders.some((f) => f.path === folder.path && f.scope.key === folder.scope.key) ? library : { ...library, folders: [...folders, folder] };
}

/** An empty folder removed, with the empty folders under it. */
export function withFolderRemoved(library: ArtifactLibrary, path: string, owner: string | null): ArtifactLibrary {
  return { ...library, folders: (library.folders ?? []).filter((f) => !isOwners(f.scope, owner) || !isFolderWithin(f.path, path)) };
}

/** A file renamed. */
export const withArtifactRenamed = (library: ArtifactLibrary, id: string, name: string): ArtifactLibrary => ({ ...library, artifacts: library.artifacts.map((r) => (r.id === id ? { ...r, name } : r)) });

/** A place read back from where it was kept (an older one also carried its owner, now ignored); anything else is the root. */
export function asArtifactFolderPlace(raw: unknown): ArtifactFolderPlace {
  if (!raw || typeof raw !== 'object') return null;
  const { path } = raw as { path?: unknown };
  return typeof path === 'string' && path && path.length <= ARTIFACT_NAME_MAX ? { path } : null;
}

// ---- expiry, as a row says it ---------------------------------------------------------------------------------------

/** Within this long an expiry is close: the row's line is bold and says the time. */
export const EXPIRY_SOON_MS = 48 * 60 * 60 * 1000;

/** "Expires today at 3:00 PM", "Expires tomorrow at 9:00 AM", "Expires Jan 31, 2027"; and whether it is close. */
export function expiryLine(at: number, now: number, timeZone?: string): { text: string; soon: boolean } {
  const zone = timeZone ? { timeZone } : {};
  const day = (t: number) => new Intl.DateTimeFormat('en-CA', { ...zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(t);
  const time = new Intl.DateTimeFormat('en-US', { ...zone, hour: 'numeric', minute: '2-digit' }).format(at);
  if (at <= now) return { text: 'Expired', soon: true };
  const soon = at - now <= EXPIRY_SOON_MS;
  if (day(at) === day(now)) return { text: `Expires today at ${time}`, soon };
  if (day(at) === day(now + 24 * 60 * 60 * 1000)) return { text: `Expires tomorrow at ${time}`, soon };
  const date = new Intl.DateTimeFormat('en-US', { ...zone, month: 'short', day: 'numeric', year: 'numeric' }).format(at);
  return { text: soon ? `Expires ${date} at ${time}` : `Expires ${date}`, soon };
}
