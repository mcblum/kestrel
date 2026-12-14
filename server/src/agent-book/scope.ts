// What the agents' pages say of an agent's scope and of the roles no agent fills, from the scopes route
// (agent-book/routes.ts `AgentScope`), the book and the factories. Pure and browser-safe: the page and its tests use it.
import { localAgentProject, type AccountAgent } from '../shared/account-agents.ts';
import { defaultFactoryOf, whoDoes, type FactoryCover } from '../shared/account-factories.ts';
import type { RoleDef } from '../shared/roles.ts';

/** A project as the agents' pages name a scope: an agent is scoped by repository key, the user reads the project's name. */
export interface AgentScope {
  projectId: string;
  name: string;
  /** Its repositories' keys; none for a plain folder or a repository with no remote. */
  keys: string[];
}

/** Whether the definition belongs directly to this project. */
export const projectOwnsAgent = (scope: AgentScope, agent: AccountAgent): boolean =>
  agent.def.factory === null && (scope.keys.includes(agent.def.scope) || localAgentProject(scope.projectId) === agent.def.scope);

/** What an agent's scope is called: its whole factory, the project whose repository it is, or the key itself. */
export function scopeName(scope: string, projects: readonly AgentScope[]): string {
  if (scope === 'all') return 'Whole factory';
  return projects.find((p) => p.keys.includes(scope) || localAgentProject(p.projectId) === scope)?.name ?? scope;
}

/**
 * Per project, the roles no agent fills there outside a run (by `whoDoes` in the project's default factory, the rule a
 * delegation is given by): they run on their presets.
 */
export function rolesOnPresets(projects: readonly AgentScope[], roles: readonly RoleDef[], agents: readonly AccountAgent[], homes: { factories: readonly FactoryCover[]; defaults: Readonly<Record<string, string>> }): { project: AgentScope; roles: RoleDef[] }[] {
  return projects
    .map((project) => {
      const factory = defaultFactoryOf(project.keys, homes.factories, homes.defaults);
      return { project, roles: roles.filter((r) => !whoDoes(r.id, project.keys, factory, agents, localAgentProject(project.projectId))) };
    })
    .filter((row) => row.roles.length > 0);
}
