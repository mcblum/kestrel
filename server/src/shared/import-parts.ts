// A long selection of the Import page, sent in parts (docs/designs/import.md, section 4). Every request
// body is capped at 64 KB (http.ts), so a list that grows with the selection (sessions to import, chats and
// Claude Projects from claude.ai's export, imported sessions to file) is split by size: every part but the
// last is held by the server (`POST /api/import/parts`, import/parts.ts) under the id it answers, and the
// last request names that id, so the whole selection is one import (one count, one toast, one Undo) or one
// filing. Pure: the page splits, the server checks and joins.
import type { ClaudeProjectChoice } from '@kestrel/agent-contract/shared/claude-ai-export';
import { IMPORT_MAX, parseSessionRefs, refsBody, type SessionRef, type SessionRefs } from './import-runs.ts';

/**
 * The most a request carries of the lists, in bytes of JSON: under the 64 KB cap with room for the rest of
 * its body (the export's paths, at most `PATHS_BYTES_MAX` bytes of JSON, and a few short fields).
 */
export const PART_BUDGET = 44 * 1024;

/** What one part holds; every list is optional. */
export interface SelectionPart {
  sessions?: SessionRefs;
  chats?: string[];
  projects?: ClaudeProjectChoice[];
  /** Kestrel's imported sessions to file (`POST /api/import/file`). */
  sessionIds?: string[];
}

/** The lists a selection is made of, before it is split. */
export interface SelectionLists {
  sessions?: readonly SessionRef[];
  chats?: readonly string[];
  projects?: readonly ClaudeProjectChoice[];
  sessionIds?: readonly string[];
}

/** The most of each list the server holds for one selection, joined. */
export const PART_ITEMS_MAX = IMPORT_MAX;
const ID_MAX = 200;

const bytes = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;
/** Room in a part for its keys and brackets: `{"sessions":{"opencode":[]},"chats":[],…}`. */
const PART_FRAME = 160;

type Item = { kind: 'session'; ref: SessionRef } | { kind: 'chat'; id: string } | { kind: 'project'; choice: ClaudeProjectChoice } | { kind: 'sessionId'; id: string };

const sizeOf = (item: Item): number => 1 + (item.kind === 'session' ? bytes(item.ref.id) : item.kind === 'project' ? bytes(item.choice) : bytes(item.id));

function partOf(items: readonly Item[]): SelectionPart {
  const sessions = items.flatMap((i) => (i.kind === 'session' ? [i.ref] : []));
  const chats = items.flatMap((i) => (i.kind === 'chat' ? [i.id] : []));
  const projects = items.flatMap((i) => (i.kind === 'project' ? [i.choice] : []));
  const sessionIds = items.flatMap((i) => (i.kind === 'sessionId' ? [i.id] : []));
  return { ...(sessions.length > 0 ? { sessions: refsBody(sessions) } : {}), ...(chats.length > 0 ? { chats } : {}), ...(projects.length > 0 ? { projects } : {}), ...(sessionIds.length > 0 ? { sessionIds } : {}) };
}

/**
 * The lists split into parts of at most `budget` bytes of JSON each, in order; always at least one (empty
 * when the lists are). Every part but the last goes to `POST /api/import/parts`; the last goes with the request.
 */
export function inParts(lists: SelectionLists, budget = PART_BUDGET): SelectionPart[] {
  const items: Item[] = [
    ...(lists.sessions ?? []).map((ref): Item => ({ kind: 'session', ref })),
    ...(lists.chats ?? []).map((id): Item => ({ kind: 'chat', id })),
    ...(lists.projects ?? []).map((choice): Item => ({ kind: 'project', choice })),
    ...(lists.sessionIds ?? []).map((id): Item => ({ kind: 'sessionId', id })),
  ];
  const parts: SelectionPart[] = [];
  let current: Item[] = [];
  // Each agent's key costs a little in a part; the frame allows for all three.
  let size = PART_FRAME;
  for (const item of items) {
    const add = sizeOf(item);
    if (current.length > 0 && size + add > budget) {
      parts.push(partOf(current));
      current = [];
      size = PART_FRAME;
    }
    current.push(item);
    size += add;
  }
  parts.push(partOf(current));
  return parts;
}

/** The ids a part names, checked. */
const ids = (v: unknown): string[] | null => (v === undefined ? [] : Array.isArray(v) && v.length <= PART_ITEMS_MAX && v.every((x) => typeof x === 'string' && x.length > 0 && x.length <= ID_MAX) ? (v as string[]) : null);

/** A part as sent, checked, or why it is not one. */
export function parsePart(raw: Record<string, unknown>): { part: Required<Omit<SelectionPart, 'sessions'>> & { sessions: SessionRef[] } } | { reason: string } {
  const sessions = parseSessionRefs(raw.sessions);
  if ('reason' in sessions) return sessions;
  const chats = ids(raw.chats);
  const sessionIds = ids(raw.sessionIds);
  const rawProjects = raw.projects === undefined ? [] : raw.projects;
  const projectsOk = Array.isArray(rawProjects) && rawProjects.length <= PART_ITEMS_MAX && rawProjects.every((p) => {
    const q = (p ?? {}) as Record<string, unknown>;
    return typeof q.id === 'string' && q.id.length > 0 && q.id.length <= ID_MAX && (q.into === null || (typeof q.into === 'string' && q.into.length > 0 && q.into.length <= ID_MAX));
  });
  if (!chats || !sessionIds || !projectsOk) return { reason: 'Part of the selection is not one Kestrel listed. Open the Import page again.' };
  const projects = (rawProjects as Record<string, unknown>[]).map((p): ClaudeProjectChoice => ({ id: p.id as string, into: p.into as string | null }));
  return { part: { sessions: sessions.refs, chats, projects, sessionIds } };
}
