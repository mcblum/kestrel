// The Artifacts page's routes (docs/designs/kestrel-artifacts.md, section 10; "As built (step 2)"): the library, an
// artifact opened in a tab of the top strip (its view and a version's bytes, opened), the user's Add file, rename,
// remove, restore and "may be run". Every change is the store's own (artifacts/store.ts), stamped and marked owed, so it
// travels to every computer of the account through the per-artifact record. Nothing of a name or content is logged.
import type { IncomingMessage } from 'node:http';
import { Refused } from '@kestrel/agent-contract/core';
import {
  ARTIFACT_VERSION_MAX_BYTES,
  ARTIFACT_WORDS,
  artifactKind,
  artifactName,
  artifactPreview,
  currentVersion,
  expiresAt,
  isRemoved,
  keptVersions,
  scopeKey,
  type ArtifactRecord,
  type ArtifactScope,
  type ArtifactView,
} from '@kestrel/agent-contract/artifacts';
import { artifactPlaceLine, artifactPreviewKind, artifactRowOf, twinIds, type ArtifactLibrary, type ArtifactRow, type ArtifactScopeChoice } from '@kestrel/artifacts';
import type { ArtifactStore } from './store.ts';

type Answer = { status: number; body?: unknown; type?: string; bytes?: Buffer };

export interface ArtifactLibraryDeps {
  store: ArtifactStore;
  /** Where a file may be added and how each scope is named: the projects, the factories (only while Factories is on), the account. */
  scopes(): Promise<ArtifactScopeChoice[]>;
  /** A scope this computer does not list (a project only another computer has, a factory since deleted), named. */
  nameOf(scope: ArtifactScope): Promise<string>;
  /** Held, the waiting version and the workflows that run it (artifacts/workflow-artifacts.ts `heldView`). */
  heldView(record: ArtifactRecord): Promise<{ held: boolean; awaiting: { id: string; version: number } | null; usedBy: string[] }>;
  factoriesOn(): boolean;
}

const NOT_HERE = 'That artifact is not on this computer.';
const TOO_LARGE = ARTIFACT_WORDS.tooLarge(ARTIFACT_VERSION_MAX_BYTES + 1);

/** A factory's artifacts are a Factories feature (section 8): out of every list and refused while it is off. */
const reachable = (record: ArtifactRecord, deps: ArtifactLibraryDeps) => record.scope.kind !== 'factory' || deps.factoriesOn();

async function choiceOf(scope: ArtifactScope, known: ReadonlyMap<string, ArtifactScopeChoice>, deps: ArtifactLibraryDeps): Promise<ArtifactScopeChoice> {
  const key = scopeKey(scope);
  const found = known.get(key);
  if (found) return found;
  return { key, kind: scope.kind, name: await deps.nameOf(scope), ...(scope.kind === 'factory' ? { factoryId: scope.factory } : {}) };
}

/** Whether the current version's bytes are here: a thumbnail is drawn only from them. */
function hasCurrentHere(record: ArtifactRecord, store: ArtifactStore): boolean {
  const current = currentVersion(record);
  return !!current && store.hasBytes(current);
}

/** Every row this computer lists, removed ones included (the page splits All and Removed), and where a file may go. */
export async function artifactLibrary(deps: ArtifactLibraryDeps): Promise<ArtifactLibrary> {
  const records = (await deps.store.list()).filter((r) => reachable(r, deps));
  const scopes = await deps.scopes();
  const known = new Map(scopes.map((s) => [s.key, s]));
  const twins = twinIds(records);
  const rows: ArtifactRow[] = [];
  for (const record of records) {
    const scope = await choiceOf(record.scope, known, deps);
    known.set(scope.key, scope);
    const removed = isRemoved(record);
    const held = removed ? null : await deps.heldView(record);
    const row = artifactRowOf(record, {
      scope,
      placeLine: removed ? null : artifactPlaceLine(await deps.store.place(record)),
      awaiting: held?.awaiting ? { version: held.awaiting.version, id: held.awaiting.id } : null,
      twin: twins.has(record.id),
      here: !removed && hasCurrentHere(record, deps.store),
    });
    if (row) rows.push(row);
  }
  return { artifacts: rows, scopes };
}

