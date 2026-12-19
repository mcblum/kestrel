// The repository's own notes for an agent (shared/agent-notes.ts; Factories design section 16).
import { describe, expect, it } from 'vitest';
import { defaultNotesPath, notesPathOf, notesPathProblem, notesRowsOf, notesRowText, travellingNotes, withOwnNotes, notesKey } from '@kestrel/agent-contract/shared/agent-notes';
import { agentDefinitionProblem, cleanDefinition } from '@kestrel/agent-contract/shared/account-agents';
import { rolesWith } from '@kestrel/agent-contract/shared/roles';
import { arrivingParts, keptParts, travellingParts } from './agent-parts.ts';

describe('the notes path', () => {
  it('is agents/<role>.md by default, the role lowercased with spaces as dashes', () => {
    expect(defaultNotesPath('Design')).toBe('agents/design.md');
    expect(defaultNotesPath('QA')).toBe('agents/qa.md');
    expect(defaultNotesPath('iOS  Designer')).toBe('agents/ios-designer.md');
    expect(defaultNotesPath('../../etc')).toBe('agents/etc.md');
  });
  it('is the one the definition names when it names one', () => {
    expect(notesPathOf({ notes: 'docs/agents/ios-design.md' }, 'Design')).toBe('docs/agents/ios-design.md');
    expect(notesPathOf({}, 'Build')).toBe('agents/build.md');
  });
  it('refuses a path that leaves the repository, with the reason', () => {
    expect(notesPathProblem('agents/design.md')).toBeNull();
    expect(notesPathProblem('../outside.md')).toMatch(/leaves the repository/);
    expect(notesPathProblem('agents/../../x.md')).toMatch(/leaves the repository/);
    expect(notesPathProblem('/etc/passwd')).toMatch(/not inside the repository/);
    expect(notesPathProblem('C:\\notes.md')).toMatch(/not inside the repository/);
    expect(notesPathProblem('~/notes.md')).toMatch(/not inside the repository/);
    expect(notesPathProblem('.git/config')).toMatch(/git's own folder/);
    expect(notesPathProblem('agents/')).toMatch(/not a file path/);
    expect(notesPathProblem('a'.repeat(201))).toMatch(/at most 200/);
  });
  it('is checked with the definition, and kept on it only when set', () => {
    const roles = rolesWith([]);
    const def = { name: 'iOS designer', role: 'design', scope: 'all', runner: { preset: 'Fast' }, fallbacks: [], servers: [], done: '', run: null };
    expect(agentDefinitionProblem({ ...def, notes: '../x.md' }, roles)).toMatch(/^iOS designer: .*leaves the repository/);
    expect(agentDefinitionProblem({ ...def, notes: 'docs/design.md' }, roles)).toBeNull();
    expect(cleanDefinition({ ...def, notes: ' docs/design.md ' }, roles).notes).toBe('docs/design.md');
    expect('notes' in cleanDefinition(def, roles)).toBe(false);
  });
});

describe('which projects have notes, across the account', () => {
  const here = withOwnNotes({}, 'laptop', { a1: { 'example.org/team/app': { project: 'p1', has: true }, 'example.org/team/web': { project: 'p2', has: false } } }, 5);
  const there = withOwnNotes({}, 'mini', { a1: { 'example.org/team/tv': { project: 'q1', has: true } } }, 6);
  const fields = { ...here, ...there };
  const repos = ['example.org/team/app', 'example.org/team/web', 'example.org/team/tv', 'example.org/team/watch'];

  it('answers yes or no for a project this computer has, another computer\'s answer for one only it has, and unknown for the rest', () => {
    const rows = notesRowsOf('a1', repos, 'agents/design.md', fields, 'laptop', 'local');
    expect(rows).toEqual([
      { repo: 'example.org/team/app', state: 'yes', machine: null, path: 'agents/design.md' },
      { repo: 'example.org/team/web', state: 'no', machine: null, path: 'agents/design.md' },
      { repo: 'example.org/team/tv', state: 'yes', machine: 'mini', path: 'agents/design.md' },
      { repo: 'example.org/team/watch', state: 'unknown', machine: null, path: 'agents/design.md' },
    ]);
    expect(notesRowText(rows[2]!, () => 'Mac mini')).toBe('example.org/team/tv: has agents/design.md (on Mac mini)');
    expect(notesRowText(rows[3]!, () => '')).toMatch(/not on any computer that answered/);
  });
  it('keeps an unchanged answer\'s stamp, and sends only its own, less a kept-off project', () => {
    expect(withOwnNotes(fields, 'laptop', { a1: { 'example.org/team/app': { project: 'p1', has: true }, 'example.org/team/web': { project: 'p2', has: false } } }, 99)[notesKey('laptop', 'a1')]![0]).toBe(5);
    const out = travellingNotes(fields, 'laptop', 'local', ['p2']);
    expect(Object.keys(out)).toEqual([notesKey('laptop', 'a1')]);
    expect(JSON.stringify(out)).not.toContain('team/web');
  });

  it('travels with the agents\' parts record, and is kept as it arrives', () => {
    const out = travellingParts(fields, { me: 'laptop', keptOff: [] });
    expect(Object.keys(out)).toEqual([notesKey('laptop', 'a1')]);
    expect(Object.keys(keptParts(arrivingParts(there), null))).toEqual([notesKey('mini', 'a1')]);
  });
});
