// Projects across the account's computers, the desk's side (docs/designs/account-sessions.md, sections
// 5.2 and 10; Matt, 2026-11-25): this computer writes one sealed record per project it has into the list
// `projects` (`ProjectUploader`, called from the held pass), and reads every other computer's into its
// replica (`ProjectSync`), so each computer lists the same projects whether or not it has their files.
//
// - Nothing is polled. The reader runs when the link comes up, when the service says `changed`, and when
//   the account's devices change, as the heads' reader does. With no account there is no key: nothing runs.
// - Only a computer in the keyring this one accepted may say it has a project, only under the record id
//   its project makes, and only as the writer the service names. Opening it at all proves the key.
// - A project kept off Kestrel Connect is never written, and one switched to kept off is deleted.
// - Records name the writer's own project id: two computers' clones of one repository are two records,
//   and one project in the list (account-view.ts matches them by repository key).
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import type { AccountProjects, HeldProject } from '../../account-projects.ts';
import type { Project } from '@kestrel/agent-contract/model';
import { asProjectRecord, projectLabel, projectRecordOf, PROJECTS_LIST } from '@kestrel/agent-contract/shared/account-projects';
import type { Machine } from '@kestrel/agent-contract/shared/machines';
import { materialRecordOf, PROJECT_FILES_LIST, projectFileLabel } from '@kestrel/agent-contract/shared/project-material-record';
import type { ProjectInstructions } from '@kestrel/agent-contract/shared/project-instructions';
import type { ProjectFile } from '@kestrel/agent-contract/shared/project-files';
import { openRecord, sealRecord, tagOf } from '../account-key.ts';
import type { ReadyKey } from './account-keys.ts';
import type { HeldApi } from './held-api.ts';
import { WHOLE_AFTER_MS } from './replica-sync.ts';
import { ServiceRefusal } from './service.ts';
import type { Background } from '../../background/registry.ts';
import { Runner, type Timers } from '../../background/runner.ts';

const hash = (text: string) => createHash('sha256').update(text).digest('base64url').slice(0, 22);
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What one upload is given by the held pass. */
export interface ProjectUpload {
  api: HeldApi;
  key: ReadyKey;
  desk: Machine;
  /** This computer's projects (not archived ones: archiving is the arrangement's, issue 51). */
  projects: readonly Project[];
  keptOff: readonly string[];
  repos(projectId: string): Promise<string[]>;
  /** Each git folder's `origin` key by path, so the record says which repository each folder is (absent: not said). */
  origins?(projectId: string): Promise<ReadonlyMap<string, string | null>>;
  /** The project's instructions as stored (a clearing included), its files, and which of them have a key shape in them; absent: none travel. */
  material?(projectId: string): Promise<ProjectMaterialNow>;
  /** A file's bytes; null when it is not there. */
  fileBytes?(projectId: string, fileId: string): Promise<Buffer | null>;
  /** Whether attachments are held (Settings → Connections): the files' bytes travel only then. */
  attachments?: boolean;
  /** The preferences as they are now, read again before each record and file is sent; absent: `keptOff` and `attachments` hold for the whole pass. */
  prefsNow?(): { keptOff: readonly string[]; attachments: boolean };
  /** The held pass's own write (held.ts `put`): its usage, its "too big" and its "full". False: skipped. */
  put?(id: string, value: unknown, project: string, list: string): Promise<boolean>;
}

/** What of a project's material the held pass reads to seal it. */
export interface ProjectMaterialNow {
  instructions: ProjectInstructions | null;
  files: readonly ProjectFile[];
  withheld: ReadonlySet<string>;
}

/** The most one file's bytes can be to be held: the attachment limit. */
export const HELD_PROJECT_FILE_MAX = 20 * 1024 * 1024;

/**
 * Writes this computer's project records: every one once a run (the first pass after starting, or after
 * the key or device changed), then only the ones whose record would differ, and deletes the ones this
 * computer wrote that it no longer has or keeps off.
 */
export class ProjectUploader {
  private sent = new Map<string, string>();
  private scope: string | null = null;
  private reconciled = false;
  /** A service from before the change feed refuses a listed record: not tried again this run. */
  private refused = false;
  /** The file records this computer holds now, by record id. */
  private files = new Set<string>();
  private filesReconciled = false;

  constructor(private readonly home: string = homedir()) {}