/** An artifact as its tab shows it, wherever it is opened (a session's strip or the top strip). */
export async function artifactViewOf(record: ArtifactRecord, deps: Pick<ArtifactLibraryDeps, 'store' | 'heldView'>, scopeName: string, view: (r: ArtifactRecord, scope: string, here: (id: string) => boolean, line: string | null) => ArtifactView): Promise<ArtifactView> {
  const versions = new Map(record.versions.map((v) => [v.id, v]));
  const here = (id: string) => deps.store.hasBytes(versions.get(id)!);
  return { ...view(record, scopeName, here, artifactPlaceLine(await deps.store.place(record))), ...(await deps.heldView(record)), share: await deps.store.shareView(record) };
}

/** The body's bytes, or null when it is over `max` (read to the end and dropped, so the answer still arrives). */
async function readBytes(req: IncomingMessage, max: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size <= max) chunks.push(chunk as Buffer);
  }
  return size > max ? null : Buffer.concat(chunks);
}

/** The scope a `scopeKey` names, when it is one the user may add to here. */
async function scopeNamed(key: string, deps: ArtifactLibraryDeps): Promise<ArtifactScope> {
  const choice = (await deps.scopes()).find((s) => s.key === key);
  if (!choice) throw new Refused('Choose where the file belongs: a project, a factory or the account.');
  if (choice.kind === 'account') return { kind: 'account' };
  if (choice.kind === 'factory') return { kind: 'factory', factory: choice.factoryId! };
  return { kind: 'project', project: key.slice('project:'.length) };
}

const ids = (body: Record<string, unknown>): string[] => (Array.isArray(body.ids) ? [...new Set(body.ids.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length < 100))].slice(0, 500) : []);

/**
 * Answers an Artifacts page route, or null when the path is not one:
 * - `GET /api/artifacts` the library; `POST /api/artifacts?scope&name&runnable` adds the body's bytes as the user's file.
 * - `POST /api/artifacts/remove|restore { ids }`: each one, answering those changed (Undo calls the other with them).
 * - `POST /api/artifacts/expire { ids, expires }`: when each moves to Removed, or null for never.
 * - `GET /api/artifacts/:id/view`, `GET /api/artifacts/:id/versions/:version`: the tab of the top strip.
 * - `POST /api/artifacts/:id/rename { name }`, `POST /api/artifacts/:id/runnable { runnable }`.
 */
