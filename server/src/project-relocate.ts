// A project folder that was moved on disk (GitHub issue 1): point the folder at its new place, keeping
// its id, so every session, pin, setup and filing that names it keeps working; then mend the git
// worktrees Kestrel cut from it, whose `.git` files still name the old place (`git worktree repair`),
// before the new place is saved. When the move says where other folders went too (shared/folder-moves.ts),
// the ones that are missing and found at the same place under the new parent are offered, and exactly
// those shown are moved on the user's click, each only while it is still where it was shown.
import { existsSync, realpathSync } from 'node:fs';
import { Runner } from './background/runner.ts';
import type { Project } from '@kestrel/agent-contract/core';
import type { Persistence } from './persistence/types.ts';
import { sep } from 'node:path';
import { git } from './repository/git-run.ts';
import { existingFolder, FieldRefused, gitChecked, liveWorktreesIn, refuseHeld } from './project-store.ts';
import { realDirectory } from './runtime/projects.ts';
import { type FolderMove, type FolderMoveOffer, moveOf, movedPath, type Relocated, type RelocatedMany } from '@kestrel/navigation';
import { folderName } from '@kestrel/agent-contract/projects';
import { Refused } from '@kestrel/agent-contract/core';
import type { Workspace } from './workspace.ts';
import { worktreeRepoNamed } from '@kestrel/agent-host/worktree-repo';

/** Mends the worktrees at `worktrees` so they point at the repository now at `repo`. */
export type RepairWorktrees = (repo: string, worktrees: readonly string[]) => Promise<{ repaired: number; problems: string[] }>;

/** `git worktree repair` from the repository, for each worktree still on disk. */
export const repairWorktrees: RepairWorktrees = async (repo, worktrees) => {
  let repaired = 0;
  const problems: string[] = [];
  for (const worktree of worktrees) {
    if (!existsSync(worktree)) continue;
    try {
      await git(repo, ['worktree', 'repair', worktree]);
      repaired++;
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
    }
  }
  return { repaired, problems };
};

/** Whether a folder is on disk at `path`: a directory, not a file left at its old place. */
export const folderThere = (path: string): boolean => realDirectory(path) !== null;

export type RelocateOptions = {
  repair?: RepairWorktrees;
  /** False: do not look for other folders the move covers (a move of several). */
  withOffers?: boolean;
  /** The path the folder must still have: the dialog's list is refused for a folder that changed since. */
  expectedFrom?: string;
};

type Plan = { from: string; to: string; isGit: boolean; worktrees: string[]; same: boolean };

/** What moving the folder would do, checked against the store and the disk, writing nothing. */
async function planRelocation(workspace: Workspace, projectId: string, folderId: string, given: string, expectedFrom?: string): Promise<Plan> {
  const state = await workspace.state();
  const projects = [...state.projects, ...state.archived.projects];
  const project = projects.find((p) => p.id === projectId && !p.away);
  if (!project) throw new Refused('No such project.');
  const folder = project.folders.find((f) => f.id === folderId);
  if (!folder) throw new Refused('That folder is not in this project.');
  if (expectedFrom !== undefined && folder.path !== expectedFrom) throw new Refused(`${folderName(folder)} has changed since. Change its location from its own row.`);
  const dir = existingFolder(given);
  if (dir === folder.path) return { from: dir, to: dir, isGit: folder.isGit, worktrees: [], same: true };
  if (folderThere(folder.path)) throw new FieldRefused(`${folder.path} is still there. Change location is for a folder that was moved or deleted.`, given);
  refuseHeld(dir, given, projects, project);
  const checked = await gitChecked(dir, given);
  if (folder.isGit && !checked.isGit) throw new FieldRefused(`${dir} is not a git repository, and ${folderName(folder)} was. Choose the folder the repository was moved to.`, given);
  // Matched by the repository their `.git` file names, which is the old place, now gone.
  const sessions = [...state.sessions, ...state.archived.sessions];
  const cut = liveWorktreesIn(project, folderId, sessions, worktreeRepoNamed).map((s) => s.worktreePath!);
  // And those an earlier refused relocation of this folder left naming its destination: their `.git` no longer
  // names this folder, so only the record says they are its (`PendingRollback`).
  const recorded = (await pendingRollbacks(workspace)).filter((r) => r.projectId === projectId && r.folderId === folderId).flatMap((r) => stillNaming(r.worktrees, r.to));
  const worktrees = [...new Set([...cut, ...recorded])];
  return { from: folder.path, to: dir, isGit: checked.isGit, worktrees, same: false };
}

