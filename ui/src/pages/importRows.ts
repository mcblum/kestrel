import type { ClaudeChatListed, ClaudeProjectListed } from '@kestrel/server/claude-ai-export';
import { CLAUDE_AI_ORIGIN } from '@kestrel/server/claude-ai-export';
import type { FoundSession } from '@kestrel/server/import-runs';
import { notContinued } from '@kestrel/server/imported-sessions';
import { IMPORT_NO_PROJECT } from '@kestrel/server/routes';
import type { Agent, ImportedFrom, SessionView } from '@kestrel/server/model';
import { matchesText, type ReviewWithin } from '@kestrel/server/review-filter';
import { activityAt } from '@kestrel/server/session-order';
import type { ImportSelection } from '../importPlan.ts';

export type ImportListRow = {
  key: string;
  title: string;
  agent: Agent;
  origin: ImportedFrom['origin'];
  projectId: string | null;
  folder: string | null;
  branch?: string;
  starred: boolean;
  at: number;
} & (
  | { kind: 'found'; source: FoundSession }
  | { kind: 'imported'; sessionId: string; archived: boolean }
  /** A chat of the claude.ai export picked on the page: no project, no folder. */
  | { kind: 'chat'; chat: ClaudeChatListed }
  /** A Claude Project of that export: listed in a group of its own. */
  | { kind: 'claude-project'; project: ClaudeProjectListed }
);

export type ProjectNames = ReadonlyMap<string, string>;
export type ImportTab = 'found' | 'imported';

const DAY = 86_400_000;
const WITHIN_MS = { hour: DAY / 24, day: DAY, week: 7 * DAY, month: 30 * DAY };
/** The project filter's value for the sessions of no project, the route's too (`#/import/imported/project/none`). */
export const WITHOUT_PROJECT = IMPORT_NO_PROJECT;

export const foundRow = (source: FoundSession): ImportListRow => ({
  ...source,
  kind: 'found',
  key: `${source.agent}:${source.id}`,
  projectId: source.place.kind === 'project' ? source.place.projectId : null,
  starred: source.starred === true,
  at: source.updatedAt,
  source,
});

export function importedRow(session: SessionView, archived = false): ImportListRow[] {
  const source = session.importedFrom;
  if (!source) return [];
  return [{
    kind: 'imported', key: session.id, sessionId: session.id, archived, title: session.title, agent: session.agent,
    origin: source.origin, branch: source.branch, projectId: session.startedIn, folder: source.folder ?? null, starred: source.starred === true,
    at: activityAt(session),
  }];
}

/**
 * The Imported tab: every imported session not carried on yet, in a project or not, newest first, each with its
 * project (`notContinued`). The sidebar's IMPORTED holds only those of them with no project (`inImported`).
 */
export function importedListRows(sessions: readonly SessionView[], archived: readonly SessionView[]): ImportListRow[] {
  const archivedIds = new Set(archived.map((session) => session.id));
  return notContinued([...sessions, ...archived]).flatMap((session) => importedRow(session, archivedIds.has(session.id)));
}

/** A chat of the export, as the Found tab lists it: under "No folder", agent Claude Code, origin Claude. */
export const chatRow = (chat: ClaudeChatListed): ImportListRow => ({
  kind: 'chat', key: `claude-chat:${chat.id}`, title: chat.title, agent: 'claude', origin: CLAUDE_AI_ORIGIN,
  projectId: null, folder: null, starred: false, at: chat.updatedAt, chat,
});

/** A Claude Project of the export, in its own group. It is always offered: importing it again adds only what is new. */
export const claudeProjectRow = (project: ClaudeProjectListed): ImportListRow => ({
  kind: 'claude-project', key: `claude-project:${project.id}`, title: project.name, agent: 'claude', origin: CLAUDE_AI_ORIGIN,
  projectId: null, folder: null, starred: false, at: project.updatedAt, project,
});

const alreadyImported = (row: ImportListRow): boolean =>
  row.kind === 'found' ? row.source.importedAs !== null : row.kind === 'chat' && row.chat.importedAs !== null;

/** Remove previously imported sources before deriving filters, groups, and selection. */
export function foundListing(rows: readonly ImportListRow[]) {
  const listed = rows.filter((row) => !alreadyImported(row));
  return { rows: listed, alreadyImported: rows.length - listed.length };
}

export const canPick = (row: ImportListRow): boolean => !alreadyImported(row) && !(row.kind === 'imported' && row.archived);

/** Selection is measured across the filtered rows, including rows hidden by the group's view. */
export function importSelectionOf(rows: readonly ImportListRow[], picked: ReadonlySet<string>) {
  const keys: string[] = [];
  const chosen: ImportListRow[] = [];
  for (const row of rows) {
    if (!canPick(row)) continue;
    keys.push(row.key);
    if (picked.has(row.key)) chosen.push(row);
  }
  const state = chosen.length === 0 ? 'none' : chosen.length === keys.length ? 'all' : 'some';
  return { keys, chosen, state } as const;
}