export async function artifactLibraryRoute(
  parts: readonly string[],
  method: string,
  url: URL,
  req: IncomingMessage,
  read: () => Promise<Record<string, unknown>>,
  deps: ArtifactLibraryDeps,
  view: (record: ArtifactRecord) => Promise<ArtifactView>,
): Promise<Answer | null> {
  if (parts[1] !== 'artifacts') return null;
  try {
    if (parts.length === 2 && method === 'GET') return { status: 200, body: await artifactLibrary(deps) };
    if (parts.length === 2 && method === 'POST') {
      const declared = Number(req.headers['content-length'] ?? 0);
      if (declared > ARTIFACT_VERSION_MAX_BYTES) req.resume();
      const bytes = declared > ARTIFACT_VERSION_MAX_BYTES ? null : await readBytes(req, ARTIFACT_VERSION_MAX_BYTES);
      if (!bytes) return { status: 413, body: { error: TOO_LARGE } };
      const scope = await scopeNamed(url.searchParams.get('scope') ?? '', deps);
      const runnable = url.searchParams.get('runnable') === '1';
      const saved = await deps.store.save({ scope, name: url.searchParams.get('name') ?? '', bytes, by: { kind: 'user' }, ...(runnable ? { runnable: true } : {}) });
      return { status: 201, body: { id: saved.record.id, version: saved.version.id, created: saved.created } };
    }
    if (parts.length === 3 && method === 'POST' && (parts[2] === 'remove' || parts[2] === 'restore')) {
      const changed: string[] = [];
      const refused: string[] = [];
      for (const id of ids(await read())) {
        const record = await deps.store.get(id);
        if (!record || !reachable(record, deps)) continue;
        const was = isRemoved(record);
        if (parts[2] === 'remove' ? was : !was) continue;
        try {
          await (parts[2] === 'remove' ? deps.store.remove(id) : deps.store.restore(id));
          changed.push(id);
        } catch (error) {
          if (!(error instanceof Refused)) throw error;
          refused.push(error.message);
        }
      }
      // Some could not be restored: said, with the reason, while the rest still were.
      if (!changed.length && refused.length) return { status: 409, body: { error: refused[0] } };
      return { status: 200, body: { changed, ...(refused.length ? { refused } : {}) } };
    }
    // POST /api/artifacts/expire { ids, expires }: when each moves to Removed (ms since the epoch), or null for never. The
    // row's menu, the document and the selection bar for several at once; the answer says which changed and why not.
    if (parts.length === 3 && method === 'POST' && parts[2] === 'expire') {
      const body = await read();
      const expires = body.expires === null ? null : typeof body.expires === 'number' && Number.isFinite(body.expires) ? body.expires : undefined;
      if (expires === undefined) return { status: 400, body: { error: 'Say when it expires, as a time, or null for never.' } };
      const changed: string[] = [];
      const refused: string[] = [];
      for (const id of ids(body)) {
        const record = await deps.store.get(id);
        if (!record || !reachable(record, deps)) continue;
        try {
          if (expiresAt(await deps.store.setExpiry(id, expires)) === expires && expiresAt(record) !== expires) changed.push(id);
        } catch (error) {
          if (!(error instanceof Refused)) throw error;
          refused.push(error.message);
        }
      }
      if (!changed.length && refused.length) return { status: 409, body: { error: refused[0] } };
      return { status: 200, body: { changed, ...(refused.length ? { refused } : {}) } };
    }
    if (parts.length < 4) return null;
    const record = await deps.store.get(decodeURIComponent(parts[2]!));
    const known = parts[3] === 'preview' || parts[3] === 'view' || parts[3] === 'versions' || parts[3] === 'rename' || parts[3] === 'runnable' || parts[3] === 'link';
    if (!known) return null;
    if (!record || !reachable(record, deps)) return { status: 404, body: { error: NOT_HERE } };
    if (method === 'GET' && parts.length === 4 && parts[3] === 'view') return { status: 200, body: await view(record) };
    // GET /api/artifacts/:id/preview/:version — a thumbnail's source, from the copy here only and bounded by kind: the
    // first lines of text as data, or a picture's or a PDF's bytes for the window to draw inertly. Never downloads.
    if (method === 'GET' && parts.length === 5 && parts[3] === 'preview') {
      const version = keptVersions(record).find((v) => v.id === decodeURIComponent(parts[4]!));
      if (!version) return { status: 404, body: { error: 'That version is no longer kept.' } };
      const name = artifactName(record);
      const kind = artifactKind(name, version.mediaType);
      const preview = artifactPreviewKind(kind, version.size, deps.store.hasBytes(version));
      if (!preview) return { status: 200, body: { preview: null } };
      const bytes = await deps.store.read(record, version);
      if (preview === 'text') return { status: 200, body: { preview: 'text', markdown: kind === 'markdown', text: artifactPreview(kind === 'html' ? 'code' : kind, bytes) ?? '' } };
      return { status: 200, type: version.mediaType, bytes };
    }
    if (method === 'GET' && parts.length === 5 && parts[3] === 'versions') {
      const version = keptVersions(record).find((v) => v.id === decodeURIComponent(parts[4]!));
      if (!version) return { status: 404, body: { error: 'That version is no longer kept.' } };
      // HTML is drawn only in the sandboxed frame, from its text: never served as a page of Kestrel's own origin.
      return { status: 200, type: version.mediaType === 'text/html' ? 'text/plain; charset=utf-8' : version.mediaType, bytes: await deps.store.read(record, version) };
    }
    if (method === 'POST' && parts.length === 4 && parts[3] === 'rename') {
      const body = await read();
      const renamed = await deps.store.rename(record.id, typeof body.name === 'string' ? body.name : '');
      return { status: 200, body: { name: artifactName(renamed) } };
    }
    // The user's public link (section 15): made (POST { days }: 1, 7, 30 or none for never) or ended (DELETE). Only this
    // route makes or ends one: the window's, on a desktop; no tool, run, agent or phone has a way to.
    if (parts.length === 4 && parts[3] === 'link' && (method === 'POST' || method === 'DELETE')) {
      if (method === 'DELETE') return { status: 200, body: await deps.store.endLink(record.id) };
      const body = await read();
      const days = typeof body.days === 'number' && body.days > 0 ? body.days : null;
      return { status: 200, body: await deps.store.makeLink(record.id, days) };
    }
    if (method === 'POST' && parts.length === 4 && parts[3] === 'runnable') {
      const body = await read();
      await deps.store.setFields(record.id, { runnable: body.runnable === true });
      return { status: 200, body: { ok: true } };
    }
    return null;
  } catch (error) {
    if (error instanceof Refused) return { status: 409, body: { error: error.message } };
    throw error;
  }
}
