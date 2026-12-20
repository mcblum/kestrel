// A project's instructions and files as this computer sees them across the account (docs/designs/import.md,
// section 7, "Across computers"; issue 92): its own (material.ts, files.ts) and the copies the account's
// other computers sealed into their records of the same project (shared/project-material-record.ts), read
// from the replica the project sync keeps (account-projects.ts). One place answers both tabs and builds
// what a session is told, so a window, a worker node and a session started from a phone get the same.
//
// - Which other computers have the project is the view's own answer (account-view.ts): `alsoOn` for a project
//   of this computer, `elsewhere.machines` for one only they have. Nothing here matches repositories again.
// - Instructions: the later edit wins (`laterInstructions`). Files: this computer's own, then every other
//   computer's that this one does not have (by SHA-256), read from Kestrel Connect when that computer holds
//   them, else named as being there.
// - A change to a file or the instructions is carried to the computer that has them (projects/held-ops.ts).
import { join } from 'node:path';
import type { Project } from '@kestrel/agent-contract/model';
import { isAwayProjectId } from '@kestrel/agent-contract/shared/account-projects';
import type { AccountProjects } from '../account-projects.ts';
import type { Workspace } from '../workspace.ts';
import { fileNotHereText, fileOnItsWayText, filesAwayText, instructionsWithheldText, laterInstructions, newerThereText, WITHHELD_HERE, type ChosenInstructions, type MaterialThere } from '@kestrel/agent-contract/shared/project-material-record';
import { holdsKey } from '@kestrel/agent-contract/shared/project-material-record';
import { filesTotal, PROJECT_FILES_MAX, type ElsewhereFile, type ProjectFile, type ProjectFilesView } from '@kestrel/agent-contract/shared/project-files';
import type { InstructionsView } from '@kestrel/agent-contract/shared/project-instructions';
import type { FilesHere, HeldProjectFiles } from '../connect/link/project-files-held.ts';
import type { ProjectFileStore } from './files.ts';

export interface AccountMaterialDeps {
  workspace: Pick<Workspace, 'view' | 'projectMaterial'> & { accountProjects: Pick<AccountProjects, 'list'> };
  files: Pick<ProjectFileStore, 'view' | 'withheld' | 'brief' | 'file'>;
  /** Reads another computer's held files (connect/link/project-files-held.ts); null without Kestrel Connect. */
  held(): HeldProjectFiles | null;
}

/** What a session of the project is told of them (runtime/start-options.ts `projectBriefOf`). */
export interface MaterialBrief {
  instructions: string | null;
  /** This computer's own files' folder, when it has any. */
  own: FilesHere | null;
  /** Other computers' files read here from Kestrel Connect, by the computer's name. */
  there: (FilesHere & { machine: string })[];
  /** What it is not given, and where it is: said in its standing instruction and its header. */
  missing: string[];
}

const NONE: readonly MaterialThere[] = [];

export class AccountMaterial {
  constructor(private readonly deps: AccountMaterialDeps) {}

  /** The project as the view lists it, this computer's or another's. */
  private async project(projectId: string): Promise<Project | null> {
    return (await this.deps.workspace.view()).projects.find((p) => p.id === projectId) ?? null;
  }

  /** The other computers' copies of a project's material, by the computers the view says have it. */
  async there(project: Project): Promise<readonly MaterialThere[]> {
    const others = project.away ? (project.elsewhere?.machines ?? []) : (project.alsoOn ?? []);
    if (others.length === 0) return NONE;
    const held = await this.deps.workspace.accountProjects.list();
    return others.flatMap((m) => {
      const found = held.find((h) => h.project.machine.id === m.id && h.project.id === m.projectId);
      return found?.project.material ? [{ machine: { id: m.id, name: found.project.machine.name || m.name }, projectId: found.project.id, material: found.project.material }] : [];
    });
  }

  /** `machineId`'s copy of the project the view lists as `projectId`: its own id for it and its name, or null when it has none. */
  async copyOn(projectId: string, machineId: string): Promise<{ id: string; name: string } | null> {
    const project = await this.project(projectId);
    if (!project) return null;
    const others = project.away ? (project.elsewhere?.machines ?? []) : (project.alsoOn ?? []);
    const found = others.find((m) => m.id === machineId);
    return found?.projectId ? { id: found.projectId, name: found.name ?? machineId } : null;
  }

