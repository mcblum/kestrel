import type { Workspace } from '../workspace.ts';
import { awayIdOfFolder, awayIdOfRepo, isAwayProjectId } from '@kestrel/agent-contract/shared/account-projects';

export interface VaultProject {
  id: string;
  name: string;
  localId?: string;
  aliases: { machine: string; id: string }[];
}

/** Same primary repository as the account project. A project without a remote belongs to its machine. */
export async function vaultProjects(workspace: Pick<Workspace, 'view' | 'repos'>, local: string): Promise<VaultProject[]> {
  const view = await workspace.view();
  return await Promise.all([...view.projects, ...view.archived.projects].map(async (project) => {
    const away = project.elsewhere;
    const repo = away ? away.repos[0] : (await workspace.repos.ofProject(project))[0];
    const id = repo ? awayIdOfRepo(repo) : away ? project.id : awayIdOfFolder(local, project.id);
    const peers = (away?.machines ?? project.alsoOn ?? []).flatMap((machine) => machine.projectId
      ? [{ machine: machine.id, id: machine.projectId }] : []);
    return { id, name: project.name, ...(away ? {} : { localId: project.id }), aliases: peers };
  }));
}

/** Interpret old unqualified IDs only on the computer that assigned them. */
export function vaultProjectId(projects: readonly VaultProject[], source: string, local: string, id: string): string {
  if (isAwayProjectId(id)) return id;
  const project = projects.find((project) => (source === local && project.localId === id) ||
    project.aliases.some((alias) => alias.machine === source && alias.id === id));
  return project?.id ?? awayIdOfFolder(source, id);
}