/**
 * Point one of a project's folders at the place it was moved to. The folder must be gone from its old
 * place; the new place must exist, belong to no other folder, and be a repository's top level; a git
 * folder stays a git folder. The worktrees cut from it are mended first, and only when every one was is
 * the new place saved: a failed mend changes nothing that is stored, and trying again finishes it (a mend
 * done twice is harmless).
 */
export async function relocateFolder(workspace: Workspace, projectId: string, folderId: string, given: string, options: RelocateOptions = {}): Promise<Relocated> {
  return oneAtATime(workspace, () => relocateNow(workspace, projectId, folderId, given, options));
}

/**
 * Relocations of one workspace, one at a time from check to save: two asked at once for the same folder
 * never both mend its worktrees, and the second is checked against what the first saved.
 */
const relocating = new WeakMap<Workspace, Promise<unknown>>();
function oneAtATime<T>(workspace: Workspace, work: () => Promise<T>): Promise<T> {
  const turn = (relocating.get(workspace) ?? Promise.resolve()).then(work, work);
  relocating.set(workspace, turn.catch(() => undefined));
  return turn;
}

async function relocateNow(workspace: Workspace, projectId: string, folderId: string, given: string, options: RelocateOptions): Promise<Relocated> {
  const plan = await planRelocation(workspace, projectId, folderId, given, options.expectedFrom);
  const unchanged = async (): Promise<Project> => (await workspace.state()).projects.find((p) => p.id === projectId)!;
  if (plan.same) return { project: await unchanged(), repaired: 0, problems: [], move: null, offers: [] };
  const repair = options.repair ?? repairWorktrees;
  const mends = plan.isGit && plan.worktrees.length > 0;
  // The move did not happen: when the folder is at its old place, its worktrees are pointed back at it. Every
  // worktree still naming the refused destination is recorded (`PendingRollback`), whether or not the folder is
  // back yet: the retry waits for it. A rollback that failed is said in the refusal.
  const rollBack = async (refusal: unknown): Promise<never> => {
    if (!mends) throw refusal;
    const back = folderThere(plan.from)
      ? await repair(plan.from, plan.worktrees).catch((error: unknown) => ({ repaired: 0, problems: [error instanceof Error ? error.message : String(error)] }))
      : null;
    const left = stillNaming(plan.worktrees, plan.to);
    if (left.length > 0) await keepRollback(workspace, { projectId, folderId, from: plan.from, to: plan.to, worktrees: left });
    if (back && (back.problems.length > 0 || left.length > 0)) {
      throw new Refused(`${refusal instanceof Error ? refusal.message : String(refusal)} Its sessions' worktrees could not all be pointed back at ${plan.from} yet; Kestrel tries again. ${back.problems.join(' ')}`);
    }
    throw refusal;
  };
  const mended = mends ? await repair(plan.to, plan.worktrees).catch((error: unknown) => ({ repaired: 0, problems: [error instanceof Error ? error.message : String(error)] })) : { repaired: 0, problems: [] };
  if (mended.problems.length > 0) {
    return rollBack(new Refused(`The folder's location is unchanged: ${mended.problems.length === 1 ? 'a session\'s worktree' : `${mended.problems.length} sessions' worktrees`} could not be pointed at ${plan.to}. Try again. ${mended.problems.join(' ')}`));
  }
  const held = await heldWorktrees(workspace);
  let project: Project;
  try {
    project = await workspace.changeProjects(async (tx) => {
      const projects = await tx.listProjects();
      const folder = projects.find((p) => p.id === projectId)?.folders.find((f) => f.id === folderId);
      // Checked again where it is written: the folder may have come back, changed or had its new place taken meanwhile.
      if (!folder || folder.path !== plan.from) throw new Refused('That folder changed meanwhile. Try again.');
      if (folderThere(plan.from)) throw new FieldRefused(`${plan.from} is back. Its location is unchanged.`, given);
      refuseHeld(plan.to, given, projects, projects.find((p) => p.id === projectId));
      await tx.setFolderPath(projectId, folderId, plan.to, plan.isGit);
      // The folder's records: what the mend settled goes, what it could not reach is kept, in this same write.
      await settleRollbacks(tx, projectId, folderId, plan.to, held);
      return (await tx.listProjects()).find((p) => p.id === projectId)!;
    });
  } catch (error) {
    return rollBack(error);
  }
  const move = moveOf(plan.from, plan.to, sep);
  const offers = move && options.withOffers !== false ? await offersFor(workspace, move, folderId) : [];
  return { project, repaired: mended.repaired, problems: [], move, offers };
}

/**
 * Every folder (archived projects' too) that is gone from its place, is covered by `move`, and is
 * found where the move puts it, with no project holding that place yet.
 */
export async function offersFor(workspace: Workspace, move: FolderMove, except?: string): Promise<FolderMoveOffer[]> {
  const state = await workspace.state();
  const projects = [...state.projects, ...state.archived.projects].filter((p) => !p.away);
  const held = new Set(projects.flatMap((p) => p.folders.map((f) => f.path)));
  const offers: FolderMoveOffer[] = [];
  for (const project of projects) {
    for (const folder of project.folders) {
      if (folder.id === except || folderThere(folder.path)) continue;
      const target = movedPath(folder.path, move, sep);
      const found = target ? realDirectory(target) : null;
      if (found && !held.has(found)) offers.push({ projectId: project.id, projectName: project.name, folderId: folder.id, from: folder.path, to: found });
    }
  }
  return offers;
}

/** One folder of the dialog's list, as it was shown: moved only while it is still at `from`. */
export type ShownMove = Pick<FolderMoveOffer, 'projectId' | 'folderId' | 'from' | 'to'>;

/** Move exactly the folders the dialog showed, one at a time; one that changed since is refused and the rest go on. */
export async function relocateMoved(workspace: Workspace, shown: readonly ShownMove[], repair: RepairWorktrees = repairWorktrees): Promise<RelocatedMany> {
  const result: RelocatedMany = { moved: 0, repaired: 0, problems: [] };
  const names = new Map([...(await workspace.state()).projects].map((p) => [p.id, p.name]));
  for (const item of shown) {
    try {
      const one = await relocateFolder(workspace, item.projectId, item.folderId, item.to, { repair, withOffers: false, expectedFrom: item.from });
      result.moved++;
      result.repaired += one.repaired;
    } catch (error) {
      result.problems.push(`${names.get(item.projectId) ?? 'A project'}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return result;
}

/** Two paths name the same folder: equal, or both there and the same real folder. */
function sameFolder(a: string, b: string): boolean {
  if (a === b) return true;
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}

/** Those of `worktrees` on disk whose `.git` still names `repo`. */
function stillNaming(worktrees: readonly string[], repo: string): string[] {
  return worktrees.filter((worktree) => {
    const named = folderThere(worktree) ? worktreeRepoNamed(worktree) : null;
    return named !== null && sameFolder(named, repo);
  });
}

/**
 * A rollback that failed: the worktrees a refused relocation of this folder had pointed at `to`, which still
 * name it, and the place the folder was saved at and is back at (`from`). Kept through the facade, so a restart
 * does not lose it, under `ROLLBACKS_KEY`. Nothing is inferred later: only these worktrees are ever retried.
 */
export type PendingRollback = { projectId: string; folderId: string; from: string; to: string; worktrees: string[] };
const ROLLBACKS_KEY = 'relocate-rollbacks';

const isRollback = (v: unknown): v is PendingRollback => {
  const r = v as PendingRollback;
  return typeof v === 'object' && v !== null && typeof r.projectId === 'string' && typeof r.folderId === 'string' && typeof r.from === 'string' && typeof r.to === 'string' && Array.isArray(r.worktrees) && r.worktrees.every((w) => typeof w === 'string');
};

function parseRollbacks(raw: string | null): PendingRollback[] {
  try {
    const parsed: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(parsed) ? parsed.filter(isRollback) : [];
  } catch {
    return [];
  }
}

export async function pendingRollbacks(workspace: Workspace): Promise<PendingRollback[]> {
  return parseRollbacks(await workspace.readSetting(ROLLBACKS_KEY));
}

const rollbacksText = (all: readonly PendingRollback[]): string | null => (all.length ? JSON.stringify(all) : null);
const saveRollbacks = (workspace: Workspace, all: readonly PendingRollback[]) => workspace.writeSetting(ROLLBACKS_KEY, rollbacksText(all));

/**
 * Records a failed rollback. Earlier records of the folder are kept, each with its own refused destination; a
 * worktree the new record names leaves them (it names the new destination now), and a record left empty goes.
 */
async function keepRollback(workspace: Workspace, record: PendingRollback): Promise<void> {
  const mine = (r: PendingRollback) => r.projectId === record.projectId && r.folderId === record.folderId;
  const earlier = (await pendingRollbacks(workspace))
    .map((r) => (mine(r) ? { ...r, worktrees: r.worktrees.filter((w) => !record.worktrees.includes(w)) } : r))
    .filter((r) => r.worktrees.length > 0);
  await saveRollbacks(workspace, [...earlier, record]);
}

/**
 * Those of a record's worktrees not yet settled: held by a live session, and either not on disk now (it may come
 * back still naming `to`), on disk with a `.git` that cannot be read, or still naming `to`, unless `to` is where
 * the folder is saved (`savedAt`).
 * A worktree is retired only once it is seen on disk naming something else, or no session holds it any more.
 */
function unsettled(worktrees: readonly string[], to: string, savedAt: string, held: ReadonlySet<string>): string[] {
  if (sameFolder(to, savedAt)) return [];
  return worktrees.filter((worktree) => {
    if (!held.has(worktree)) return false;
    if (!folderThere(worktree)) return true;
    // A `.git` that cannot be read now says nothing: the entry stays until it can be.
    const named = worktreeRepoNamed(worktree);
    return named === null || sameFolder(named, to);
  });
}

/** The worktrees a live session of this computer still holds. */
async function heldWorktrees(workspace: Workspace): Promise<Set<string>> {
  const state = await workspace.state();
  return new Set([...state.sessions, ...state.archived.sessions].filter((s) => s.worktreePath && !s.worktreeDiscarded).map((s) => s.worktreePath!));
}

/**
 * A relocation of the folder succeeded: each of its records keeps the worktrees the mend did not settle (one that
 * was not on disk, or that still names its refused destination), now to be mended toward where the folder is saved.
 * Written in the transaction that saves the folder's new place, so a stop between the two can lose neither.
 */
async function settleRollbacks(tx: Persistence, projectId: string, folderId: string, savedAt: string, held: ReadonlySet<string>): Promise<void> {
  const all = parseRollbacks(await tx.getSetting(ROLLBACKS_KEY));
  if (!all.some((r) => r.projectId === projectId && r.folderId === folderId)) return;
  const next = all
    .map((r) => (r.projectId === projectId && r.folderId === folderId ? { ...r, from: savedAt, worktrees: unsettled(r.worktrees, r.to, savedAt, held) } : r))
    .filter((r) => r.worktrees.length > 0);
  const text = rollbacksText(next);
  await (text === null ? tx.deleteSetting(ROLLBACKS_KEY) : tx.putSetting(ROLLBACKS_KEY, text));
}

/**
 * Retry each recorded rollback, in the same one-at-a-time line as relocations. Before writing it checks that the
 * folder is still saved at `from` and on disk, and mends only the recorded worktrees whose `.git` still names
 * `to`. A record whose folder was changed since is dropped (the relocation that changed it mended its worktrees);
 * one whose folder is not back yet waits. Returns how many
 * worktrees were mended.
 */
export function retryRollbacks(workspace: Workspace, repair: RepairWorktrees = repairWorktrees): Promise<number> {
  return oneAtATime(workspace, async () => {
    const records = await pendingRollbacks(workspace);
    if (records.length === 0) return 0;
    const state = await workspace.state();
    const projects = [...state.projects, ...state.archived.projects];
    const held = await heldWorktrees(workspace);
    const kept: PendingRollback[] = [];
    let mended = 0;
    for (const record of records) {
      const folder = projects.find((p) => p.id === record.projectId && !p.away)?.folders.find((f) => f.id === record.folderId);
      if (!folder || folder.path !== record.from) continue;
      if (!folderThere(record.from)) {
        kept.push(record);
        continue;
      }
      // Only worktrees a live session still holds are touched: a discarded one left on disk is never rewritten.
      const targets = stillNaming(record.worktrees.filter((worktree) => held.has(worktree)), record.to);
      if (targets.length > 0) mended += (await repair(record.from, targets).catch(() => ({ repaired: 0, problems: [] }))).repaired;
      // A worktree not on disk now is kept: it may come back still naming the refused destination.
      const left = unsettled(record.worktrees, record.to, record.from, held);
      if (left.length > 0) kept.push({ ...record, worktrees: left });
    }
    await saveRollbacks(workspace, kept);
    return mended;
  });
}

/** One retry pass per workspace at a time (background/runner.ts). */
const retriers = new WeakMap<Workspace, Runner<void>>();

/**
 * Ask for a retry of the recorded rollbacks: whenever the window asks which folders are missing. With no record
 * it reads one setting and touches no git.
 */
export function askRetryRollbacks(workspace: Workspace): Promise<void> {
  let runner = retriers.get(workspace);
  if (!runner) {
    runner = new Runner<void>({ name: 'relocate-rollbacks', failure: 'could not point worktrees back after a refused relocation', pass: async () => void (await retryRollbacks(workspace)), covers: () => false, registry: workspace.background });
    retriers.set(workspace, runner);
  }
  return runner.run();
}
