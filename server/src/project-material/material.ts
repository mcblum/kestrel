// What a project has besides its record (docs/designs/import.md, section 7): its instructions, and
// what is said about each of its files. Kept through the persistence facade, with the checks the
// routes, an import and the standing instruction all go through, so there is one way in. The files'
// bytes are kept by files.ts; nothing here is in the workspace state a window is sent. The held pass
// reads it from here to seal it with the project's record (connect/link/project-sync.ts; issue 92), and
// `onChange` tells it, and every window, that a project's material changed.
import type { Persistence } from '../persistence/types.ts';
import { instructionsProblem, type ProjectInstructions } from '@kestrel/agent-contract/shared/project-instructions';
import type { ProjectFile, ProjectFileRow } from '@kestrel/agent-contract/shared/project-files';
import { Refused } from '@kestrel/agent-contract/refused';

type Db = Pick<Persistence, 'listProjects' | 'projectInstructions' | 'setProjectInstructions' | 'listProjectFiles' | 'putProjectFile' | 'deleteProjectFile' | 'transaction'>;

/** A file as shown, without the mark a removed one carries. */
export const shownFile = ({ removedAt: _removed, ...file }: ProjectFileRow): ProjectFile => file;

export class ProjectMaterial {
  private readonly listeners = new Set<(projectId: string) => void>();

  constructor(
    private readonly db: Db,
    private readonly clock: () => number = Date.now,
  ) {}

  /** The project's name; refused when it is not a project of this computer. */
  async projectName(projectId: string, db: Pick<Db, 'listProjects'> = this.db): Promise<string> {
    const project = (await db.listProjects()).find((p) => p.id === projectId);
    if (!project) throw new Refused('No such project on this computer. A project on another computer is changed there.');
    return project.name;
  }

  /** Told after a project's instructions or files changed here. Returns the undo. */
  onChange(listener: (projectId: string) => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  /** Says a project's material changed (the file store calls it after an add, a removal or an Undo). */
  changed(projectId: string): void {
    for (const listener of this.listeners) listener(projectId);
  }

  /** The project's instructions, or null when it has none (cleared ones are none). */
  async instructions(projectId: string): Promise<ProjectInstructions | null> {
    const stored = await this.db.projectInstructions(projectId);
    return stored && stored.text.trim() ? stored : null;
  }

  /**
   * As stored, a clearing included (text '' with the time it was cleared): what is sealed for the other
   * computers, so a clearing is an edit the later-edit rule counts (shared/project-material-record.ts).
   */
  stored(projectId: string): Promise<ProjectInstructions | null> {
    return this.db.projectInstructions(projectId);
  }

  /**
   * Set the project's instructions to `text`, as typed; nothing but white space clears them. Refused,
   * with the reason, over PROJECT_INSTRUCTIONS_MAX or for a project not on this computer. What an
   * import of a Claude Project calls too.
   */
  async setInstructions(projectId: string, text: unknown): Promise<ProjectInstructions | null> {
    const problem = instructionsProblem(text);
    if (problem) throw new Refused(problem);
    const value = await this.db.transaction(async (tx) => {
      await this.projectName(projectId, tx);
      // A clearing is kept as empty text with its time: on another computer it is the later edit too.
      const kept = { text: (text as string).trim() ? (text as string) : '', updatedAt: this.clock() };
      await tx.setProjectInstructions(projectId, kept);
      return kept.text ? kept : null;
    });
    this.changed(projectId);
    return value;
  }

  /** Every row of the project's files, removed ones included, oldest first. */
  rows(projectId: string): Promise<ProjectFileRow[]> {
    return this.db.listProjectFiles(projectId);
  }

  /** The project's files there now (none removed), oldest first. */
  async files(projectId: string): Promise<ProjectFile[]> {
    return (await this.rows(projectId)).filter((f) => f.removedAt === undefined).map(shownFile);
  }

  putRow(projectId: string, row: ProjectFileRow): Promise<void> {
    return this.db.putProjectFile(projectId, row);
  }

  deleteRow(projectId: string, id: string): Promise<boolean> {
    return this.db.deleteProjectFile(projectId, id);
  }

  /** Every project of this computer, by id, for the store's clean-up. */
  async projectIds(): Promise<string[]> {
    return (await this.db.listProjects()).map((p) => p.id);
  }
}
