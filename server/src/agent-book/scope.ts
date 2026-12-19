// What the agents' pages say of an agent's scope and of the roles no agent fills, from the scopes route
// (agent-book/routes.ts `AgentScope`), the book and the factories. Pure and browser-safe: the page and its tests use it.
import { orchestratorsOf, runnersOf, type WhoDoesWhat, type ModelPreset } from '@kestrel/agent-contract/shared/who-does-what';
import { agentRunners, localAgentProject, type AccountAgent } from '@kestrel/agent-contract/shared/account-agents';
import { defaultFactoryOf, whoDoes, type FactoryCover } from '@kestrel/agent-contract/shared/account-factories';
import { partOf, presetRoleOf, type RoleDef, type RoleRun } from '@kestrel/agent-contract/shared/roles';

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

/** New sessions can use project definitions and the default factory's eligible definitions. */
export interface SessionAgent {
  id: string;
  name: string;
  role: RoleDef;
  runner: ModelPreset;
  fallbacks: ModelPreset[];
  version: number;
  factory: string | null;
}

/** One agent as a session's choice, whatever its scope; undefined when its role or its runner is gone. */
export function sessionAgentOf(agent: AccountAgent, roles: readonly RoleDef[], presets: readonly ModelPreset[]): SessionAgent | undefined {
  const { def } = agent;
  const role = roles.find(r => r.id === def.role);
  const [runner, ...fallbacks] = agentRunners(agent, presets);
  return role && runner ? { id: agent.id, name: def.name, role, runner, fallbacks, version: agent.text.version, factory: def.factory } : undefined;
}

/** An agent as the Preset menu draws it: a running session's own agent is named even when its role or runner is gone. */
export type ShownAgent = Pick<SessionAgent, 'id' | 'name'> & Partial<Pick<SessionAgent, 'role' | 'runner'>>;

export function sessionAgents(project: AgentScope, factory: string | null, agents: readonly AccountAgent[], roles: readonly RoleDef[], presets: readonly ModelPreset[]): SessionAgent[] {
  const choices: SessionAgent[] = [];
  const rank = new Map<string, number>();
  for (const agent of agents) {
    const { def } = agent;
    if (!projectOwnsAgent(project, agent) && !(factory && def.factory === factory && (def.scope === 'all' || project.keys.includes(def.scope)))) continue;
    rank.set(agent.id, def.scope === 'all' ? 3 : def.factory ? 2 : def.scope === localAgentProject(project.projectId) ? 1 : 0);
    const choice = sessionAgentOf(agent, roles, presets);
    if (choice) choices.push(choice);
  }
  // Keep the assignment order within each group, including when several agents fill one role.
  return choices.sort((a, b) => Number(b.role.id === 'orchestrator') - Number(a.role.id === 'orchestrator') || rank.get(a.id)! - rank.get(b.id)!);
}

/** The role follows the work. A conversation fork can only resume on its original provider. */
export function destinationRole(role: RoleDef, choices: SessionAgent[], who: WhoDoesWhat, provider?: ModelPreset['agent']) {
  const selected = choices.find(a => a.role.id === role.id);
  const presetRole = presetRoleOf(role.kind);
  const defaults = role.id === 'orchestrator' ? (selected ? orchestratorsOf(who) : []) : presetRole ? runnersOf(who, presetRole) : [];
  const runner = [...(selected ? [selected.runner, ...selected.fallbacks] : []), ...defaults].find(r => !provider || r.agent === provider);
  return { role, selected, runner };
}

export function sessionRoleRun({ role, selected, runner }: ReturnType<typeof destinationRole>, brief: string): RoleRun {
  const agent = selected && { id: selected.id, version: selected.version, ...(selected.factory ? { factory: selected.factory } : {}) };
  return { ...partOf(role), brief, tried: runner ? [runner.id] : [], ...(agent ? { agent } : {}) };
}
