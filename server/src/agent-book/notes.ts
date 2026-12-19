// Which projects have an agent's notes file (Factories, docs/designs/factories.md section 16, "The repo's own notes";
// shared/agent-notes.ts). Two readings, both by git and never of a working tree's files:
//
// - At a session's start (`notesAtStart`): is the file of its agent's role there at the commit the session starts from,
//   in its own working tree. When it is, the agent's block names it; when not, nothing is said.
// - For the agent's page (`AgentNotes`): for each agent, each project it serves that this computer has, is the file on
//   the project's default branch as last fetched. One background pass through the one runner, asked for when an agent or
//   a factory changes and when a project's base is fetched, never on a timer of its own and never per request. Its
//   answers are this computer's fields of the agents' parts record (agent-book/parts.ts), so they travel to every
//   computer and the page reads them from the agents' view, worked out once per change.
import { git } from '../git.ts';
import { knowledgeRef } from '../knowledge/repo.ts';
import type { Project } from '@kestrel/agent-contract/model';
import { Runner } from '../background/runner.ts';
import type { Background } from '../background/registry.ts';
import { localAgentProject, type AccountAgent } from '@kestrel/agent-contract/shared/account-agents';
import { agentRepos, notesPathOf, notesPathProblem, type NotesAnswers } from '@kestrel/agent-contract/shared/agent-notes';
import { roleNamed, type RoleDef } from '@kestrel/agent-contract/shared/roles';

/** Whether `path` is a file at `commit` of the repository at `directory`; false for a path that leaves it, or anything git cannot say. */
export async function notesAt(directory: string, path: string, commit = 'HEAD'): Promise<boolean> {
  if (notesPathProblem(path)) return false;
  const type = (await git(directory, ['cat-file', '-t', `${commit}:${path}`], { allowFail: true })).trim();
  return type === 'blob';
}

/**
 * The notes path of a session's agent when the file is there at the commit its working tree starts from, else null: what
 * the agent's block names (shared/agent-brief.ts). Read at that commit by git, in the session's own working tree.
 */
export async function notesAtStart(directory: string | null, agent: Pick<AccountAgent, 'def'>, roleName: string): Promise<string | null> {
  if (!directory) return null;
  const commit = (await git(directory, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], { allowFail: true })).trim();
  if (!commit) return null;
  const path = notesPathOf(agent.def, roleName);
  return (await notesAt(directory, path, commit)) ? path : null;
}

export interface AgentNotesDeps {
  /** The agents and roles as the book holds them. */
  agents(): Promise<{ agents: readonly AccountAgent[]; roles: readonly RoleDef[] }>;
  /** The account's factories, with their projects by repository key. */
  factories(): Promise<readonly { id: string; projects: readonly string[] }[]>;
  /** This computer's projects. */
  projects(): Promise<readonly Project[]>;
  /** A git folder's repository keys. */
  folderRepos(path: string): Promise<string[]>;
  /** This computer's answers kept (agent-book/parts.ts `setOwnNotes`). */
  save(answers: NotesAnswers): Promise<void>;
  /** Whether the file is on the folder's default branch as last fetched; git by default. */
  hasNotes?(folder: string, path: string): Promise<boolean>;
  registry: Background | null;
}

/** The default branch as last fetched (the knowledge base's own rule, knowledge/repo.ts), and the file at it. */
export async function onDefaultBranch(folder: string, path: string): Promise<boolean> {
  const ref = await knowledgeRef(folder);
  return ref ? notesAt(folder, path, ref) : false;
}

export class AgentNotes {
  private readonly runner: Runner;

  constructor(private readonly deps: AgentNotesDeps) {
    this.runner = new Runner({ name: 'agent-notes', failure: 'could not look for the agents\' notes files', pass: () => this.pass(), registry: deps.registry });
  }

  /** Look again soon: an agent or a factory changed, or a project's base was fetched. */
  kick(): void {
    this.runner.later(0, undefined);
  }

  /** One pass now (tests, and the first at start). */
  run(): Promise<void> {
    return this.runner.run(undefined);
  }

  close(): Promise<void> {
    return this.runner.close();
  }

  private async pass(): Promise<void> {
    const [{ agents, roles }, factories, projects] = await Promise.all([this.deps.agents(), this.deps.factories(), this.deps.projects()]);
    const has = this.deps.hasNotes ?? onDefaultBranch;
    // Each git folder here by its repository keys, once a pass.
    const folders = (await Promise.all(projects.filter((p) => !p.away).flatMap((p) => p.folders.filter((f) => f.isGit).map(async (f) => ({ project: p.id, path: f.path, repos: await this.deps.folderRepos(f.path) }))))).flat();
    const answers: NotesAnswers = {};
    for (const agent of agents) {
      const path = notesPathOf(agent.def, roleNamed(agent.def.role, roles)?.name ?? agent.def.role);
      const mine: NotesAnswers[string] = {};
      for (const repo of agentRepos(agent, factories)) {
        const folder = folders.find((f) => f.repos.includes(repo) || localAgentProject(f.project) === repo);
        if (folder) mine[repo] = { project: folder.project, has: await has(folder.path, path), path };
      }
      if (Object.keys(mine).length > 0) answers[agent.id] = mine;
    }
    await this.deps.save(answers);
  }
}
