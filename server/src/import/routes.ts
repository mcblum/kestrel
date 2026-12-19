// HTTP routes for the Import page (docs/designs/import.md, section 4). Shaped like organize-api.ts: the
// caller hands over the path parts and a body reader, and gets an answer, or null when the path is not
// one of these. A computer with no window refuses them all before they get here (window-routes.ts).
//
//   GET  /api/import/found                  200 FoundAnswer: every agent's found sessions, each with where it goes and whether it is in already; kept, so an import can name them
//   GET  /api/import/claude-ai?path=…       200 ClaudeExportAnswer: what the picked zips of claude.ai's export (or their folder) hold, read in place
//   POST /api/import/parts  { part?, sessions?, chats?, projects?, sessionIds? }  200 { part }: holds part of a long selection; the next request names `part` (shared/import-parts.ts)
//   POST /api/import        { part?, sessions?, claude? }  202 ImportRun: starts importing the selection (SessionRefs: the ids by agent; and ClaudeSelection), joined with the parts held under `part`; its count is pushed as `import-runs`
//   GET  /api/import/runs                   200 { runs }: the runs kept, newest first
//   GET  /api/import/runs/:id               200 ImportRun
//   POST /api/import/runs/:id/stop          200 ImportRun: stops after the session being brought in now; the ones in stay
//   POST /api/import/runs/:id/undo          200 UndoAnswer: removes exactly what it brought in (the toast's Undo); a project it made is kept
//   POST /api/import/file   { part?, sessionIds?, projectId }   200 { filing, count }: files imported sessions in a project (null: no project), out of IMPORTED; what they were before is kept under `filing`
//   POST /api/import/unfile { filing }                          204: the toast's Undo of a filing
//
// Every body is small by construction, whatever the selection: sessions are named by agent and id only, a
// list longer than one request's share comes in parts first, and a filing's Undo names what the server kept.
import { parseClaudeSelection, parsePaths } from '@kestrel/agent-contract/shared/claude-ai-export';
import { parsePart } from '../shared/import-parts.ts';
import { IMPORT_MAX, refsBody, UNKNOWN_SHAPE, type SessionRef } from '../shared/import-runs.ts';
import type { Workspace } from '../workspace.ts';
import type { Imports } from './imports.ts';
import type { HeldParts } from './parts.ts';

export type ImportAnswer = { status: number; body?: unknown };
type ReadBody = () => Promise<Record<string, unknown>>;

const MAX_ID = 100;

const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_ID;
const optionalId = (v: unknown): string | undefined | null => (v === undefined ? undefined : isId(v) ? v : null);

/** This request's lists joined to the parts held under its `part`, or why not. */
function joined(body: Record<string, unknown>, imports: Imports): { parts: HeldParts } | { reason: string } {
  const partId = optionalId(body.part);
  if (partId === null) return { reason: 'Part of the selection is not one Kestrel listed. Open the Import page again.' };
  const claude = (body.claude ?? {}) as Record<string, unknown>;
  const parsed = parsePart({ sessions: body.sessions, sessionIds: body.sessionIds, chats: claude.chats, projects: claude.projects });
  if ('reason' in parsed) return parsed;
  const held = imports.parts.take(partId);
  return { parts: { sessions: [...held.sessions, ...parsed.part.sessions], chats: [...held.chats, ...parsed.part.chats], projects: [...held.projects, ...parsed.part.projects], sessionIds: [...held.sessionIds, ...parsed.part.sessionIds] } };
}

/** The fields each request may carry: a body with any other is in a shape this server does not read (`UNKNOWN_SHAPE`), never an empty selection. */
const FIELDS = { parts: ['part', 'sessions', 'chats', 'projects', 'sessionIds'], import: ['part', 'sessions', 'claude'], file: ['part', 'sessionIds', 'projectId'] } as const;
const unknownShape = (body: Record<string, unknown>, fields: readonly string[]): boolean => Object.keys(body).some((k) => !fields.includes(k)) || (body.claude !== undefined && (typeof body.claude !== 'object' || body.claude === null || Array.isArray(body.claude)));
const shapeRefused: ImportAnswer = { status: 400, body: { error: UNKNOWN_SHAPE } };

