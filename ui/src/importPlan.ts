// The Import page's decisions, pure (docs/designs/import.md, sections 4, 5a and 9a): how the pushed runs
// are kept in the store, what each toast says, and the order an import is carried out in, so a project
// kept off Kestrel Connect is saved as kept off before the first of its sessions is imported. The
// store module (importRuns.ts) carries these out; nothing here reaches the server itself.
import type { ClaudeChatListed, ClaudeProjectListed, ClaudeSelection } from '@kestrel/agent-contract/shared/claude-ai-export';
import { keptOffWith } from '@kestrel/agent-contract/shared/connect';
import { inParts, type SelectionPart } from '@kestrel/server/import-parts';
import type { FoundSession, ImportRun, SessionRef } from '@kestrel/server/import-runs';
import { counted } from '@kestrel/server/toasts';
import type { Project, SessionView } from '@kestrel/agent-contract/model';
import { projectOfSession } from '@kestrel/agent-contract/shared/project-groups';
import { tildePath } from '@kestrel/server/project-search';

/** Sessions with no project, in the kept-off list (shared/connect.ts, `ConnectHeld.keptOff`). */
export const NO_PROJECT_KEY = 'none';

/** What was picked from a claude.ai export: its zips, read again in place, and the chats and Claude Projects selected. */
export interface ClaudePicked {
  paths: readonly string[];
  chats: readonly ClaudeChatListed[];
  projects: readonly ClaudeProjectListed[];
  /** Where each Claude Project goes, by its id: a registered project's id, or null (absent) for a new project. Chosen on the step. */
  into?: Readonly<Record<string, string | null>>;
}

/**
 * What the user chose to import: found sessions, the repository to add as a project first ("Add project and
 * import"), the repositories the step's "Add as a project" switches left on (Matt, 2026-11-29), and what was
 * picked from a claude.ai export.
 */
export interface ImportSelection {
  sessions: readonly FoundSession[];
  repositoryPath?: string;
  /** Repositories that are no project, to be added as projects before the import, so their sessions go into them. Chosen on the step. */
  addRepositories?: readonly string[];
  claude?: ClaudePicked;
}

/** The selection has something to import. */
export const hasAny = (s: ImportSelection): boolean => s.sessions.length > 0 || (s.claude !== undefined && (s.claude.chats.length > 0 || s.claude.projects.length > 0));

/** A git repository that is no project, with the selected sessions whose place it is: the step offers to add it as a project. */
export interface RepositoryChoice {
  path: string;
  /** Its folder's name, which the project would be called. */
  name: string;
  count: number;
}

/** The last part of a path, on any platform. */
const folderName = (path: string): string => path.split(/[/\\]/).filter(Boolean).at(-1) ?? path;

/**
 * The repositories the step asks about, in the order their sessions first appear: every one that is the place of a
 * selected session. None for "Add project and import", which named its repository already.
 */
export function repositoriesToAsk(selection: ImportSelection): RepositoryChoice[] {
  if (selection.repositoryPath) return [];
  const found = new Map<string, RepositoryChoice>();
  for (const session of selection.sessions) {
    if (session.place.kind !== 'repository') continue;
    const path = session.place.path;
    const prior = found.get(path);
    found.set(path, prior ? { ...prior, count: prior.count + 1 } : { path, name: folderName(path), count: 1 });
  }
  return [...found.values()];
}

/** The repositories an import adds as projects before it starts, each once: the group's, then those the step left on. */
export const repositoriesAdded = (selection: ImportSelection): string[] => [...new Set([...(selection.repositoryPath ? [selection.repositoryPath] : []), ...(selection.addRepositories ?? [])])];

/**
 * Whether Import goes through the step first: Kestrel Connect asks what stays off it, a Claude Project is asked where
 * it goes, or a repository that is no project is asked whether to add it (with or without an account).
 */
export const asksFirst = (selection: ImportSelection, asksWhatStaysOff: boolean): boolean => asksWhatStaysOff || (selection.claude?.projects.length ?? 0) > 0 || repositoriesToAsk(selection).length > 0;

/** What the server is sent for the export's part: ids only, and each Project's choice (shared/claude-ai-export.ts, `parseClaudeSelection`). */
export function claudeSelectionOf(picked: ClaudePicked | undefined): ClaudeSelection | undefined {
  if (!picked || (picked.chats.length === 0 && picked.projects.length === 0)) return undefined;
  return { paths: [...picked.paths], chats: picked.chats.map((c) => c.id), projects: picked.projects.map((p) => ({ id: p.id, into: picked.into?.[p.id] ?? null })) };
}

