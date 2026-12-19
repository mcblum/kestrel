// What the Import page reads and sends (docs/designs/import.md, sections 4 and 9a): the sessions found
// on this computer, a selection to import, and an import under way with its count. Types and the
// checks of what the page sends; pure.
import type { Agent } from '@kestrel/agent-contract/model';
import type { ForeignOrigin, ForeignSession } from '@kestrel/agent-contract/shared/foreign-sessions';
import type { ImportPlace } from './import-place.ts';

/** One session found in an agent's store, as the page lists it. */
export interface FoundSession extends ForeignSession {
  agent: Agent;
  /** Where it would go (shared/import-place.ts). */
  place: ImportPlace;
  /** The Kestrel session it was imported as, or null when it has not been: shown as imported, and not offered again. */
  importedAs: string | null;
}

/** `GET /api/import/found`: every agent's found sessions, newest first, and each agent that could not be asked, with why. */
export interface FoundAnswer {
  sessions: FoundSession[];
  refused: { agent: Agent; reason: string }[];
}

/**
 * A selection as the page sends it: only what names each session, its agent and the source's id, the
 * ids by agent (the shortest body that names them). The server finds the rest in the listing it made for
 * the Found tab (import/imports.ts), so the body stays small however long the titles and folders are.
 */
export type SessionRefs = Partial<Record<Agent, string[]>>;

/** One session of a selection, named. */
export interface SessionRef {
  agent: Agent;
  id: string;
}

/**
 * An import, from when it is asked until it ends, and after (Undo names it by `id`):
 * - `running`: reading and bringing them in, one transaction a session;
 * - `stopped`: the user stopped it part-way; the ones already in stay;
 * - `done`: every one was tried;
 * - `undone`: Undo took back what it brought in.
 */
export interface ImportRun {
  id: string;
  state: 'running' | 'stopped' | 'done' | 'undone';
  /** How many were selected. */
  total: number;
  /** How many were brought in. */
  imported: number;
  /** How many were in already (importing again is a no-op). */
  skipped: number;
  /** The ones that could not be read or brought in, each with where from, when and why. */
  failed: { agent: Agent; origin: ForeignOrigin; id: string; title: string; reason: string; at: number }[];
  /** The Kestrel sessions it made, in order: what Undo removes. */
  sessionIds: string[];
  /** The Claude Projects it brought in: the project each went into, whether the import made it, and the documents that could not be added. */
  projects: { projectId: string; name: string; made: boolean; notAdded: string[] }[];
  startedAt: number;
  endedAt: number | null;
}

/** What an imported session was before it was filed (`Workspace.fileImported`): what Undo of the filing puts back. */
export interface FiledBefore {
  id: string;
  projectId: string | null;
  folderId: string | null;
  /** Null when it had not been filed. */
  filedAt: number | null;
}

/** How far it is: what the button counts ("Importing 40 of 200"). */
export const importDone = (run: Pick<ImportRun, 'imported' | 'skipped' | 'failed'> & { projects?: readonly unknown[] }): number => run.imported + run.skipped + run.failed.length + (run.projects?.length ?? 0);

/** At most this many in one import. */
export const IMPORT_MAX = 5000;
const AGENTS: readonly Agent[] = ['claude', 'codex', 'opencode'];
const ID_MAX = 200;

/** The refs of a selection, grouped by agent as the page sends them. */
export function refsBody(refs: readonly SessionRef[]): SessionRefs {
  const out: SessionRefs = {};
  for (const r of refs) out[r.agent] = [...(out[r.agent] ?? []), r.id];
  return out;
}

/** What a body in a shape the server does not read is refused with: most likely a window and a server of different versions. */
export const UNKNOWN_SHAPE = 'The window sent this in a shape this version of Kestrel does not read. Reload the window and try again.';

/** A selection as sent (`SessionRefs`), checked: each session once, or the reason it is not one. Empty is allowed; whether anything was chosen is the run's to say. */
export function parseSessionRefs(raw: unknown): { refs: SessionRef[] } | { reason: string } {
  if (raw === undefined) return { refs: [] };
  const bad = { reason: 'One of the sessions to import is not one Kestrel listed. Open the Import page again.' };
  // Not ids by agent at all (an older window sends the listing back as a list): never read as an empty selection.
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { reason: UNKNOWN_SHAPE };
  const refs: SessionRef[] = [];
  for (const [key, ids] of Object.entries(raw as Record<string, unknown>)) {
    const agent = AGENTS.find((a) => a === key);
    if (!agent || !Array.isArray(ids)) return { reason: UNKNOWN_SHAPE };
    if (refs.length + ids.length > IMPORT_MAX) return { reason: `At most ${IMPORT_MAX} sessions can be imported at once.` };
    for (const id of new Set(ids)) {
      if (typeof id !== 'string' || id.length === 0 || id.length > ID_MAX) return bad;
      refs.push({ agent, id });
    }
  }
  return { refs };
}