/** Each session once, by agent and id, in the order chosen. */
const once = (refs: readonly SessionRef[]): SessionRef[] => Object.entries(refsBody(refs)).flatMap(([agent, ids]) => [...new Set(ids)].map((id) => ({ agent, id }) as SessionRef));

export async function importRoute(parts: readonly string[], method: string, readBody: ReadBody, imports: Imports, workspace: Workspace, query: URLSearchParams = new URLSearchParams()): Promise<ImportAnswer | null> {
  if (parts[1] !== 'import') return null;
  if (method === 'GET' && parts[2] === 'found' && parts.length === 3) return { status: 200, body: await imports.found() };
  if (method === 'GET' && parts[2] === 'claude-ai' && parts.length === 3) {
    const paths = parsePaths(query.getAll('path'));
    if ('reason' in paths) return { status: 400, body: { error: paths.reason } };
    return { status: 200, body: await imports.claudeExport(paths.paths) };
  }
  if (method === 'POST' && parts[2] === 'parts' && parts.length === 3) {
    const body = await readBody();
    if (unknownShape(body, FIELDS.parts)) return shapeRefused;
    const partId = optionalId(body.part);
    const parsed = parsePart(body);
    if (partId === null) return { status: 400, body: { error: 'Part of the selection is not one Kestrel listed. Open the Import page again.' } };
    if ('reason' in parsed) return { status: 400, body: { error: parsed.reason } };
    return { status: 200, body: { part: imports.parts.add(partId, parsed.part) } };
  }
  if (method === 'POST' && parts.length === 2) {
    const body = await readBody();
    if (unknownShape(body, FIELDS.import)) return shapeRefused;
    const all = joined(body, imports);
    if ('reason' in all) return { status: 400, body: { error: all.reason } };
    const sessions = once(all.parts.sessions);
    if (sessions.length > IMPORT_MAX) return { status: 400, body: { error: `At most ${IMPORT_MAX} sessions can be imported at once.` } };
    const fromExport = all.parts.chats.length > 0 || all.parts.projects.length > 0 || body.claude !== undefined;
    const claude = fromExport ? parseClaudeSelection({ ...((body.claude ?? {}) as Record<string, unknown>), chats: all.parts.chats, projects: all.parts.projects }) : null;
    if (claude && 'reason' in claude) return { status: 400, body: { error: claude.reason } };
    if (sessions.length === 0 && !claude) return { status: 400, body: { error: 'Choose at least one session to import.' } };
    return { status: 202, body: imports.start(sessions, claude?.claude) };
  }
  if (method === 'POST' && parts[2] === 'file' && parts.length === 3) {
    const body = await readBody();
    if (unknownShape(body, FIELDS.file)) return shapeRefused;
    const all = joined({ part: body.part, sessionIds: body.sessionIds }, imports);
    if ('reason' in all || all.parts.sessionIds.length === 0 || (body.projectId !== null && !isId(body.projectId))) return { status: 400, body: { error: 'Say which imported sessions to file, and the project (or none).' } };
    const before = await workspace.fileImported(all.parts.sessionIds, body.projectId as string | null);
    return { status: 200, body: { filing: imports.keepFiling(before), count: before.length } };
  }
  if (method === 'POST' && parts[2] === 'unfile' && parts.length === 3) {
    const filing = (await readBody()).filing;
    if (!isId(filing)) return { status: 400, body: { error: 'Say which move to take back.' } };
    const before = imports.takeFiling(filing);
    try {
      await workspace.unfileImported(before);
    } catch (error) {
      // Refused (a project gone, a session carried on since): kept, so the reason can be acted on and Undo tried again.
      imports.restoreFiling(filing, before);
      throw error;
    }
    return { status: 204 };
  }
  if (parts[2] !== 'runs') return null;
  if (method === 'GET' && parts.length === 3) return { status: 200, body: { runs: imports.runs() } };
  const id = parts[3];
  if (!id || id.length > MAX_ID) return null;
  if (method === 'GET' && parts.length === 4) {
    const run = imports.run(id);
    return run ? { status: 200, body: run } : { status: 404, body: { error: 'No such import.' } };
  }
  if (method === 'POST' && parts.length === 5 && parts[4] === 'stop') return { status: 200, body: imports.stop(id) };
  if (method === 'POST' && parts.length === 5 && parts[4] === 'undo') return { status: 200, body: await imports.undo(id) };
  return null;
}