  async pass(upload: ProjectUpload): Promise<void> {
    const { api, key, desk, projects, keptOff, repos, origins } = upload;
    if (this.refused) return;
    const tag = (label: string) => tagOf(key.idKey, label);
    const scope = `${desk.id}|${tag('scope')}`;
    if (scope !== this.scope) {
      this.scope = scope;
      this.sent = new Map();
      this.reconciled = false;
      this.files = new Set();
      this.filesReconciled = false;
    }
    const off = new Set(keptOff);
    const want = new Map<string, { project: Project; content: ReturnType<typeof projectRecordOf> }>();
    const materials = new Map<string, ProjectMaterialNow>();
    for (const project of projects) {
      if (off.has(project.id)) continue;
      const now = await upload.material?.(project.id);
      if (now) materials.set(project.id, now);
      const material = now ? materialRecordOf(now.instructions, now.files, now.withheld, upload.attachments === true) : undefined;
      want.set(tag(projectLabel(project.id)), { project, content: projectRecordOf(project, await repos(project.id), desk, this.home, await origins?.(project.id), material) });
    }
    const list = tag(PROJECTS_LIST);
    if (!this.reconciled) {
      // Records this computer wrote before (a project deleted or kept off while Kestrel was closed) go.
      let feed;
      try {
        feed = await api.changes(list, 0);
      } catch (error) {
        if (this.oldService(error)) return;
        throw error;
      }
      for (const c of feed.changes) if (!c.deleted && c.writer === desk.id && !want.has(c.id)) await this.remove(api, c.id);
      this.reconciled = true;
    }
    for (const [id, { project, content }] of want) {
      const h = hash(JSON.stringify(content));
      if (this.sent.get(id) === h) continue;
      if (upload.prefsNow?.().keptOff.includes(project.id)) continue;
      try {
        await api.putRecord(id, { generation: key.generation, session: null, project: tag(`project|${desk.id}|${project.id}`), list, body: sealRecord(key.adk, 'record', id, key.generation, content) });
      } catch (error) {
        if (this.oldService(error)) return;
        throw error;
      }
      this.sent.set(id, h);
    }
    for (const id of [...this.sent.keys()]) {
      if (want.has(id)) continue;
      await this.remove(api, id);
      this.sent.delete(id);
    }
    await this.passFiles(upload, materials, tag);
  }

  /**
   * The files' bytes, only while attachments are held: each one once (a file's bytes never change under its id),
   * none with a key shape in it, none over the attachment limit; the ones this computer holds that are no longer
   * wanted (removed, the switch turned off, the project kept off or gone) are deleted.
   */
  private async passFiles({ api, desk, attachments, fileBytes, put, prefsNow }: ProjectUpload, materials: ReadonlyMap<string, ProjectMaterialNow>, tag: (label: string) => string): Promise<void> {
    if (!put || !fileBytes) return;
    const list = tag(PROJECT_FILES_LIST);
    const want = new Map<string, { projectId: string; file: ProjectFile }>();
    if (attachments) {
      for (const [projectId, now] of materials) for (const file of now.files) if (!now.withheld.has(file.id) && file.size <= HELD_PROJECT_FILE_MAX) want.set(tag(projectFileLabel(desk.id, projectId, file.id)), { projectId, file });
    }
    if (!this.filesReconciled) {
      // What this computer held before it started (or before the key changed): kept when still wanted, else deleted.
      let feed;
      try {
        feed = await api.changes(list, 0);
      } catch (error) {
        if (this.oldService(error)) return;
        throw error;
      }
      for (const c of feed.changes) {
        if (c.deleted || c.writer !== desk.id) continue;
        if (want.has(c.id)) this.files.add(c.id);
        else await this.remove(api, c.id);
      }
      this.filesReconciled = true;
    }
    for (const [id, { projectId, file }] of want) {
      if (this.files.has(id)) continue;
      const bytes = await fileBytes(projectId, file.id);
      if (!bytes || bytes.length > HELD_PROJECT_FILE_MAX) continue;
      // Switched off, or the project kept off, since the pass began: not sent (the next pass deletes what is no longer wanted).
      const now = prefsNow?.();
      if (now && (!now.attachments || now.keptOff.includes(projectId))) continue;
      const body = { v: 1, kind: 'project-file', projectId, id: file.id, name: file.name, type: file.mediaType, sha256: file.sha256, data: bytes.toString('base64') };
      if (await put(id, body, tag(`project|${desk.id}|${projectId}`), list)) this.files.add(id);
    }
    for (const id of [...this.files]) {
      if (want.has(id)) continue;
      await this.remove(api, id);
      this.files.delete(id);
    }
  }

