// A project's settings from any computer of the account (Matt, 2026-12-20: "one account, one view"). Its setup,
// scripts, folders, instructions and files are changed by the same functions its tabs use, on a computer that holds
// it, through the funnel (@kestrel/held, `project.change`). Its name, archive, order and colour are the account's
// arrangement instead (shared/account-arrangement.ts) and never come here.
//
// A project is named as the view lists it: this computer's own id, or the name a project only other computers have
// travels under (`account|<repository key>`, `machine|<computer>|<id>`). A computer holds it when one of its own
// projects is that one; a project kept off Kestrel Connect is held by nobody else and changed by nobody else.
import type { Project } from '@kestrel/agent-contract/core';
import { awayIdOfFolder, awayIdOfRepo } from '@kestrel/agent-contract/connect';
import type { ConnectOpArgs, ProjectChangeArgs } from '@kestrel/agent-contract/connect';

type ProjectReadArgs = ConnectOpArgs['project.read'];
import { Refused } from '@kestrel/agent-contract/core';
import type { HeldFunnel, Holder } from '@kestrel/held';
import { scriptProblem } from '@kestrel/setup';
import { addFolder, removeFolder, reorderFolders, setDefaultFolder } from '../project-store.ts';
import type { Workspace } from '../workspace.ts';
import type { ProjectScriptsPrefs } from '../project-scripts/prefs.ts';
import type { ProjectFileStore } from '../project-material/files.ts';

export interface ProjectOpsDeps {
  workspace: Workspace;
  scripts: Pick<ProjectScriptsPrefs, 'set' | 'all'>;
  /** What GET /api/projects/:id/setup answers for one of this computer's projects (its setup and the servers on offer). */
  setupView(projectId: string): Promise<unknown>;
  files: Pick<ProjectFileStore, 'add' | 'remove' | 'restore' | 'view'>;
  /** This computer's id on the account; null while it has none. */
  me(): string | null;
  /** The account's other computers this one can ask now. */
  computers(): readonly { id: string }[];
  /** Projects kept off Kestrel Connect here. */
  keptOff(): readonly string[];
  /** Told when one of this computer's projects was removed from another computer, so what is tied to it goes too (its page's shells). */
  removed?(projectId: string): void;
}

/** This computer's own project that `id` names, or null: its own id, its repository's travelling name, or its folder's. */
export async function ownProjectOf(deps: Pick<ProjectOpsDeps, 'workspace' | 'me'>, id: string): Promise<Project | null> {
  const state = await deps.workspace.state();
  const own = [...state.projects, ...state.archived.projects];
  const direct = own.find((p) => p.id === id);
  if (direct) return direct;
  const me = deps.me();
  if (me && id.startsWith(awayIdOfFolder(me, ''))) return own.find((p) => awayIdOfFolder(me, p.id) === id) ?? null;
  if (!id.startsWith('account|')) return null;
  for (const project of own) {
    const repos = await deps.workspace.repos.ofProject(project);
    if (repos.some((key) => awayIdOfRepo(key) === id)) return project;
  }
  return null;
}

/** The computer a project named by one computer's own id (`machine|<computer>|<id>`, `awayIdOfFolder`) is on, or null. */
function machineOfFolderId(id: string): string | null {
  const match = /^machine\|([^|]+)\|[^|]+$/.exec(id);
  return match ? match[1]! : null;
}

/**
 * Where a project is held: here when it is one of this computer's own; the computer it names when it is named by that
 * computer's own id (one computer's copy of it, as a file listed as being on that computer is: it goes to exactly that
 * one); else the first computer listing it that can be asked.
 */
export async function projectHolder(deps: Pick<ProjectOpsDeps, 'workspace' | 'me' | 'computers' | 'keptOff'>, id: string): Promise<Holder | null> {
  const own = await ownProjectOf(deps, id);
  // One of this computer's own: carried out here (and refused there when it is kept off, saying so).
  if (own) return { here: true };
  const named = machineOfFolderId(id);
  if (named) return named === deps.me() ? null : { here: false, machine: named };
  const view = await deps.workspace.view();
  const listed = [...view.projects, ...view.archived.projects].find((p) => p.id === id && p.away);
  const reachable = new Set(deps.computers().map((c) => c.id));
  const machine = listed?.elsewhere?.machines.find((m) => reachable.has(m.id)) ?? listed?.elsewhere?.machines[0];
  return machine ? { here: false, machine: machine.id } : null;
}

const obj = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const str = (value: unknown, what: string, max: number): string => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Refused(`${what} is required, at most ${max} characters.`);
  return value;
};

/**
 * This computer's own project that `projectId` names, for an operation asked by `from` (another device of the account,
 * as the channel authenticated it; null when asked on this computer). A project kept off Kestrel Connect is refused to
 * every other device, whichever of its names it was asked by: `doing` says what was refused.
 */
