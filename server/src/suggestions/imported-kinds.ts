// The two lines and the one card an agent's sort of imported sessions leaves in the conversation
// (docs/designs/import.md, section 5a; issue 96). Both kinds are raised by Kestrel only, through their
// own tools (import/sort-tools.ts), never by `suggest`.
//
// - `imported-file`: what one `imported_file` call did, pressed at once (the user asked for the sort in
//   words, so there is no card per move): one line with Undo, which puts exactly those sessions back by
//   the same action the other way (`Workspace.fileImported`, `unfileImported`).
// - `imported-project`: a new project (no folder) for several imported sessions that belong together. A
//   card that never blocks: Create project and file them, or Not now; no "always". Undo puts the sessions
//   back and keeps the project.
import { Refused } from '@kestrel/agent-contract/refused';
import type { FiledBefore } from '../shared/import-runs.ts';
import { filedText, heldText, madeText, unfiledText, unmadeText, withHeld, type HeldMove } from '@kestrel/agent-host/shared/imported-sorting';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';
import type { Pressed, Proposal, SuggestionKind } from './registry.ts';

export const IMPORTED_FILE_KIND = 'imported-file';
export const IMPORTED_PROJECT_KIND = 'imported-project';

export interface ImportedKindDeps {
  /** The one filing action and its Undo (Workspace). Both throw `Refused` with the reason. */
  fileImported(ids: readonly string[], projectId: string | null): Promise<FiledBefore[]>;
  unfileImported(before: readonly FiledBefore[]): Promise<void>;
  /** The registered projects, for their names. */
  projects(): Promise<readonly { id: string; name: string }[]>;
  /** Make a project with no folder; throws `Refused` (a name taken, say). */
  createProject(name: string): Promise<{ id: string; name: string }>;
  /** Take back a project just made, when filing into it was refused. */
  removeProject(id: string): Promise<void>;
  /** Whether a project (null: no project) is kept off Kestrel Connect; null when nothing is held at all. */
  keptOff(): ((projectId: string | null) => boolean) | null;
}

interface Move {
  id: string;
  projectId: string | null;
}

const isMove = (v: unknown): v is Move => typeof v === 'object' && v !== null && typeof (v as Move).id === 'string' && ((v as Move).projectId === null || typeof (v as Move).projectId === 'string');
const movesOf = (s: Pick<Suggestion, 'payload'>): Move[] => (Array.isArray(s.payload.moves) ? s.payload.moves.filter(isMove) : []);
const beforeOf = (s: Pick<Suggestion, 'undo'>): FiledBefore[] => (Array.isArray(s.undo?.before) ? (s.undo.before as FiledBefore[]) : []);

/** Names by project id, for the line. */
async function namer(deps: ImportedKindDeps): Promise<(id: string | null) => string> {
  const names = new Map((await deps.projects()).map((p) => [p.id, p.name]));
  return (id) => (id === null ? 'no project' : (names.get(id) ?? 'a project that is gone'));
}

/** What Kestrel Connect makes of these moves, as words for the line. */
const heldOf = (deps: ImportedKindDeps, moves: readonly HeldMove[], nameOf: (id: string | null) => string): string => heldText(moves, deps.keptOff(), (id) => (id === null ? 'sessions with no project' : nameOf(id)));

/** File each group in turn; a refusal part-way puts back what was filed already, so a call is all or nothing. */
async function fileAll(deps: ImportedKindDeps, moves: readonly Move[]): Promise<FiledBefore[]> {
  const groups = new Map<string | null, string[]>();
  for (const m of moves) groups.set(m.projectId, [...(groups.get(m.projectId) ?? []), m.id]);
  const done: FiledBefore[] = [];
  try {
    for (const [projectId, ids] of groups) done.push(...(await deps.fileImported(ids, projectId)));
  } catch (error) {
    if (done.length > 0) await deps.unfileImported(done);
    throw error;
  }
  return done;
}

