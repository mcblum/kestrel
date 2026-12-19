// A project folder that was moved on disk (GitHub issue 1): what the move says about the others. When
// ~/Code/site became ~/Projects/site, the move is ~/Code -> ~/Projects, found by setting aside the
// path segments the two share at their ends. Any other folder under ~/Code is then looked for at the
// same place under ~/Projects. Pure: the server checks what exists (project-relocate.ts).

/** Where folders went: every path at or under `from` is now at the same place under `to`. */
export type FolderMove = { from: string; to: string };

import type { Project } from '@kestrel/agent-contract/model';

/** One folder that the same move would fix, offered after the first. */
export type FolderMoveOffer = { projectId: string; projectName: string; folderId: string; from: string; to: string };

/** The answer to moving one folder (project-relocate.ts). */
export type Relocated = {
  project: Project;
  /** Worktrees of this folder's sessions that now point at the new place. */
  repaired: number;
  /** What could not be mended, in git's words. */
  problems: string[];
  /** Where the folder's parent went, when that says anything about other folders. */
  move: FolderMove | null;
  /** Other folders, missing at their old place, found where the same move would put them. */
  offers: FolderMoveOffer[];
};

/** The answer to moving every folder a move covers. */
export type RelocatedMany = { moved: number; repaired: number; problems: string[] };

const splitPath = (path: string, sep: string): string[] => path.split(sep);

/**
 * The move from `oldPath` to `newPath`, as the two parent folders that changed: the segments the two
 * share at their ends are set aside. Null when nothing above the folder changed (only its own name
 * did) or the paths are the same.
 */
export function moveOf(oldPath: string, newPath: string, sep = '/'): FolderMove | null {
  if (oldPath === newPath) return null;
  const a = splitPath(oldPath, sep);
  const b = splitPath(newPath, sep);
  let shared = 0;
  while (shared < a.length - 1 && shared < b.length - 1 && a[a.length - 1 - shared] === b[b.length - 1 - shared]) shared++;
  // Only the folder's own name changed: nothing says where any other folder went.
  if (shared === 0) return null;
  const from = a.slice(0, a.length - shared).join(sep);
  const to = b.slice(0, b.length - shared).join(sep);
  return from && to ? { from, to } : null;
}

/** Where `path` is after `move`, or null when the move does not cover it. */
export function movedPath(path: string, move: FolderMove, sep = '/'): string | null {
  if (path === move.from) return move.to;
  const prefix = move.from.endsWith(sep) ? move.from : move.from + sep;
  return path.startsWith(prefix) ? (move.to.endsWith(sep) ? move.to : move.to + sep) + path.slice(prefix.length) : null;
}

/** The most folders one request to move the dialog's list may name (`POST /api/projects/relocate-folders`). */
export const SHOWN_MOVES_MAX = 100;
/** The most bytes of folders one such request carries: well under the server's body cap (64 KiB). */
export const SHOWN_MOVES_BYTES = 48 * 1024;

/**
 * The dialog's list cut into requests the server takes: each at most `maxCount` folders and `maxBytes` of
 * JSON. One folder alone is always a batch of its own (a path is at most 1000 characters).
 */
export function moveBatches<T>(items: readonly T[], maxCount = SHOWN_MOVES_MAX, maxBytes = SHOWN_MOVES_BYTES): T[][] {
  const size = (item: T) => new TextEncoder().encode(JSON.stringify(item)).length + 1;
  const batches: T[][] = [];
  let current: T[] = [];
  let bytes = 0;
  for (const item of items) {
    const next = size(item);
    if (current.length > 0 && (current.length >= maxCount || bytes + next > maxBytes)) {
      batches.push(current);
      current = [];
      bytes = 0;
    }
    current.push(item);
    bytes += next;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/** What the offer to move the others says: "3 other folders were in ~/Code and are in ~/Projects now." */
export function offerText(count: number, move: FolderMove): string {
  return `${count} other folder${count === 1 ? ' was' : 's were'} in ${move.from} and ${count === 1 ? 'is' : 'are'} in ${move.to} now.`;
}

/** A folder of a project on this computer that is not on disk where Kestrel has it. */
export type MissingFolder = { projectId: string; projectName: string; folderId: string; path: string };

/**
 * The folders of this computer's own projects that are not where Kestrel has them. A project only
 * another computer has (`away`) keeps its folders there, not here, so it is never counted: a computer
 * that only views the account's work sees no notice for it.
 */
export function missingFolders(projects: readonly Project[], exists: (path: string) => boolean): MissingFolder[] {
  return projects
    .filter((p) => !p.away)
    .flatMap((p) => p.folders.filter((f) => !exists(f.path)).map((f) => ({ projectId: p.id, projectName: p.name, folderId: f.id, path: f.path })));
}

/** What the sidebar's notice says under its title: "2 folders in Site and Shop". */
export function missingText(missing: readonly MissingFolder[]): string {
  const names = [...new Set(missing.map((m) => m.projectName))];
  const where = names.length <= 2 ? names.join(' and ') : `${names.length} projects`;
  return `${missing.length} folder${missing.length === 1 ? '' : 's'} in ${where}`;
}
