// Where a session found outside Kestrel goes when it is imported (docs/designs/import.md, section 4,
// "Where one goes"): the one rule, for the Import page's groups and for the import itself. Pure: the
// server reads each folder's facts from git (import/folders.ts), this decides.
import { isInside } from '@kestrel/agent-contract/shared/foreign-sessions';

/** What git says of one folder, as real paths. */
export interface FolderFacts {
  /** The folder, its real path when it exists. */
  path: string;
  exists: boolean;
  /** The top of the work tree it is in; null when it is in none. */
  root: string | null;
  /** The main checkout of that work tree's repository: `root` itself unless `root` is a linked worktree. Null when it is in none. */
  repository: string | null;
}

/**
 * - `project`: its folder is a folder of a project (or inside one), or a worktree of that folder's
 *   repository: it goes to that project, in that folder.
 * - `repository`: a git repository that is no project yet; the page offers "Add project and import",
 *   and an import without that goes in with no project.
 * - `none`: no folder, a folder that is gone, or one that is no repository: it goes in with no project.
 */
export type ImportPlace =
  | { kind: 'project'; projectId: string; folderId: string }
  | { kind: 'repository'; path: string }
  | { kind: 'none'; why: 'no-folder' | 'gone' | 'not-a-repository' };

/** What the rule reads of a project: its folders, by id and path. */
export interface PlacedProject {
  id: string;
  folders: readonly { id: string; path: string }[];
}

/**
 * The one rule. `facts` is the found folder's (null when the agent named none); `factsOf` gives a
 * project folder's facts, read the same way. A folder inside two projects' folders goes to the
 * deeper one; a project folder that is itself a worktree matches by its repository too.
 */
export function placeOf(facts: FolderFacts | null, projects: readonly PlacedProject[], factsOf: (path: string) => FolderFacts | undefined): ImportPlace {
  if (!facts) return { kind: 'none', why: 'no-folder' };
  if (!facts.exists) return { kind: 'none', why: 'gone' };
  const folders = projects.flatMap((p) => p.folders.map((f) => ({ projectId: p.id, folderId: f.id, path: factsOf(f.path)?.path ?? f.path, repository: factsOf(f.path)?.repository ?? null })));
  const inside = folders.filter((f) => isInside(facts.path, f.path)).sort((a, b) => b.path.length - a.path.length)[0];
  if (inside) return { kind: 'project', projectId: inside.projectId, folderId: inside.folderId };
  if (facts.repository) {
    const same = folders.find((f) => f.repository === facts.repository);
    if (same) return { kind: 'project', projectId: same.projectId, folderId: same.folderId };
    return { kind: 'repository', path: facts.repository };
  }
  return { kind: 'none', why: 'not-a-repository' };
}

/** The project an import puts a session in, or null for none: a repository that is no project yet goes in with none. */
export const projectOfPlace = (place: ImportPlace): { projectId: string; folderId: string } | null => (place.kind === 'project' ? { projectId: place.projectId, folderId: place.folderId } : null);
