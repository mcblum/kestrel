// A project's tabs for a project only other computers have (one account, one view): each write its tab's own route
// takes here becomes `project.change`, carried by the funnel to a computer that holds it (held-ops.ts), and answered
// with what that computer's route answers. Reads come from the account's copy, as before.
//
//   PUT    /api/projects/:id/setup                     setup
//   PUT    /api/projects/:id/instructions   { text }   instructions
//   DELETE /api/projects/:id/files/:fileId             fileRemove
//   POST   /api/projects/:id/files/:fileId/restore     fileRestore
//   POST   /api/projects/:id/folders        { path }   folderAdd
//   DELETE /api/projects/:id/folders/:folderId         folderRemove
//   POST   /api/projects/:id/folders/order  { folders } folderOrder
//   POST   /api/projects/:id/folders/default { folderId } folderDefault
//   PUT    /api/project-scripts  { projectId, setup, archive }   scripts (scriptsChange)
import type { ProjectChange, ProjectChangeArgs } from '@kestrel/agent-contract/shared/connect-ops';
import type { Project } from '@kestrel/agent-contract/model';
import { NotAnswered } from '@kestrel/held';

type ReadBody = () => Promise<Record<string, unknown>>;
export type PerformChange = (args: ProjectChangeArgs) => Promise<unknown>;

/** The change a write to a project's tab is, with its value; null when the path is not one of them. */
export async function awayChangeOf(parts: readonly string[], method: string, readBody: ReadBody): Promise<{ change: ProjectChange; value: unknown; status: number } | null> {
  const [, , , tab, sub, leaf] = parts;
  if (tab === 'setup' && parts.length === 4 && method === 'PUT') return { change: 'setup', value: await readBody(), status: 200 };
  if (tab === 'instructions' && parts.length === 4 && method === 'PUT') return { change: 'instructions', value: { text: (await readBody()).text }, status: 200 };
  if (tab === 'files' && parts.length === 5 && method === 'DELETE') return { change: 'fileRemove', value: { fileId: sub }, status: 200 };
  if (tab === 'files' && parts.length === 6 && leaf === 'restore' && method === 'POST') return { change: 'fileRestore', value: { fileId: sub }, status: 200 };
  if (tab !== 'folders') return null;
  if (parts.length === 4 && method === 'POST') return { change: 'folderAdd', value: { path: (await readBody()).path }, status: 201 };
  if (parts.length === 5 && sub === 'order' && method === 'POST') return { change: 'folderOrder', value: { folders: (await readBody()).folders }, status: 200 };
  if (parts.length === 5 && sub === 'default' && method === 'POST') return { change: 'folderDefault', value: { folderId: (await readBody()).folderId }, status: 200 };
  if (parts.length === 5 && method === 'DELETE') return { change: 'folderRemove', value: { folderId: sub }, status: 200 };
  return null;
}

/** A write to a tab of a project only other computers have, carried out by one that holds it; null when not one of them. */
export async function awayProjectRoute(projectId: string, parts: readonly string[], method: string, readBody: ReadBody, perform: PerformChange): Promise<{ status: number; body: unknown } | null> {
  const asked = await awayChangeOf(parts, method, readBody);
  if (!asked) return null;
  return { status: asked.status, body: await perform({ projectId, change: asked.change, value: asked.value }) };
}

/** Settings → Scripts for a project only other computers have. */
export async function awayScriptsRoute(body: Record<string, unknown>, perform: PerformChange): Promise<{ status: number; body: unknown }> {
  return { status: 200, body: await perform({ projectId: body.projectId as string, change: 'scripts', value: { setup: body.setup, archive: body.archive } }) };
}

/**
 * Remove on a project only other computers have: asked of every computer that holds it, each by name. Null when every one
 * removed it; else what to say, naming each that did not (a late answer is said as not known, never as a refusal).
 */
export async function removeAwayProject(project: Pick<Project, 'name' | 'elsewhere'>, remove: (machine: string) => Promise<unknown>): Promise<string | null> {
  const machines = project.elsewhere?.machines ?? [];
  if (machines.length === 0) return `${project.name} is not on any computer of the account that can be asked.`;
  const outcomes = await Promise.all(machines.map(async (m) => {
    try {
      await remove(m.id);
      return null;
    } catch (error) {
      if (error instanceof NotAnswered) return `${m.name} did not answer, so it may still have ${project.name}; try Remove again.`;
      return `${m.name}: ${error instanceof Error ? error.message : String(error)}`;
    }
  }));
  const failed = outcomes.filter((o): o is string => o !== null);
  if (failed.length === 0) return null;
  const done = machines.filter((_, i) => outcomes[i] === null).map((m) => m.name);
  return `${done.length > 0 ? `Removed on ${done.join(' and ')}. ` : ''}${failed.join(' ')}`;
}