  /**
   * What the Files tab shows right after a file change was confirmed, as this computer shows it (its own files from its
   * store, the other computers' as listed). A change another computer (`machine`) confirmed is put in at once: that
   * computer's record of the project may reach this one later than its answer, and until then would still list a file
   * just removed, or not yet one just added or put back. The record, when it comes, says the same.
   */
  async filesViewAfter(projectId: string, done: { machine: string | null; file: ProjectFile | null; removed: boolean }): Promise<ProjectFilesView | null> {
    const view = await this.filesView(projectId);
    const { machine, file } = done;
    if (!view || machine === null || !file) return view;
    const copy = await this.copyOn(projectId, machine);
    if (!copy) return view;
    const rest = (view.elsewhere ?? []).filter((f) => !(f.on.id === machine && f.id === file.id));
    if (done.removed) return { ...view, elsewhere: rest };
    const project = await this.project(projectId);
    const there = project ? (await this.there(project)).find((t) => t.machine.id === machine) : undefined;
    // Whether it can be opened here is the file's own entry in that computer's record to say (withheld for a key, or its
    // bytes not held), as elsewherePath decides Open. Until the entry arrives it cannot be opened, and says so.
    const entry = there?.material.files.find((f) => f.id === file.id);
    const held = there?.material.filesHeld ?? false;
    const note = entry ? fileNotHereText(entry, copy.name, held) : held ? fileOnItsWayText(copy.name) : filesAwayText(copy.name);
    return { ...view, elsewhere: [...rest, { id: file.id, name: file.name, size: file.size, addedAt: file.addedAt, on: { id: machine, name: copy.name }, projectId: copy.id, note }] };
  }

  /** Which instructions a session of the project runs with. */
  async chosen(project: Project): Promise<ChosenInstructions> {
    const here = project.away ? null : await this.deps.workspace.projectMaterial.stored(project.id);
    return laterInstructions(here, await this.there(project));
  }

  /** What the Instructions tab shows. Null: no such project. */
  async instructionsView(projectId: string): Promise<InstructionsView | null> {
    const project = await this.project(projectId);
    // Not in the view (archived, say): this computer's own, as before anything travelled.
    if (!project) return isAwayProjectId(projectId) ? null : { instructions: await this.deps.workspace.projectMaterial.instructions(projectId) };
    const chosen = await this.chosen(project);
    const withheldThere = chosen.withheldOn ? [instructionsWithheldText(chosen.withheldOn)] : [];
    if (project.away) {
      // Edited here like any project's: the change is carried to a computer that holds it (projects/held-ops.ts).
      const instructions = chosen.text !== null && chosen.updatedAt !== null ? { text: chosen.text, updatedAt: chosen.updatedAt } : null;
      return { instructions, notes: [...(chosen.from ? [`Written on ${chosen.from.name}.`] : []), ...withheldThere] };
    }
    const own = await this.deps.workspace.projectMaterial.instructions(projectId);
    const notes = [...(own && holdsKey(own.text) ? [WITHHELD_HERE] : []), ...(chosen.from ? [newerThereText(chosen.from.name)] : []), ...withheldThere];
    return { instructions: own, ...(notes.length ? { notes } : {}) };
  }

  /** The files the other computers have that this one does not (by SHA-256), each saying whether it can be opened here. */
  private elsewhere(there: readonly MaterialThere[], own: ReadonlySet<string>): ElsewhereFile[] {
    const seen = new Set(own);
    const out: ElsewhereFile[] = [];
    for (const t of there) {
      for (const f of t.material.files) {
        if (f.sha256 && seen.has(f.sha256)) continue;
        if (f.sha256) seen.add(f.sha256);
        out.push({ id: f.id, name: f.name, size: f.size, addedAt: f.addedAt, on: t.machine, projectId: t.projectId, note: fileNotHereText(f, t.machine.name, t.material.filesHeld) });
      }
    }
    return out;
  }