/** What the Import button says: "Import 3 sessions", "Import 2 sessions and 1 Claude Project". */
export function importLabel(sessions: number, projects: number): string {
  if (sessions === 0 && projects === 0) return 'Import sessions';
  const parts = [...(sessions > 0 ? [counted(sessions, 'session')] : []), ...(projects > 0 ? [counted(projects, 'Claude Project')] : [])];
  return `Import ${parts.join(' and ')}`;
}

/** Where a selection goes, as the Kestrel Connect step lists it, with its Keep off Kestrel Connect switch. */
export type DestinationPlace = { kind: 'project'; projectId: string } | { kind: 'repository'; path: string } | { kind: 'none' };
export type ImportDestination = DestinationPlace & { keepOff: boolean };
/** One row of the step's Kestrel Connect list: where some of the selection goes, how many, and how many other sessions are there already. */
export interface DestinationRow {
  key: string;
  title: string;
  count: number;
  other: number;
  place: DestinationPlace;
}

/**
 * Where each selected session goes, as the step lists it: its project, the project about to be made for its
 * repository (the group's, or one in `adding`), or none; the export's chats with none. No project last.
 */
export function destinationRows({ sessions, repositoryPath, claude }: ImportSelection, projects: readonly Pick<Project, 'id' | 'name'>[], existing: readonly SessionView[], adding: ReadonlySet<string>): DestinationRow[] {
  if (repositoryPath) {
    return [{ key: repositoryPath, title: tildePath(repositoryPath), count: sessions.length, other: 0, place: { kind: 'repository', path: repositoryPath } }];
  }
  const names = new Map(projects.map((p) => [p.id, p.name]));
  const counts = new Map<string, number>();
  for (const session of existing) {
    if (session.aside) continue;
    const id = projectOfSession(session) ?? NO_PROJECT_KEY;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const none = (count: number): DestinationRow => ({ key: NO_PROJECT_KEY, title: 'No project', count, other: counts.get(NO_PROJECT_KEY) ?? 0, place: { kind: 'none' } });
  const groups = new Map<string, DestinationRow>();
  const add = (row: DestinationRow) => {
    const prior = groups.get(row.key);
    groups.set(row.key, prior ? { ...prior, count: prior.count + row.count } : row);
  };
  for (const session of sessions) {
    const place = session.place;
    if (place.kind === 'project') add({ key: place.projectId, title: names.get(place.projectId) ?? 'Project', count: 1, other: counts.get(place.projectId) ?? 0, place: { kind: 'project', projectId: place.projectId } });
    else if (place.kind === 'repository' && adding.has(place.path)) add({ key: place.path, title: tildePath(place.path), count: 1, other: 0, place: { kind: 'repository', path: place.path } });
    else add(none(1));
  }
  // The export's chats come in with no project.
  const chats = claude?.chats.length ?? 0;
  if (chats > 0) add(none(chats));
  return [...groups.values()].sort((a, b) => Number(a.key === NO_PROJECT_KEY) - Number(b.key === NO_PROJECT_KEY));
}

/** The pushed runs, keeping the previous array and each unchanged run, so a view of one run is not drawn again for another's count. */
export function keepRuns(prev: readonly ImportRun[], next: readonly ImportRun[]): readonly ImportRun[] {
  const before = new Map(prev.map((run) => [run.id, run]));
  const kept = next.map((run) => {
    const old = before.get(run.id);
    return old && JSON.stringify(old) === JSON.stringify(run) ? old : run;
  });
  return kept.length === prev.length && kept.every((run, i) => run === prev[i]) ? prev : kept;
}

/** The import under way, if one is: one at a time (server/src/import/imports.ts). */
export const runningRun = (runs: readonly ImportRun[]): ImportRun | undefined => runs.find((run) => run.state === 'running');

/** The runs that ended since `prev`: each says what it did, once, in the window that started it. */
export function endedRuns(prev: readonly ImportRun[], next: readonly ImportRun[]): ImportRun[] {
  const wasRunning = new Set(prev.filter((run) => run.state === 'running').map((run) => run.id));
  return next.filter((run) => wasRunning.has(run.id) && (run.state === 'done' || run.state === 'stopped'));
}

/**
 * What the start's answer does: the run is added when no push brought it first (`add`), and it is said now when it
 * has ended (`ended`, the newer of the held copy and the answer), since no later push would say it.
 */
export function startAnswered(held: ImportRun | undefined, answer: ImportRun): { add: boolean; ended: ImportRun | null } {
  const now = held ?? answer;
  return { add: held === undefined, ended: now.state === 'done' || now.state === 'stopped' ? now : null };
}

/** An ended import brought something in, so its toast offers Undo. */
export const broughtIn = (run: Pick<ImportRun, 'imported'> & { projects?: ImportRun['projects'] }): boolean => run.imported > 0 || (run.projects?.length ?? 0) > 0;

/** What an ended import says: "Imported 12 sessions", the Claude Projects, what was in already, and what could not be. */
export function importedText(run: Pick<ImportRun, 'imported' | 'skipped' | 'failed' | 'state'> & { projects?: ImportRun['projects'] }): string {
  const projects = run.projects ?? [];
  const brought = [...(run.imported > 0 ? [counted(run.imported, 'session')] : []), ...(projects.length > 0 ? [counted(projects.length, 'Claude Project')] : [])];
  const parts = [brought.length > 0 ? `Imported ${brought.join(' and ')}` : 'Nothing was imported'];
  if (run.state === 'stopped') parts[0] += ' before it was stopped';
  if (run.skipped > 0) parts.push(`${counted(run.skipped, 'session was', 'sessions were')} in already`);
  const notAdded = projects.flatMap((p) => p.notAdded);
  if (notAdded.length > 0) parts.push(`${counted(notAdded.length, 'file')} of the Claude ${projects.length === 1 ? 'Project was' : 'Projects were'} not added: ${notAdded.slice(0, 3).map((n) => `“${n}”`).join(', ')}${notAdded.length > 3 ? '…' : ''}`);
  if (run.failed.length > 0) parts.push(`${counted(run.failed.length, 'session')} could not be imported: ${run.failed[0]!.reason}`);
  return parts.join('. ');
}

/**
 * What Undo of an import says, only when it could not take everything back: sessions continued since are
 * kept, and instructions edited since the import are left as they are (a project the import made is kept too, emptied).
 */
export function undoneText(answer: { removed: number; kept: number; instructionsKept?: readonly string[] }): string | null {
  const parts = [
    ...(answer.kept > 0 ? [`Kept ${counted(answer.kept, 'session')} carried on in Kestrel since the import`] : []),
    ...((answer.instructionsKept ?? []).length > 0 ? [`Left the instructions of ${answer.instructionsKept!.map((n) => `“${n}”`).join(', ')} as they are: they were edited after the import`] : []),
  ];
  return parts.length > 0 ? parts.join('. ') : null;
}

/** What filing imported sessions says: "Moved 3 sessions to Wren". */
export const movedText = (count: number, projectName: string | null): string => (projectName ? `Moved ${counted(count, 'session')} to ${projectName}` : `Moved ${counted(count, 'session')}`);

/** What the server is sent for one found session: only what names it. The server has the rest from its own listing. */
export const refOf = (s: Pick<FoundSession, 'agent' | 'id'>): SessionRef => ({ agent: s.agent, id: s.id });

/**
 * A request whose lists grow with the selection, split so every body stays under the server's cap
 * (shared/import-parts.ts): `parts` go first to `/api/import/parts`, each naming the one before, then `last`
 * names the parts, so the whole selection is one import or one filing.
 */
export interface PartedRequest {
  parts: SelectionPart[];
  last: Record<string, unknown>;
}

/** `POST /api/import`: the sessions by agent and id, and the export's paths with the chats and Claude Projects chosen. */
export function importRequest(sessions: readonly SessionRef[], claude?: ClaudeSelection, budget?: number): PartedRequest {
  const parts = inParts({ sessions, chats: claude?.chats, projects: claude?.projects }, budget);
  const last = parts.pop()!;
  return { parts, last: { ...(last.sessions ? { sessions: last.sessions } : {}), ...(claude ? { claude: { paths: claude.paths, chats: last.chats ?? [], projects: last.projects ?? [] } } : {}) } };
}

/** `POST /api/import/file`: the imported sessions to file, and the project (null: none). */
export function fileRequest(sessionIds: readonly string[], projectId: string | null, budget?: number): PartedRequest {
  const parts = inParts({ sessionIds }, budget);
  const last = parts.pop()!;
  return { parts, last: { sessionIds: last.sessionIds ?? [], projectId } };
}

export const IMPORT_PARTS_PATH = '/api/import/parts';

/** Sends a parted request: each part naming the one before, then the last naming them all. Its answer, or the first refusal. */
export async function sendParted<T>(post: <A>(path: string, body: unknown) => Promise<A>, path: string, request: PartedRequest): Promise<T> {
  let part: string | undefined;
  for (const p of request.parts) part = (await post<{ part: string }>(IMPORT_PARTS_PATH, { ...p, ...(part ? { part } : {}) })).part;
  return post<T>(path, { ...request.last, ...(part ? { part } : {}) });
}

/**
 * The kept-off list once the step's choices are applied, or null when nothing changes. `added` is the
 * project just made for each repository destination, by its path; a repository with none (it was not made) is skipped.
 */
export function keptOffAfter(keptOff: readonly string[], destinations: readonly ImportDestination[], added: ReadonlyMap<string, string>): string[] | null {
  let next = [...keptOff];
  for (const d of destinations) {
    const key = d.kind === 'project' ? d.projectId : d.kind === 'none' ? NO_PROJECT_KEY : (added.get(d.path) ?? null);
    if (key) next = keptOffWith(next, key, d.keepOff);
  }
  const same = next.length === keptOff.length && next.every((id) => keptOff.includes(id));
  return same ? null : next;
}

/** What an import needs done, each step answering whether it went through (a refusal is shown by the step itself). */
export interface ImportSteps {
  /** Registers the repository as a project: its id, or null when it was refused. */
  addProject(path: string): Promise<string | null>;
  /** The kept-off list as Kestrel Connect holds it now, or null with no account (no step was shown). */
  keptOff(): readonly string[] | null;
  /** Saves the kept-off list; false when it was not saved. */
  saveKeptOff(keptOff: string[]): Promise<boolean>;
  saveProjectSharing?(choices: Record<string, boolean>): Promise<boolean>;
  /** Starts the import of the selection: the run, or null when it was refused. */
  start(sessions: SessionRef[], claude?: ClaudeSelection): Promise<ImportRun | null>;
}

/**
 * An import, in its one order: the project for each repository first (the group's, and each the step left on),
 * then the Kestrel Connect choices, saved and confirmed, and only then the import, so nothing of a project kept
 * off is ever sent and each repository's sessions go into the project made for it. Any step that does not go
 * through ends it there, with nothing imported.
 */
export async function carryOutImport(steps: ImportSteps, selection: ImportSelection, destinations: readonly ImportDestination[]): Promise<ImportRun | null> {
  if (!hasAny(selection)) return null;
  const added = new Map<string, string>();
  for (const path of repositoriesAdded(selection)) {
    const id = await steps.addProject(path);
    if (!id) return null;
    added.set(path, id);
  }
  const keptOff = steps.keptOff();
  if (keptOff && destinations.length && steps.saveProjectSharing) {
    const choices = Object.fromEntries(destinations.flatMap((d) => {
      const key = d.kind === 'project' ? d.projectId : d.kind === 'none' ? NO_PROJECT_KEY : added.get(d.path);
      return key ? [[key, !d.keepOff]] : [];
    }));
    if (Object.keys(choices).length && !(await steps.saveProjectSharing(choices))) return null;
  } else {
    const next = keptOff && destinations.length > 0 ? keptOffAfter(keptOff, destinations, added) : null;
    if (next && !(await steps.saveKeptOff(next))) return null;
  }
  return steps.start(selection.sessions.map(refOf), claudeSelectionOf(selection.claude));
}

/**
 * An import started from a click, held as being started from the click until the server accepted or refused
 * it, so a second click (Import, or "Add project and import") does nothing meanwhile: the project is never
 * registered twice. The hold is the store's (`importStarting`), so every button reads the one copy.
 */
export async function startImportOnce(hold: { starting(): boolean; set(on: boolean): void }, work: () => Promise<ImportRun | null>): Promise<ImportRun | null> {
  if (hold.starting()) return null;
  hold.set(true);
  try {
    return await work();
  } finally {
    hold.set(false);
  }
}

/** Why Import waits now, or null when it can start: one is being started, or Kestrel Connect's state is not known yet (it may ask what stays off). */
export function importHeldBack({ connectKnown, starting }: { connectKnown: boolean; starting: boolean }): string | null {
  if (starting) return 'Starting the import…';
  if (!connectKnown) return 'Reading Kestrel Connect’s settings first, to ask what stays off it.';
  return null;
}