export async function ownFor(deps: Pick<ProjectOpsDeps, 'workspace' | 'me' | 'keptOff'>, projectId: string, from: string | null, doing: string): Promise<Project> {
  const project = await ownProjectOf(deps, projectId);
  if (!project) throw new Refused('That project is not on this computer.');
  if (from !== null && deps.keptOff().includes(project.id)) throw new Refused(`${project.name} is kept off Kestrel Connect, so it is ${doing} only on the computer that has it.`);
  return project;
}

/** One change of a project held here, by the function its tab's own route calls; answers what that route answers. */
export async function changeProjectHere(deps: ProjectOpsDeps, args: ProjectChangeArgs, from: string | null = null): Promise<unknown> {
  const project = await ownFor(deps, args.projectId, from, 'changed');
  const id = project.id;
  const v = obj(args.value);
  switch (args.change) {
    case 'setup':
      await deps.workspace.setProjectSetup(id, v.inherits === true ? null : (v as never));
      return deps.setupView(id);
    case 'scripts': {
      const problem = scriptProblem(v.setup) ?? scriptProblem(v.archive);
      if (problem) throw new Refused(problem);
      const setup = v.setup as string;
      const archive = v.archive as string;
      // Keyed by the name the asker knows it under: the asker lays it over its own projects' scripts.
      const saved = (await deps.scripts.set(id, { setup: setup.trim() ? setup : '', archive: archive.trim() ? archive : '' }))[id];
      return { scripts: { [args.projectId]: saved } };
    }
    case 'instructions':
      return { instructions: await deps.workspace.projectMaterial.setInstructions(id, v.text) };
    case 'folderAdd':
      return addFolder(deps.workspace, id, str(v.path, 'path', 4096));
    case 'folderRemove':
      return removeFolder(deps.workspace, id, str(v.folderId, 'folderId', 200));
    case 'folderOrder': {
      const folders = Array.isArray(v.folders) && v.folders.every((f) => typeof f === 'string') ? (v.folders as string[]) : null;
      if (!folders) throw new Refused('folders must be the list of the project’s folder ids, in their new order.');
      return reorderFolders(deps.workspace, id, folders);
    }
    case 'folderDefault':
      return setDefaultFolder(deps.workspace, id, str(v.folderId, 'folderId', 200));
    case 'fileRemove': {
      const file = await deps.files.remove(id, str(v.fileId, 'fileId', 200));
      return { file, files: await deps.files.view(id) };
    }
    case 'fileRestore': {
      const file = await deps.files.restore(id, str(v.fileId, 'fileId', 200));
      return { file, files: await deps.files.view(id) };
    }
  }
}

/** What a project's Settings tab reads of one held here: its setup as GET /api/projects/:id/setup answers, or its scripts keyed by the asked name. */
export async function readProjectHere(deps: ProjectOpsDeps, args: ProjectReadArgs, from: string | null = null): Promise<unknown> {
  const project = await ownFor(deps, args.projectId, from, 'read');
  if (args.what === 'setup') return deps.setupView(project.id);
  const scripts = (await deps.scripts.all())[project.id];
  return { scripts: scripts ? { [args.projectId]: scripts } : {} };
}

/**
 * One file added to a project held here, by the function its Files tab's own upload calls, under the add id the window
 * made. The same add id from the same asker again (it was resent after no answer) answers the file the first made,
 * whatever its name became, and makes no other: the store keeps the add on the file's row, so this holds after a restart.
 * A fresh add id is a fresh file, as on the computer that has the project.
 */
export async function addFileHere(deps: ProjectOpsDeps, args: ConnectOpArgs['project.fileAdd'], from: string | null = null): Promise<unknown> {
  const project = await ownFor(deps, args.projectId, from, 'changed');
  const bytes = Buffer.from(args.data, 'base64');
  const file = await deps.files.add(project.id, { name: args.name, mediaType: args.mediaType, bytes }, `${from ?? 'here'}|${args.addId}`);
  return { file, files: await deps.files.view(project.id) };
}

/** Remove, asked of this computer for one of its projects (named as the asker lists it): the same removal its own Remove does. */
export async function removeProjectHere(deps: ProjectOpsDeps, projectId: string, from: string | null = null): Promise<{ removed: string }> {
  const project = await ownFor(deps, projectId, from, 'removed');
  await deps.workspace.removeProject(project.id);
  deps.removed?.(project.id);
  return { removed: project.id };
}

export function registerProjectOps(held: HeldFunnel, deps: ProjectOpsDeps): void {
  held
    .handle('project.remove', ({ projectId }, from) => removeProjectHere(deps, projectId, from))
    .handle('project.fileAdd', (args, from) => addFileHere(deps, args, from))
    .holdersOf('project', (id) => projectHolder(deps, id))
    .handle('project.change', (args, from) => changeProjectHere(deps, args, from))
    .handle('project.read', (args, from) => readProjectHere(deps, args, from));
}
