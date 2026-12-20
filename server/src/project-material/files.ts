// Where a project's files are kept, under Kestrel's data folder (docs/designs/import.md, section 7):
//   project-files/<projectId>/<name>            the files there now: the folder every session of the project may read
//   project-files-removed/<projectId>/<fileId>  a file just removed, held while its removal can be undone
// Nothing is written into the project's own folders. What is said about each file (name, size, when it
// was added, its SHA-256) is its row, kept by ProjectMaterial through the persistence facade apart from
// the bytes. Only the user adds and removes: the routes (api.ts) and an import call these functions; no
// Kestrel tool does, and an agent's edit into the folder is refused (runtime/agent-options.ts).
//
// Remove can be undone (CLAUDE.md, "A toast says what was done, and Undo takes it back"): the bytes move
// out of the readable folder and the row is marked, and `restore` is the same move back. A removed file
// is deleted for good once REMOVED_HOLD_MS has passed, longer than the toast that offers Undo stays.
import { createHash, randomUUID } from 'node:crypto';
import { constants, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import { mediaTypeOf } from '../attachments/naming.ts';
import { fileNameProblem, fileSizeProblem, filesTotal, PROJECT_FILES_MAX, uniqueFileName, type ProjectFile, type ProjectFileRow, type ProjectFilesView } from '@kestrel/agent-contract/shared/project-files';
import { UNDO_TOAST_MS } from '../shared/toasts.ts';
import { holdsKey } from '@kestrel/agent-contract/shared/project-material-record';
import { Refused } from '@kestrel/agent-contract/refused';
import { shownFile, type ProjectMaterial } from './material.ts';

/** How long a removed file is held for Undo: well past the toast that offers it. */
export const REMOVED_HOLD_MS = 4 * UNDO_TOAST_MS;

/** Project ids as stored (uuids; sample data and tests use short words). A project only another computer has never has files here. */
const PROJECT_ID = /^[\w-]{1,100}$/;
const FILE_ID = /^[A-Za-z0-9-]{1,64}$/;

/** The folder a project's files are in, from Kestrel's data folder alone: a worker node finds it the same way. */
export function projectFilesDir(dataDir: string, projectId: string): string {
  if (!PROJECT_ID.test(projectId)) throw new Refused('That project id is not one Kestrel makes.');
  return join(dataDir, 'project-files', projectId);
}

/** Why a file is not opened or sent when its bytes on disk are no longer the ones it was added with. */
export const CHANGED_ON_DISK = 'This file changed on disk since it was added, so Kestrel does not open it or send it anywhere. Remove it and add it again.';

/** What a file on disk is now, cheaply: the same while nothing has written to it. */
const signatureOf = (s: { dev: number; ino: number; size: number; mtimeMs: number; ctimeMs: number }): string => `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`;

/**
 * The bytes at `path` when it is a regular file (never through a link) whose SHA-256 is `sha256`; else
 * null. Read through one descriptor, so what is hashed is what is answered.
 */
async function readVerified(path: string, sha256: string): Promise<{ bytes: Buffer; signature: string } | null> {
  try {
    if (!(await lstat(path)).isFile()) return null;
    // Where the platform has it, the open itself refuses a link put there since.
    const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const stats = await handle.stat();
      if (!stats.isFile()) return null;
      const bytes = await handle.readFile();
      return createHash('sha256').update(bytes).digest('hex') === sha256 ? { bytes, signature: signatureOf(stats) } : null;
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

/** What a file being added says about itself. */
export interface NewProjectFile {
  name: unknown;
  mediaType?: string;
  bytes: Buffer;
}

export class ProjectFileStore {
  private readonly removedRoot: string;
  /** One change at a time, so two adds cannot both pass the total. */
  private tail: Promise<unknown> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Whether a file's bytes have a key shape in them, by SHA-256: a file is read for it once while Kestrel runs. */
  private readonly keyShaped = new Map<string, boolean>();
  /** The file on disk as it was when its bytes were last found to be its row's, by path: not hashed again while unchanged. */
  private readonly verified = new Map<string, string>();

  constructor(
    private readonly dataDir: string,
    private readonly material: ProjectMaterial,
    private readonly clock: () => number = Date.now,
  ) {
    this.removedRoot = join(dataDir, 'project-files-removed');
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.then(work);
    this.tail = run.catch(() => undefined);
    return run;
  }

  dir(projectId: string): string {
    return projectFilesDir(this.dataDir, projectId);
  }

  private heldPath(projectId: string, fileId: string): string {
    return join(this.removedRoot, projectId, fileId);
  }

  /** What the Files tab shows. */
  async view(projectId: string): Promise<ProjectFilesView> {
    this.dir(projectId);
    const files = await this.material.files(projectId);
    return { files, total: filesTotal(files), max: PROJECT_FILES_MAX };
  }

  /**
   * Add a file to the project. Refused, with the reason, for a name that is not a plain file name, an
   * empty file, one over the attachment limit, or one that would take the project past PROJECT_FILES_MAX.
   * A name the project already has gets " (2)" before its extension. What an import calls too. `addKey` names the add
   * (`project.fileAdd`'s add id with who asked): the same key again answers the file that add made, whatever its name
   * became, and makes no other; it is kept on the row, so this holds after a restart too.
   */
  add(projectId: string, upload: NewProjectFile, addKey?: string): Promise<ProjectFile> {
    return this.serial(async () => {
      if (addKey) {
        const made = (await this.material.rows(projectId)).find((f) => f.addKey === addKey);
        if (made) return shownFile(made);
      }
      const dir = this.dir(projectId);
      const given = typeof upload.name === 'string' ? upload.name.trim() : upload.name;
      const problem = fileNameProblem(given);
      if (problem) throw new Refused(problem);
      await this.material.projectName(projectId);
      const live = await this.material.files(projectId);
      const tooBig = fileSizeProblem(upload.bytes.length, filesTotal(live));
      if (tooBig) throw new Refused(tooBig);
      // A name on disk counts as taken too, so nothing there is ever written over.
      const name = uniqueFileName(given as string, [...live.map((f) => f.name), ...entries(dir)]);
      const row: ProjectFile = { id: randomUUID(), name, size: upload.bytes.length, mediaType: mediaTypeOf(name, upload.mediaType, upload.bytes), addedAt: this.clock(), sha256: createHash('sha256').update(upload.bytes).digest('hex') };
      mkdirSync(dir, { recursive: true });
      const path = join(dir, name);
      writeFileSync(path, upload.bytes, { flag: 'wx' });
      try {
        await this.material.putRow(projectId, addKey ? { ...row, addKey } : row);
      } catch (error) {
        rmSync(path, { force: true });
        throw error;
      }
      this.keyShaped.set(row.sha256, holdsKey(upload.bytes.toString('utf8')));
      this.material.changed(projectId);
      return row;
    });
  }

  /** Remove a file: it leaves the folder at once and is held for Undo (`restore`). */
  remove(projectId: string, fileId: string): Promise<ProjectFile> {
    return this.serial(async () => {
      const row = await this.liveRow(projectId, fileId);
      const held = this.heldPath(projectId, fileId);
      mkdirSync(join(this.removedRoot, projectId), { recursive: true });
      const path = join(this.dir(projectId), row.name);
      if (existsSync(path)) renameSync(path, held);
      await this.material.putRow(projectId, { ...row, removedAt: this.clock() });
      this.purgeLater();
      this.material.changed(projectId);
      return shownFile(row);
    });
  }

  /** Undo a removal: the file goes back, under its name (or " (2)" when another file took it meanwhile). */
  restore(projectId: string, fileId: string): Promise<ProjectFile> {
    return this.serial(async () => {
      if (!FILE_ID.test(fileId)) throw new Refused('No such file.');
      const row = (await this.material.rows(projectId)).find((f) => f.id === fileId);
      if (!row) throw new Refused('That file was removed for good, so it cannot be put back.');
      if (row.removedAt === undefined) return shownFile(row);
      const held = this.heldPath(projectId, fileId);
      if (!existsSync(held)) throw new Refused('That file was removed for good, so it cannot be put back.');
      const live = await this.material.files(projectId);
      const tooBig = fileSizeProblem(row.size, filesTotal(live));
      if (tooBig) throw new Refused(tooBig);
      const back: ProjectFile = { ...shownFile(row), name: uniqueFileName(row.name, [...live.map((f) => f.name), ...entries(this.dir(projectId))]) };
      mkdirSync(this.dir(projectId), { recursive: true });
      renameSync(held, join(this.dir(projectId), back.name));
      // The row keeps the add that made it, so that add sent again still finds it.
      await this.material.putRow(projectId, row.addKey ? { ...back, addKey: row.addKey } : back);
      this.material.changed(projectId);
      return back;
    });
  }

  /** A row there now and where its bytes would be, or null. */
  private async located(projectId: string, fileId: string): Promise<{ file: ProjectFile; path: string } | null> {
    if (!FILE_ID.test(fileId)) return null;
    const file = (await this.material.files(projectId)).find((f) => f.id === fileId);
    return file ? { file, path: join(this.dir(projectId), file.name) } : null;
  }

  /** The bytes on disk, only while they are a regular file with the row's SHA-256. */
  private async checked(path: string, file: ProjectFile): Promise<Buffer | null> {
    const read = await readVerified(path, file.sha256);
    if (read) this.verified.set(path, read.signature);
    else this.verified.delete(path);
    return read?.bytes ?? null;
  }

  /**
   * A file there now and where its bytes are, for Open; null when it is not there. Refused with the reason
   * when what is on disk is not what was added (other bytes, or a link put in its place).
   */
  async file(projectId: string, fileId: string): Promise<{ file: ProjectFile; path: string } | null> {
    const found = await this.located(projectId, fileId);
    if (!found || !existsSync(found.path)) return null;
    if (!(await this.checked(found.path, found.file))) throw new Refused(CHANGED_ON_DISK);
    return found;
  }

  /** A file's bytes, or null when it is not there or they are not the ones it was added with. */
  async bytes(projectId: string, fileId: string): Promise<Buffer | null> {
    const found = await this.located(projectId, fileId);
    return found ? this.checked(found.path, found.file) : null;
  }

  /** Whether the file on disk is still the one it was added with: hashed again only when it changed since it last was. */
  private async unchanged(projectId: string, file: ProjectFile): Promise<boolean> {
    const path = join(this.dir(projectId), file.name);
    try {
      const stats = await lstat(path);
      if (stats.isFile() && this.verified.get(path) === signatureOf(stats)) return true;
    } catch {
      return false;
    }
    return (await this.checked(path, file)) !== null;
  }

  /**
   * The ids of the project's files with a key shape in them (shared/project-material-record.ts `holdsKey`):
   * never held on Kestrel Connect, and said so on the Files tab. A file is read once while Kestrel runs; one
   * that cannot be read, or whose bytes on disk are no longer the ones it was added with, counts as holding
   * a key, so it is not sent either.
   */
  async withheld(projectId: string, files: readonly ProjectFile[]): Promise<Set<string>> {
    const out = new Set<string>();
    for (const file of files) {
      if (!(await this.unchanged(projectId, file))) {
        out.add(file.id);
        continue;
      }
      let shaped = this.keyShaped.get(file.sha256);
      if (shaped === undefined) {
        const bytes = await this.bytes(projectId, file.id);
        shaped = bytes === null || holdsKey(bytes.toString('utf8'));
        if (bytes !== null) this.keyShaped.set(file.sha256, shaped);
      }
      if (shaped) out.add(file.id);
    }
    return out;
  }

  private async liveRow(projectId: string, fileId: string): Promise<ProjectFileRow> {
    const row = FILE_ID.test(fileId) ? (await this.material.rows(projectId)).find((f) => f.id === fileId && f.removedAt === undefined) : undefined;
    if (!row) throw new Refused('No such file.');
    return row;
  }

  /** What the standing instruction names: the folder and the files' names. Null when the project has none. */
  async brief(projectId: string): Promise<{ dir: string; names: string[] } | null> {
    if (!PROJECT_ID.test(projectId)) return null;
    const files = await this.material.files(projectId);
    return files.length ? { dir: this.dir(projectId), names: files.map((f) => f.name) } : null;
  }

  private purgeLater(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.purge().catch(() => undefined);
    }, REMOVED_HOLD_MS + 1_000);
    this.timer.unref?.();
  }

  /**
   * Delete for good what can no longer be undone: removed files past REMOVED_HOLD_MS, the folders of
   * projects that are gone, and anything in a project's folder that is not one of its files (a write cut
   * off part way). Run when the server starts and after a removal.
   */
  purge(): Promise<void> {
    return this.serial(async () => {
      const now = this.clock();
      const ids = new Set(await this.material.projectIds());
      let waiting = false;
      for (const projectId of ids) {
        if (!PROJECT_ID.test(projectId)) continue;
        const rows = await this.material.rows(projectId);
        for (const row of rows) {
          if (row.removedAt === undefined) continue;
          if (now - row.removedAt < REMOVED_HOLD_MS) {
            waiting = true;
            continue;
          }
          rmSync(this.heldPath(projectId, row.id), { force: true });
          await this.material.deleteRow(projectId, row.id);
        }
        const names = new Set(rows.filter((r) => r.removedAt === undefined).map((r) => r.name));
        const dir = this.dir(projectId);
        for (const entry of entries(dir)) if (!names.has(entry)) rmSync(join(dir, entry), { recursive: true, force: true });
        const held = join(this.removedRoot, projectId);
        const heldIds = new Set(rows.filter((r) => r.removedAt !== undefined).map((r) => r.id));
        for (const entry of entries(held)) if (!heldIds.has(entry)) rmSync(join(held, entry), { recursive: true, force: true });
      }
      for (const root of [join(this.dataDir, 'project-files'), this.removedRoot]) for (const entry of entries(root)) if (!ids.has(entry)) rmSync(join(root, entry), { recursive: true, force: true });
      if (waiting) this.purgeLater();
    });
  }
}

/** The names in a folder; none when it is not there. */
function entries(dir: string): string[] {
  try {
    return statSync(dir).isDirectory() ? readdirSync(dir) : [];
  } catch {
    return [];
  }
}