/** What Import (or a group's "Add project and import") sends on: the found sessions, chats and Claude Projects of the rows that can be picked. */
export function importSelectionFrom(rows: readonly ImportListRow[], exportPaths: readonly string[], repositoryPath?: string): ImportSelection {
  const picked = rows.filter(canPick);
  const sessions = picked.flatMap((row) => row.kind === 'found' ? [row.source] : []);
  const chats = picked.flatMap((row) => row.kind === 'chat' ? [row.chat] : []);
  const projects = picked.flatMap((row) => row.kind === 'claude-project' ? [row.project] : []);
  return { sessions, repositoryPath, ...(chats.length || projects.length ? { claude: { paths: exportPaths, chats, projects } } : {}) };
}

export function updateImportSelection(picked: ReadonlySet<string>, keys: readonly string[], checked: boolean): ReadonlySet<string> {
  const next = new Set(picked);
  for (const key of keys) checked ? next.add(key) : next.delete(key);
  return next;
}

export interface ImportFilters {
  text: string;
  agent: string;
  origin: string;
  project: string;
  within: ReviewWithin;
  starred: string;
}

export const NO_FILTERS: ImportFilters = { text: '', agent: '', origin: '', project: '', within: 'any', starred: '' };

export function filterImportRows(rows: readonly ImportListRow[], filters: ImportFilters, names: ProjectNames, now: number): ImportListRow[] {
  const query = filters.text.trim();
  const since = filters.within === 'any' ? -Infinity : now - WITHIN_MS[filters.within];
  return rows.filter((row) =>
    (!filters.agent || row.agent === filters.agent) &&
    (!filters.origin || row.origin === filters.origin) &&
    (!filters.project || (row.projectId ?? WITHOUT_PROJECT) === filters.project) &&
    (!filters.starred || row.starred === (filters.starred === 'starred')) &&
    row.at >= since &&
    (!query || matchesText([row.title, row.origin, row.folder, row.branch, names.get(row.projectId ?? '')].join(' '), query)),
  );
}

export interface ImportGroup {
  key: string;
  title: string;
  tier: number;
  repository?: string;
  rows: ImportListRow[];
}

export type ImportGroupView = { folded?: boolean; expanded?: boolean };
const PREVIEW_ROWS = 5;

/** Search reveals every match without changing the group's saved view. */
export function importGroupPresentation(rows: readonly ImportListRow[], view: ImportGroupView | undefined, searching: boolean) {
  const open = searching || !view?.folded;
  const expanded = searching || view?.expanded === true;
  const remaining = rows.length - PREVIEW_ROWS;
  const moreLabel = open && !searching && remaining > 0 ? expanded ? 'Show fewer' : `Show ${remaining} more` : null;
  return { open, expanded, rows: !open ? [] : expanded || remaining <= 0 ? rows : rows.slice(0, PREVIEW_ROWS), moreLabel };
}

/** The group the Claude Projects of a picked export are listed in, after every other. */
export const CLAUDE_PROJECTS_GROUP = 'Claude Projects';

export function groupFound(rows: readonly ImportListRow[], names: ProjectNames): ImportGroup[] {
  const groups = new Map<string, ImportGroup>();
  const add = (key: string, make: () => Omit<ImportGroup, 'rows'>, row: ImportListRow) => {
    const group = groups.get(key) ?? { ...make(), rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  };
  for (const row of rows) {
    if (row.kind === 'chat') add('no-folder', () => ({ key: 'no-folder', title: 'No folder', tier: 2 }), row);
    if (row.kind === 'claude-project') add('claude-projects', () => ({ key: 'claude-projects', title: CLAUDE_PROJECTS_GROUP, tier: 3 }), row);
    if (row.kind !== 'found') continue;
    const place = row.source.place;
    const repository = place.kind === 'repository' ? place.path : undefined;
    const folder = repository ?? row.folder;
    const tier = row.projectId ? 0 : folder ? 1 : 2;
    const key = row.projectId ? `project:${row.projectId}` : folder ? `${place.kind}:${folder}` : 'no-folder';
    const title = row.projectId ? names.get(row.projectId) ?? 'Project' : folder ?? 'No folder';
    add(key, () => ({ key, title, tier, repository }), row);
  }
  // Within a group, newest first, whichever kind a row is.
  return [...groups.values()].sort((a, b) => a.tier - b.tier).map((g) => ({ ...g, rows: [...g.rows].sort((a, b) => b.at - a.at) }));
}
