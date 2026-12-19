// Another computer's project files, read from Kestrel Connect (docs/designs/import.md, section 7; issue 92).
// A computer that holds attachments writes each of its projects' files as a sealed record of its own
// (project-sync.ts); this reads the ones a session here or the Files tab needs into a folder of Kestrel's own,
//   <data>/project-files-held/<one folder per computer and project>/<name>
// which a session of the project may read and never write (runtime/agent-options.ts refuses an edit there).
//
// - Only on demand: a session starting in the project, or Open on the Files tab. Nothing is polled.
// - A file is taken only when its bytes have the SHA-256 the project's record (read from the computer the
//   service names as its writer, project-sync.ts) says: anything else another device wrote under the id is
//   dropped. Names are the record's, already checked to be plain file names (`asMaterialRecord`).
// - What is no longer in that computer's list is deleted from the folder when it is read again.
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openRecord, tagOf } from '../account-key.ts';
import { projectFileLabel, type HeldFile, type MaterialThere } from '@kestrel/agent-contract/shared/project-material-record';
import type { ReadyKey } from './account-keys.ts';
import type { HeldApi } from './held-api.ts';

export interface HeldFilesDeps {
  /** The service, when the link is up; null otherwise. */
  api(): HeldApi | null;
  key(): ReadyKey | null;
  keyFor(generation: number): Buffer;
  /** Kestrel's data folder. */
  dataDir: string;
}

/** Another computer's files of one project as they are here: the folder, and the names that are in it. */
export interface FilesHere {
  dir: string;
  names: string[];
}

const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

/** The root every other computer's files are read into. */
export const heldFilesRoot = (dataDir: string): string => join(dataDir, 'project-files-held');

/** The folder one computer's project is read into: a hash of the two ids, so nothing another computer sends becomes a path. */
export const heldFilesDir = (dataDir: string, machineId: string, projectId: string): string => join(heldFilesRoot(dataDir), createHash('sha256').update(`${machineId}|${projectId}`).digest('hex').slice(0, 24));

function entries(dir: string): string[] {
  try {
    return statSync(dir).isDirectory() ? readdirSync(dir) : [];
  } catch {
    return [];
  }
}

export class HeldProjectFiles {
  private generation = 0;
  constructor(private readonly deps: HeldFilesDeps) {}

  dir(machineId: string, projectId: string): string {
    return heldFilesDir(this.deps.dataDir, machineId, projectId);
  }

  /** Whether a file is here already with the bytes the record says. */
  private async here(path: string, file: HeldFile): Promise<boolean> {
    try {
      if (statSync(path).size !== file.size) return false;
      return sha(await readFile(path)) === file.sha256;
    } catch {
      return false;
    }
  }

  /**
   * The files of one computer's project that it holds on the service, read into their folder here (the ones
   * already here with the right bytes are not read again). Files it withheld, and any the service does not
   * have or that do not match, are left out; with the link down, only what is here already.
   */
  async read(there: MaterialThere, only?: ReadonlySet<string>): Promise<FilesHere> {
    const generation = this.generation;
    const dir = this.dir(there.machine.id, there.projectId);
    const listed = there.material.files.filter((f) => !f.withheld && f.sha256);
    const wanted = only ? listed.filter((f) => only.has(f.id)) : listed;
    // A file no longer in that computer's list goes from here.
    const names = new Set(listed.map((f) => f.name));
    for (const entry of entries(dir)) if (!names.has(entry)) rmSync(join(dir, entry), { recursive: true, force: true });
    const missing: HeldFile[] = [];
    for (const file of wanted) if (!(await this.here(join(dir, file.name), file))) missing.push(file);
    if (generation !== this.generation) return { dir, names: [] };
    const api = this.deps.api();
    const key = this.deps.key();
    if (missing.length > 0 && api && key && there.material.filesHeld) await this.fetch(api, key, there, dir, missing);
    if (generation !== this.generation) return { dir, names: [] };
    const present = new Set(entries(dir));
    return { dir, names: wanted.filter((f) => present.has(f.name)).map((f) => f.name) };
  }

  private async fetch(api: HeldApi, key: ReadyKey, there: MaterialThere, dir: string, files: readonly HeldFile[]): Promise<void> {
    const byId = new Map(files.map((f) => [tagOf(key.idKey, projectFileLabel(there.machine.id, there.projectId, f.id)), f]));
    for (const record of await api.readRecords([...byId.keys()])) {
      const file = byId.get(record.id);
      if (!file || !record.body) continue;
      try {
        const opened = openRecord(this.deps.keyFor(record.generation), record.body, 'record', record.id, record.generation) as Record<string, unknown>;
        if (opened.kind !== 'project-file' || typeof opened.data !== 'string') continue;
        const bytes = Buffer.from(opened.data, 'base64');
        if (sha(bytes) !== file.sha256) continue;
        mkdirSync(dir, { recursive: true });
        const part = join(dir, `.${file.id}.part`);
        writeFileSync(part, bytes);
        renameSync(part, join(dir, file.name));
      } catch {
        // Not something this account's key opens, or not written: left out.
      }
    }
  }

  forget(): void {
    this.generation++;
    this.prune(new Set());
  }

  /** The folders of computers' projects no longer listed go (`keep` is the folders still wanted). Signed out: `keep` empty. */
  prune(keep: ReadonlySet<string>): void {
    const root = heldFilesRoot(this.deps.dataDir);
    for (const entry of entries(root)) if (!keep.has(join(root, entry))) rmSync(join(root, entry), { recursive: true, force: true });
  }
}