export function importedFileKind(deps: ImportedKindDeps): SuggestionKind {
  return {
    kind: IMPORTED_FILE_KIND,
    dismiss: 'skip',
    kestrelOnly: true,
    async propose(_ctx, payload): Promise<Proposal> {
      const moves = movesOf({ payload });
      if (moves.length === 0) return { type: 'refuse', reason: 'Name at least one imported session to file.' };
      return { type: 'show', draft: { title: 'File imported sessions', payload: { moves }, buttons: [{ id: 'file', label: 'File', primary: true }] }, apply: 'file' };
    },
    async press(_ctx, suggestion, button): Promise<Pressed> {
      if (button !== 'file') return { state: 'dismissed', line: 'Filed nothing' };
      const moves = movesOf(suggestion);
      const before = await fileAll(deps, moves);
      const nameOf = await namer(deps);
      const counts = new Map<string | null, number>();
      for (const m of moves) counts.set(m.projectId, (counts.get(m.projectId) ?? 0) + 1);
      const line = filedText([...counts].map(([id, count]) => ({ name: id === null ? null : nameOf(id), count })));
      const to = new Map(moves.map((m) => [m.id, m.projectId]));
      return { state: 'answered', line: withHeld(line, heldOf(deps, before.map((b) => ({ from: b.projectId, to: to.get(b.id) ?? null })), nameOf)), undo: { before } };
    },
    async undo(_ctx, suggestion): Promise<string> {
      const before = beforeOf(suggestion);
      const to = new Map(movesOf(suggestion).map((m) => [m.id, m.projectId]));
      await deps.unfileImported(before);
      const nameOf = await namer(deps);
      return withHeld(unfiledText(before.length), heldOf(deps, before.map((b) => ({ from: to.get(b.id) ?? null, to: b.projectId })), nameOf));
    },
  };
}

const PROJECT_BUTTONS = [
  { id: 'create', label: 'Create project and file them', primary: true },
  { id: 'deny', label: 'Not now' },
];

interface ProjectPayload {
  name: string;
  ids: string[];
  titles: string[];
}

const projectPayloadOf = (s: Pick<Suggestion, 'payload'>): ProjectPayload => ({
  name: typeof s.payload.name === 'string' ? s.payload.name : '',
  ids: Array.isArray(s.payload.ids) ? s.payload.ids.filter((v): v is string => typeof v === 'string') : [],
  titles: Array.isArray(s.payload.titles) ? s.payload.titles.filter((v): v is string => typeof v === 'string') : [],
});

const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The card's list of the sessions it would take, as Markdown. */
const detailOf = (titles: readonly string[]): string => titles.map((t) => `- ${t.replace(/[\r\n]+/g, ' ')}`).join('\n');

export function importedProjectKind(deps: ImportedKindDeps): SuggestionKind {
  return {
    kind: IMPORTED_PROJECT_KIND,
    dismiss: 'deny',
    kestrelOnly: true,
    async propose(ctx, payload): Promise<Proposal> {
      const p = projectPayloadOf({ payload });
      if (!p.name.trim() || p.ids.length === 0) return { type: 'refuse', reason: 'Give the new project a name and the imported sessions it would take.' };
      const taken = (await deps.projects()).find((x) => sameName(x.name, p.name));
      if (taken) return { type: 'refuse', reason: `There is already a project called ${taken.name}: file them there with imported_file, or propose another name.` };
      const asked = ctx.messages.some((m) => m.suggestion?.kind === IMPORTED_PROJECT_KIND && m.suggestion.state === 'open' && sameName(String(m.suggestion.payload.name ?? ''), p.name));
      if (asked) return { type: 'skip', text: `The user is already being asked about a project called ${p.name}. Nothing new was shown. Carry on.` };
      const reason = typeof payload.reason === 'string' ? payload.reason.trim() : '';
      const count = p.ids.length;
      return {
        type: 'show',
        draft: {
          title: `Make a project called ${p.name} for ${count} imported ${count === 1 ? 'session' : 'sessions'}?`,
          ...(reason ? { reason } : {}),
          detail: detailOf(p.titles),
          payload: { name: p.name.trim(), ids: p.ids, titles: p.titles },
          buttons: PROJECT_BUTTONS,
        },
      };
    },
    async press(_ctx, suggestion, button): Promise<Pressed> {
      const p = projectPayloadOf(suggestion);
      if (button === 'deny') return { state: 'dismissed', line: `Did not make the project ${p.name}` };
      if (button !== 'create') throw new Refused('That card has no such button.');
      const project = await deps.createProject(p.name);
      let before: FiledBefore[];
      try {
        before = await deps.fileImported(p.ids, project.id);
      } catch (error) {
        await deps.removeProject(project.id).catch(() => undefined);
        throw error;
      }
      const nameOf = await namer(deps);
      const held = heldOf(deps, before.map((b) => ({ from: b.projectId, to: project.id })), nameOf);
      return { state: 'answered', line: withHeld(madeText(project.name, before.length), held), undo: { before, projectId: project.id, name: project.name } };
    },
    async undo(_ctx, suggestion): Promise<string> {
      const before = beforeOf(suggestion);
      const projectId = String(suggestion.undo?.projectId ?? '');
      await deps.unfileImported(before);
      const nameOf = await namer(deps);
      const held = heldOf(deps, before.map((b) => ({ from: projectId, to: b.projectId })), nameOf);
      return withHeld(unmadeText(String(suggestion.undo?.name ?? projectPayloadOf(suggestion).name), before.length), held);
    },
  };
}