  private async remove(api: HeldApi, id: string): Promise<void> {
    await api.deleteRecord(id).catch((error: unknown) => {
      if (!(error instanceof ServiceRefusal && error.status === 404)) throw error;
    });
  }

  private oldService(error: unknown): boolean {
    if (!(error instanceof ServiceRefusal && (error.status === 400 || error.status === 404))) return false;
    this.refused = true;
    console.error(`[kestrel] Kestrel Connect does not take project records yet, so other computers will list only the projects that have sessions: ${message(error)}`);
    return true;
  }
}

export interface ProjectSyncDeps {
  store: AccountProjects;
  /** The service, when the link is up; null otherwise. */
  api(): HeldApi | null;
  key(): ReadyKey | null;
  keyFor(generation: number): Buffer;
  desk(): { id: string } | null;
  /** The account's other computers that are in the keyring this computer accepted. */
  machines(): Machine[];
  now?(): number;
  /** The server's background registry (workspace.background); absent in a test of this alone. */
  registry?: Background | null;
  timers?: Timers;
}

/** Reads the other computers' project records into the replica, as `ReplicaSync` reads heads. */
export class ProjectSync {
  /** One pass at a time; one asked for during one runs after it. */
  private readonly runner: Runner;

  constructor(private readonly deps: ProjectSyncDeps) {
    this.runner = new Runner({ name: 'project-sync', answer: 'under-way', failure: "could not read the account's projects", pass: () => this.pass(), registry: deps.registry ?? null, ...(deps.timers ? { timers: deps.timers } : {}) });
  }

  kick(): void {
    void this.runner.run();
  }

  run(): Promise<void> {
    return this.runner.run();
  }

  /** Resolves when nothing is running or queued. */
  settled(): Promise<void> {
    return this.runner.settled();
  }

  private async pass(): Promise<void> {
    const api = this.deps.api();
    const key = this.deps.key();
    const desk = this.deps.desk();
    if (!api || !key || !desk) return;
    const now = this.deps.now?.() ?? Date.now();
    const tag = (label: string) => tagOf(key.idKey, label);
    const machines = new Map(this.deps.machines().filter((m) => m.id !== desk.id).map((m) => [m.id, m]));
    const members = [...machines.keys()];
    const scope = `${desk.id}|${tag('scope')}`;
    const mark = await this.deps.store.feedMark();
    const known = new Set(Array.isArray(mark?.members) ? mark.members : []);
    const joined = members.some((id) => !known.has(id));
    const since = mark && mark.scope === scope && now - mark.at < WHOLE_AFTER_MS && !joined ? mark.seq : 0;

    const feed = await api.changes(tag(PROJECTS_LIST), since);
    const last = new Map(feed.changes.map((c) => [c.id, c]));
    const written = [...last.values()].filter((c) => !c.deleted && c.writer !== desk.id);
    const writers = new Map(written.map((c) => [c.id, c.writer]));
    const projects: HeldProject[] = [];
    for (const record of written.length > 0 ? await api.readRecords(written.map((c) => c.id)) : []) {
      if (!record.body) continue;
      try {
        const project = asProjectRecord(openRecord(this.deps.keyFor(record.generation), record.body, 'record', record.id, record.generation));
        if (!project) continue;
        const machine = machines.get(project.machine.id);
        // Only a computer of the keyring, as the writer the service names, under its project's own record.
        if (!machine || writers.get(record.id) !== machine.id || record.id !== tag(projectLabel(project.id))) continue;
        projects.push({ record: record.id, project: { ...project, machine: { id: machine.id, name: project.machine.name || machine.name } } });
      } catch {
        // Not something this account's key opens: left out.
      }
    }
    const gone = [...last.values()].filter((c) => c.deleted).map((c) => c.id);
    await this.deps.store.apply({ projects, gone, members, whole: since === 0, mark: { seq: feed.next, at: now, scope, members } });
  }

  /** Signed out: nothing of the account stays. */
  async forget(): Promise<void> {
    await this.runner.passEnded();
    await this.deps.store.clear();
  }

  async close(): Promise<void> {
    await this.runner.close();
  }
}
