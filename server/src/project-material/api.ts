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
//   DELETE /api/projects/:id/files/elsewhere/:machine/:fileId         200 { file, files }: removed on that computer (held for Undo)
//   POST   /api/projects/:id/files/elsewhere/:machine/:fileId/restore 200 { file, files }: Undo of that removal
//
// Every add, removal and restore goes through the funnel (@kestrel/held: `project.fileAdd`, `project.change`), which
// carries it out here for this computer's own project, by the same handler another computer's ask reaches
// (projects/held-ops.ts). Another computer's file is named by that computer's own id for the project, so it reaches
// exactly the computer that has it.
//
// A project held on another computer is read here (project-material/across.ts); its changes are carried to a computer
// that holds it before these routes (projects/away-routes.ts).
//
// What is in the instructions or a file is never logged; a refusal says what was wrong, not what was sent.
import type { IncomingMessage } from 'node:http';
import { formatSize } from '@kestrel/agent-contract/shared/attachments';
import { PROJECT_FILE_MAX, type ProjectFile } from '@kestrel/agent-contract/shared/project-files';
import type { FileOpenAnswer } from '../file-open-api.ts';
import type { ProjectFileStore } from './files.ts';
import type { ProjectMaterial } from './material.ts';
import type { AccountMaterial } from './across.ts';
import { notHereFile } from '@kestrel/agent-contract/shared/project-material-record';
import { awayIdOfFolder, isAwayProjectId } from '@kestrel/agent-contract/shared/account-projects';
import type { ConnectOpArgs, ProjectChangeArgs } from '@kestrel/agent-contract/shared/connect-ops';
import { randomUUID } from 'node:crypto';
import { Refused } from '@kestrel/agent-contract/refused';

export type ProjectMaterialAnswer = { status: number; body?: unknown };
/** What the funnel answered (`performWhere`), and which computer carried it out (null: this one). */
export type Carried = { result: unknown; machine: string | null };

/** The file a change answered with, or null. */
const fileOf = (result: unknown): ProjectFile | null => ((result as { file?: ProjectFile } | null)?.file ?? null);

/**
 * The answer to a file change: the file, and the Files tab as this computer shows it with the change in it (never the
 * list of the computer that carried it out, which would put its files among this one's and drop every other computer's).
 */
async function changed(status: number, projectId: string, done: Carried, removed: boolean, deps: ProjectMaterialDeps): Promise<ProjectMaterialAnswer> {
  const file = fileOf(done.result);
  const files = deps.across ? await deps.across.filesViewAfter(projectId, { machine: done.machine, file, removed }) : (done.result as { files?: unknown } | null)?.files;
  return { status, body: { file, files } };
}
type ReadBody = () => Promise<Record<string, unknown>>;