  /** What the Files tab shows. Null: no such project. */
  async filesView(projectId: string): Promise<ProjectFilesView | null> {
    const project = await this.project(projectId);
    if (!project) return isAwayProjectId(projectId) ? null : this.deps.files.view(projectId);
    const there = await this.there(project);
    if (project.away) {
      // A file's bytes are more than one request between computers carries: adding one waits for a computer that holds it.
      return { files: [], total: 0, max: PROJECT_FILES_MAX, elsewhere: this.elsewhere(there, new Set()) };
    }
    const view = await this.deps.files.view(projectId);
    const withheld = await this.deps.files.withheld(projectId, view.files);
    const files = view.files.map((f) => (withheld.has(f.id) ? { ...f, withheld: true as const } : f));
    const elsewhere = this.elsewhere(there, new Set(view.files.map((f) => f.sha256)));
    return { ...view, files, total: filesTotal(files), ...(elsewhere.length ? { elsewhere } : {}) };
  }

  /**
   * Where another computer's file is here, read from Kestrel Connect first when it is not: null when that
   * computer does not hold it there, it holds a key, or the link is down and it was never read.
   */
  async elsewherePath(projectId: string, machineId: string, fileId: string): Promise<string | null> {
    const project = await this.project(projectId);
    const reader = this.deps.held();
    if (!project || !reader) return null;
    const t = (await this.there(project)).find((x) => x.machine.id === machineId);
    const file = t?.material.files.find((f) => f.id === fileId);
    if (!t || !file || file.withheld) return null;
    const here = await reader.read(t, new Set([file.id]));
    return here.names.includes(file.name) ? join(here.dir, file.name) : null;
  }

  /**
   * What a session of the project is told: the instructions it runs with, the folders of files it may read
   * (other computers' read from Kestrel Connect where they are held, which a start waits for), and what it is
   * not given, with where it is.
   */
  async brief(given: Project, ownDir: string | undefined): Promise<MaterialBrief> {
    // As the view lists it: which other computers have it is said there.
    const project = (await this.project(given.id)) ?? given;
    const there = await this.there(project);
    const chosen = laterInstructions(project.away ? null : await this.deps.workspace.projectMaterial.stored(project.id), there);
    const missing: string[] = chosen.withheldOn ? [instructionsWithheldText(chosen.withheldOn)] : [];
    const own = project.away ? null : await this.deps.files.brief(project.id);
    const read: MaterialBrief['there'] = [];
    const ownShas = new Set(project.away ? [] : (await this.deps.files.view(project.id)).files.map((f) => f.sha256));
    const reader = this.deps.held();
    for (const t of there) {
      const theirs = t.material.files.filter((f) => !(f.sha256 && ownShas.has(f.sha256)));
      if (theirs.length === 0) continue;
      const readable = t.material.filesHeld && reader ? await reader.read(t, new Set(theirs.filter((f) => !f.withheld).map((f) => f.id))).catch(() => null) : null;
      if (readable && readable.names.length > 0) read.push({ ...readable, machine: t.machine.name });
      const notRead = theirs.filter((f) => !readable?.names.includes(f.name));
      if (notRead.length === 0) continue;
      const held = notRead.filter((f) => !f.withheld);
      const keyed = notRead.filter((f) => f.withheld);
      if (held.length) missing.push(`${listed(held.map((f) => f.name))} ${held.length === 1 ? 'is' : 'are'} not here. ${filesAwayText(t.machine.name)}`);
      if (keyed.length) missing.push(`${listed(keyed.map((f) => f.name))} ${keyed.length === 1 ? 'was' : 'were'} not sent: ${keyed.length === 1 ? 'it looks' : 'they look'} like ${keyed.length === 1 ? 'it holds' : 'they hold'} a key. ${filesAwayText(t.machine.name)}`);
    }
    return { instructions: chosen.text, own: own && ownDir ? { dir: ownDir, names: own.names } : null, there: read, missing };
  }
}

/** "a.pdf, b.md and 3 more" */
function listed(names: readonly string[]): string {
  const shown = names.slice(0, 5).map((n) => `“${n}”`);
  const more = names.length - shown.length;
  return more > 0 ? `${shown.join(', ')} and ${more} more` : shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : (shown[0] ?? '');
}
