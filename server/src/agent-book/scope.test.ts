import { describe, expect, it } from 'vitest';
import type { AccountAgent } from '../shared/account-agents.ts';
import { BUILT_IN_ROLES } from '../shared/roles.ts';
import { rolesOnPresets, scopeName } from './scope.ts';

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
      ['Shop', ['build']],
      ['Notes', ['design', 'build']],
      ['Loose', ['design', 'build', 'review']],
    ]);
    expect(rolesOnPresets(projects, BUILT_IN_ROLES, [agent('c', 'design', 'all'), agent('d', 'build', 'all'), agent('e', 'review', 'all')], homes).map((r) => r.project.name)).toEqual(['Loose']);
  });
});
