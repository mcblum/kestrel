import { describe, expect, it } from 'vitest';
import type { AccountAgent } from '@kestrel/agent-contract/shared/account-agents';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/shared/roles';
import { NOBODY } from '@kestrel/agent-contract/shared/who-does-what';
import { destinationRole, rolesOnPresets, scopeName, sessionAgents } from './scope.ts';

const agent = (id: string, role: string, scope: string): AccountAgent => ({
  id, head: { at: 1, by: 'local' }, text: { text: '', version: 1 }, versions: [], files: [], learn: null, lessons: [], quiet: false,
  def: { name: id, role, factory: 'f1', scope, runner: { preset: 'Quick' }, fallbacks: [], servers: [], done: '', run: null },
});
const projects = [
  { projectId: 'p1', name: 'Shop', keys: ['example.org/team/shop'] },
  { projectId: 'p2', name: 'Notes', keys: ['example.org/team/notes'] },
  { projectId: 'p3', name: 'Loose', keys: ['example.org/team/loose'] },
];

// Both projects are in one factory, f1, so it is their default.
const homes = { factories: [{ id: 'f1', projects: ['example.org/team/shop', 'example.org/team/notes'] }], defaults: {} };

describe('scopes on the agents’ pages', () => {
  it('names a scope by its project, else by its key', () => {
    expect(scopeName('all', projects)).toBe('Whole factory');
    expect(scopeName('example.org/team/shop', projects)).toBe('Shop');
    expect(scopeName('example.org/team/gone', projects)).toBe('example.org/team/gone');
  });

  it('lists, per project, the roles no agent fills there, by the rule a part is given by', () => {
    const agents = [agent('a', 'design', 'example.org/team/shop'), agent('b', 'review', 'all')];
    expect(rolesOnPresets(projects, BUILT_IN_ROLES, agents, homes).map((r) => [r.project.name, r.roles.map((x) => x.id)])).toEqual([
      ['Shop', ['build', 'orchestrator']],
      ['Notes', ['design', 'build', 'orchestrator']],
      ['Loose', ['design', 'build', 'review', 'orchestrator']],
    ]);
    expect(rolesOnPresets(projects, BUILT_IN_ROLES, [agent('c', 'design', 'all'), agent('d', 'build', 'all'), agent('e', 'review', 'all'), agent('f', 'orchestrator', 'all')], homes).map((r) => r.project.name)).toEqual(['Loose']);
  });
});

it('puts project orchestrators first and keeps identities distinct on a shared runner', () => {
  const local = agent('coordinator', 'orchestrator', 'local:p1');
  local.def.factory = null;
  const agents = [agent('writer', 'build', projects[0]!.keys[0]!), agent('other', 'review', projects[1]!.keys[0]!),
    agent('wide', 'orchestrator', 'all'), agent('scoped', 'orchestrator', projects[0]!.keys[0]!), local];
  const preset = { id: 'p', name: 'Quick', agent: 'claude', model: '', effort: '', fast: false } as const;
  const choices = sessionAgents(projects[0]!, 'f1', agents, BUILT_IN_ROLES, [preset]);
  expect(choices.map(c => c.id)).toEqual(['coordinator', 'scoped', 'wide', 'writer']);
  expect(sessionAgents(projects[0]!, null, agents, BUILT_IN_ROLES, [preset]).map(c => c.id)).toEqual(['coordinator']);
  expect(sessionAgents(projects[0]!, 'f1', agents, BUILT_IN_ROLES, [])).toEqual([]);
});

it('uses the Orchestrate preference independently of Build and keeps the provider on a fork', () => {
  const build = { id: 'b', name: 'Build', agent: 'claude', model: '', effort: '', fast: false } as const;
  const lead = { ...build, id: 'lead', agent: 'codex' } as const;
  const backup = { ...build, id: 'second' };
  const who = { ...NOBODY, roles: { ...NOBODY.roles, build: 'b' }, presets: [build, lead, backup], orchestrators: ['lead', 'second'] };
  const role = BUILT_IN_ROLES.find(r => r.id === 'orchestrator')!;
  const choices = [{ id: 'lead-agent', name: 'Lead', role, runner: lead, fallbacks: [], version: 1, factory: null }];
  expect(destinationRole(role, [], who).runner).toBeUndefined();
  expect(destinationRole(role, choices, who).runner).toBe(lead);
  expect(destinationRole(role, choices, who, 'claude').runner).toBe(backup);
  expect(destinationRole(role, choices, who, 'opencode').runner).toBeUndefined();
});
