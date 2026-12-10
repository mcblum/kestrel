import { arriving, JOBS_LIST, jobsLabel, kept, travelling, type JobPrivacy } from '../../shared/account-jobs.ts';
import type { Workspace } from '../../workspace.ts';
import { BookSync, type BookPart, type BookSyncDeps } from './book-sync.ts';

export async function keptJobProjects(workspace: Workspace, off: readonly string[]): Promise<string[]> {
  const state = await workspace.state();
  const projects = [...state.projects, ...state.archived.projects].filter((project) => off.includes(project.id));
  return [...off, ...(await Promise.all(projects.map((project) => workspace.repos.ofProject(project)))).flat()];
}

export function jobsPart(workspace: Workspace): BookPart<JobPrivacy> {
  return {
    name: 'jobs-sync',
    what: 'the jobs',
    list: JOBS_LIST,
    label: jobsLabel,
    kind: 'jobs',
    book: workspace.jobs,
    context: async (desk, off) => ({ me: desk.id, keptOff: await keptJobProjects(workspace, off) }),
    outgoing: travelling,
    incoming: arriving,
    kept,
    sessions: async () => new Set(),
  };
}

export class JobsSync extends BookSync<JobPrivacy> {
  constructor(deps: BookSyncDeps & { source: Workspace }) {
    super(jobsPart(deps.source), deps);
  }
}