export interface ProjectMaterialDeps {
  material: ProjectMaterial;
  files: ProjectFileStore;
  /** The other computers' copies (across.ts); absent: this computer's own only. */
  across?: AccountMaterial;
  /** Opens a file Kestrel keeps in this computer's default app (file-open-api.ts `openInDefaultApp`). */
  open(path: string): Promise<FileOpenAnswer>;
  /**
   * The funnel's operations a file change is carried by (`runtime.held.perform`); absent only with no agent runtime,
   * where this computer's own files are changed directly and no other computer's can be.
   */
  carry?: {
    fileAdd(args: ConnectOpArgs['project.fileAdd']): Promise<Carried>;
    change(args: ProjectChangeArgs): Promise<Carried>;
  };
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

/** An upload's bytes, at most one file's size (PROJECT_FILE_MAX); null, with the request drained, when it is larger. */
export async function uploadBytes(req: IncomingMessage): Promise<Buffer | null> {
  const declared = Number(req.headers['content-length'] ?? 0);
  if (declared > PROJECT_FILE_MAX) req.resume();
  return declared > PROJECT_FILE_MAX ? null : readBytes(req, PROJECT_FILE_MAX);
}

/** What a file over the limit is told, the limit in it. */
export const FILE_TOO_LARGE = TOO_LARGE;

async function upload(req: IncomingMessage, url: URL, projectId: string, deps: ProjectMaterialDeps): Promise<ProjectMaterialAnswer> {
  const name = url.searchParams.get('name');
  const bytes = await uploadBytes(req);
  if (!bytes) return { status: 413, body: { error: TOO_LARGE } };
  if (deps.carry) {
    // The window's add id (one per file), so an upload sent again adds the file once, as on another computer.
    const addId = url.searchParams.get('addId') || randomUUID();
    const mediaType = typeof req.headers['content-type'] === 'string' ? req.headers['content-type'].slice(0, 200) : undefined;
    return changed(201, projectId, await deps.carry.fileAdd({ projectId, addId, name: name ?? '', ...(mediaType ? { mediaType } : {}), data: bytes.toString('base64') }), false, deps);
  }
  const file = await deps.files.add(projectId, { name, mediaType: req.headers['content-type'], bytes });
  return { status: 201, body: { file, files: await deps.files.view(projectId) } };
}

/** A removal or its Undo of one of this computer's own files, through the funnel when there is one. */
async function changeFile(projectId: string, fileId: string, change: 'fileRemove' | 'fileRestore', deps: ProjectMaterialDeps): Promise<ProjectMaterialAnswer> {
  if (deps.carry) return changed(200, projectId, await deps.carry.change({ projectId, change, value: { fileId } }), change === 'fileRemove', deps);
  const file = change === 'fileRemove' ? await deps.files.remove(projectId, fileId) : await deps.files.restore(projectId, fileId);
  return { status: 200, body: { file, files: await deps.files.view(projectId) } };
}

/**
 * A removal or its Undo of another computer's file of the project: carried to exactly that computer, named by its own id
 * for the project (`machine|<computer>|<id>`), and answered with the Files tab as this computer shows it.
 */
async function changeFileThere(projectId: string, machineId: string, fileId: string, change: 'fileRemove' | 'fileRestore', deps: ProjectMaterialDeps): Promise<ProjectMaterialAnswer> {
  const copy = deps.across && deps.carry ? await deps.across.copyOn(projectId, machineId) : null;
  if (!copy || !deps.carry) return { status: 404, body: { error: 'No such file.' } };
  const done = await deps.carry.change({ projectId: awayIdOfFolder(machineId, copy.id), change, value: { fileId } });
  // Carried out on exactly that computer, whatever the funnel names.
  return changed(200, projectId, { result: done.result, machine: machineId }, change === 'fileRemove', deps);
}

/** Answers a project instructions or files route, or null when the path is not one. */
export async function projectMaterialRoute(parts: readonly string[], method: string, req: IncomingMessage, url: URL, readBody: ReadBody, deps: ProjectMaterialDeps): Promise<ProjectMaterialAnswer | null> {
  if (parts[1] !== 'projects' || parts.length < 4 || (parts[3] !== 'instructions' && parts[3] !== 'files')) return null;
  const projectId = segment(parts[2]!);
  if (projectId === null) return { status: 400, body: { error: 'The project id in the path is not valid.' } };
  // A project only another computer has: its writes were carried to a computer that holds it before this route
  // (projects/away-routes.ts); one that reaches here has none of this computer's to change.
  const opening = parts[4] === 'elsewhere' || parts[5] === 'open';
  // Another computer's file (`elsewhere`) is changed on that computer, whichever computer's project this is.
  if (method !== 'GET' && !opening && isAwayProjectId(projectId) && !(deps.carry && parts[3] === 'files' && parts.length === 4 && method === 'POST')) throw new Refused('That project is not one of this computer’s, so it has no instructions or files here to change.');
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
  if (parts[4] === 'elsewhere' && ((parts.length === 7 && method === 'DELETE') || (parts.length === 8 && method === 'POST' && parts[7] === 'restore'))) {
    const machineId = segment(parts[5]!);
    const fileId = segment(parts[6]!);
    if (machineId === null || fileId === null) return { status: 404, body: { error: 'No such file.' } };
    return changeFileThere(projectId, machineId, fileId, method === 'DELETE' ? 'fileRemove' : 'fileRestore', deps);
  }
  if (parts.length === 4 && method === 'POST') return upload(req, url, projectId, deps);
  const fileId = parts[4] ? segment(parts[4]) : null;
  if (fileId === null) return null;
  if (parts.length === 5 && method === 'DELETE') return changeFile(projectId, fileId, 'fileRemove', deps);
  if (parts.length === 6 && method === 'POST' && parts[5] === 'restore') return changeFile(projectId, fileId, 'fileRestore', deps);
  if (parts.length === 6 && method === 'POST' && parts[5] === 'open') {
    const found = await deps.files.file(projectId, fileId);
    if (!found) return { status: 404, body: { error: 'No such file.' } };
    return deps.open(found.path);
  }
  return null;
}
