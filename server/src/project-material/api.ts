// HTTP routes for a project's instructions and files (docs/designs/import.md, section 7). Shaped like
// attachments/api.ts: the caller hands over the path parts and the request, and gets an answer, or null
// when the path is not one of these. The UI's only: no Kestrel tool reaches them, so only the user
// changes what every session of a project is told. Refusals are thrown as `Refused` (409).
//
//   GET    /api/projects/:id/instructions                 200 InstructionsView (and a project only another computer has)
//   PUT    /api/projects/:id/instructions   { text }      200 { instructions }
//   GET    /api/projects/:id/files                        200 ProjectFilesView (with the other computers' files)
//   POST   /api/projects/:id/files?name=…   body: bytes   201 { file, files: ProjectFilesView }
//   DELETE /api/projects/:id/files/:fileId                200 { file, files }   (held for Undo)
//   POST   /api/projects/:id/files/:fileId/restore        200 { file, files }   (Undo of a removal)
//   POST   /api/projects/:id/files/:fileId/open           204, opened in this computer's default app for it
//   POST   /api/projects/:id/files/elsewhere/:machine/:fileId/open   204: another computer's file, read from Kestrel Connect first
//
// A project held on another computer is read here (project-material/across.ts) and changed only there: every
// change refuses, naming it.
//
// What is in the instructions or a file is never logged; a refusal says what was wrong, not what was sent.
import type { IncomingMessage } from 'node:http';
import { formatSize } from '@kestrel/agent-contract/shared/attachments';
import { PROJECT_FILE_MAX } from '@kestrel/agent-contract/shared/project-files';
import type { FileOpenAnswer } from '../file-open-api.ts';
import type { ProjectFileStore } from './files.ts';
import type { ProjectMaterial } from './material.ts';
import type { AccountMaterial } from './across.ts';
import { changedThereText, notHereFile } from '@kestrel/agent-contract/shared/project-material-record';
import { isAwayProjectId } from '@kestrel/agent-contract/shared/account-projects';
import { Refused } from '@kestrel/agent-contract/refused';

export type ProjectMaterialAnswer = { status: number; body?: unknown };
type ReadBody = () => Promise<Record<string, unknown>>;

export interface ProjectMaterialDeps {
  material: ProjectMaterial;
  files: ProjectFileStore;
  /** The other computers' copies (across.ts); absent: this computer's own only. */
  across?: AccountMaterial;
  /** Opens a file Kestrel keeps in this computer's default app (file-open-api.ts `openInDefaultApp`). */
  open(path: string): Promise<FileOpenAnswer>;
}

const TOO_LARGE = `That file is larger than ${formatSize(PROJECT_FILE_MAX)}, the most one file can be.`;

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

function segment(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

async function upload(req: IncomingMessage, url: URL, projectId: string, deps: ProjectMaterialDeps): Promise<ProjectMaterialAnswer> {
  const name = url.searchParams.get('name');
  const declared = Number(req.headers['content-length'] ?? 0);
  if (declared > PROJECT_FILE_MAX) req.resume();
  const bytes = declared > PROJECT_FILE_MAX ? null : await readBytes(req, PROJECT_FILE_MAX);
  if (!bytes) return { status: 413, body: { error: TOO_LARGE } };
  const file = await deps.files.add(projectId, { name, mediaType: req.headers['content-type'], bytes });
  return { status: 201, body: { file, files: await deps.files.view(projectId) } };
}

/** Answers a project instructions or files route, or null when the path is not one. */
export async function projectMaterialRoute(parts: readonly string[], method: string, req: IncomingMessage, url: URL, readBody: ReadBody, deps: ProjectMaterialDeps): Promise<ProjectMaterialAnswer | null> {
  if (parts[1] !== 'projects' || parts.length < 4 || (parts[3] !== 'instructions' && parts[3] !== 'files')) return null;
  const projectId = segment(parts[2]!);
  if (projectId === null) return { status: 400, body: { error: 'The project id in the path is not valid.' } };
  // A project only another computer has is changed there: said by name, before anything else is looked at.
  const opening = parts[4] === 'elsewhere' || parts[5] === 'open';
  if (method !== 'GET' && !opening && isAwayProjectId(projectId)) throw new Refused((await deps.across?.instructionsView(projectId))?.readOnly ?? changedThereText([]));
  if (parts[3] === 'instructions' && parts.length === 4) {
    if (method === 'GET') {
      const view = deps.across ? await deps.across.instructionsView(projectId) : { instructions: await deps.material.instructions(projectId) };
      return view ? { status: 200, body: view } : { status: 404, body: { error: 'No such project.' } };
    }
    if (method === 'PUT') return { status: 200, body: { instructions: await deps.material.setInstructions(projectId, (await readBody()).text) } };
    return null;
  }
  if (parts[3] !== 'files') return null;
  if (parts.length === 4 && method === 'GET') {
    const view = deps.across ? await deps.across.filesView(projectId) : await deps.files.view(projectId);
    return view ? { status: 200, body: view } : { status: 404, body: { error: 'No such project.' } };
  }
  if (parts.length === 8 && method === 'POST' && parts[4] === 'elsewhere' && parts[7] === 'open') {
    const machineId = segment(parts[5]!);
    const fileId = segment(parts[6]!);
    if (!deps.across || machineId === null || fileId === null) return { status: 404, body: { error: 'No such file.' } };
    const path = await deps.across.elsewherePath(projectId, machineId, fileId);
    return path ? deps.open(path) : { status: 409, body: { error: notHereFile } };
  }
  if (parts.length === 4 && method === 'POST') return upload(req, url, projectId, deps);
  const fileId = parts[4] ? segment(parts[4]) : null;
  if (fileId === null) return null;
  if (parts.length === 5 && method === 'DELETE') {
    const file = await deps.files.remove(projectId, fileId);
    return { status: 200, body: { file, files: await deps.files.view(projectId) } };
  }
  if (parts.length === 6 && method === 'POST' && parts[5] === 'restore') {
    const file = await deps.files.restore(projectId, fileId);
    return { status: 200, body: { file, files: await deps.files.view(projectId) } };
  }
  if (parts.length === 6 && method === 'POST' && parts[5] === 'open') {
    const found = await deps.files.file(projectId, fileId);
    if (!found) return { status: 404, body: { error: 'No such file.' } };
    return deps.open(found.path);
  }
  return null;
}
