import { describe, expect, it } from 'vitest';
import { BUILT_IN_ROLES, kindOf, kindWrites, partKind, partLabel, partOf, presetRoleOf, roleNamed, rolesWith, sanitizeRolePart, sanitizeRoleRun, unknownRoleRefusal, type RoleDef } from '@kestrel/agent-contract/shared/roles';
import { guestEditRefusal, guestFor, guestIntro, sanitizeGuest, writerRefusal } from './worktree-guests.ts';
import { roleOpening, userSaidPart, withRoleOpening, designerText, verifierText } from '@kestrel/agent-host/shared/design-work';
import { fallbackNotice } from '@kestrel/agent-contract/shared/who-does-what';

const QA: RoleDef = { id: 'r-qa', name: 'QA', kind: 'verify', about: 'Runs it and says what it saw' };
const DOCS: RoleDef = { id: 'r-docs', name: 'Docs', kind: 'build', about: 'Writes the docs' };
const SEC: RoleDef = { id: 'r-sec', name: 'Security review', kind: 'review', about: 'Reads for risks' };
const roles = rolesWith([QA, DOCS, SEC]);

describe('roles by kind', () => {
  it('gives every built-in role its execution kind, and an added role the kind it was given', () => {
    expect(BUILT_IN_ROLES.map((r) => [r.id, kindOf(r.id)])).toEqual([['design', 'design'], ['build', 'build'], ['review', 'review'], ['orchestrator', 'build']]);
    expect(kindOf('QA', roles)).toBe('verify');
    expect(kindOf(' security REVIEW ', roles)).toBe('review');
    expect(kindOf('r-docs', roles)).toBe('build');
    expect(kindOf('QA')).toBeNull(); // not a role without the book
    expect(kindOf(null, roles)).toBeNull();
  });

  it('never lets an added role replace a built-in one', () => {
    expect(rolesWith([{ id: 'design', name: 'Mine', kind: 'build', about: '' }]).map((r) => r.name)).toEqual(['Design', 'Build', 'Review', 'Orchestrator']);
    expect(roleNamed('design', roles)?.kind).toBe('design');
  });

  it('writes for design and build only', () => {
    expect(['design', 'build', 'review', 'verify'].map((k) => kindWrites(k as never))).toEqual([true, true, false, false]);
  });

  it('runs an added role with no agent on its kind\'s presets, and verify on none', () => {
    expect(presetRoleOf('build')).toBe('build');
    expect(presetRoleOf('verify')).toBeNull();
  });

  it('carries a built-in role as its id alone, and an added one with its kind and name', () => {
    expect(partOf(roleNamed('design')!)).toEqual({ role: 'design' });
    expect(partOf(QA)).toEqual({ role: 'r-qa', kind: 'verify', name: 'QA' });
    expect(partKind({ role: 'review' })).toBe('review');
    expect(partLabel({ role: 'build' })).toBe('Build');
    expect(partLabel(partOf(DOCS))).toBe('Docs');
    expect(sanitizeRolePart({ role: 'r-qa' })).toBeNull();
    expect(sanitizeRolePart({ role: 'r-qa', kind: 'boss' })).toBeNull();
  });

  it('reads a role run from before kinds as it was, and an added one with its agent', () => {
    expect(sanitizeRoleRun({ role: 'design', brief: 'b', tried: ['p'] })).toEqual({ role: 'design', brief: 'b', tried: ['p'] });
    expect(sanitizeRoleRun({ role: 'r-qa', kind: 'verify', name: 'QA', brief: 'b', tried: [], agent: { id: 'a1', version: 3 } })).toEqual({ role: 'r-qa', kind: 'verify', name: 'QA', brief: 'b', tried: [], agent: { id: 'a1', version: 3 } });
    expect(sanitizeRoleRun({ role: 'design', brief: 'b', tried: [], agent: { id: 'a1', version: 0 } })).toEqual({ role: 'design', brief: 'b', tried: [] });
  });

  it('refuses an unknown role naming the roles there are', () => {
    expect(unknownRoleRefusal('QA', roles)).toBeNull();
    expect(unknownRoleRefusal('Boss', roles)).toBe('Unknown role "Boss". The roles here are: Design (design), Build (build), Review (review), Orchestrator (build), QA (verify), Docs (build), Security review (review); or leave role out.');
  });
});

describe('behaviour keyed on the kind', () => {
  it('makes a guest of a verify or review kind read only, and one of a build kind a writer', () => {
    const qa = guestFor('h', partOf(QA));
    expect(qa).toEqual({ hostId: 'h', role: 'r-qa', kind: 'verify', name: 'QA', writes: false });
    expect(guestEditRefusal(qa, '/wt/a.css')).toMatch(/a verifier does not change files/);
    expect(guestFor('h', partOf(DOCS)).writes).toBe(true);
    expect(guestFor('h', partOf(SEC)).writes).toBe(false);
    expect(sanitizeGuest({ hostId: 'h', ...partOf(SEC), writes: true })?.writes).toBe(false);
    expect(sanitizeGuest({ hostId: 'h', role: 'r-qa' })).toBeNull();
    expect(sanitizeGuest({ hostId: 'h', role: 'design', writes: false })).toEqual({ hostId: 'h', role: 'design', writes: true });
  });

  it('words an added role by its own name', () => {
    expect(guestIntro(partOf(QA), 'Fix the inputs')).toMatch(/^You are doing the QA part for the session "Fix the inputs".*you change no file/s);
    expect(guestIntro(partOf(DOCS), 'Fix the inputs')).toMatch(/^You are doing the Docs part of the task/);
    expect(writerRefusal({ title: 'Notes', ...partOf(DOCS) }, 1)).toMatch(/is doing the Docs part/);
    expect(fallbackNotice(partOf(DOCS), { id: 'a', name: 'A', agent: 'claude', model: '', effort: '', fast: false }, 'is not connected', { id: 'b', name: 'B', agent: 'codex', model: '', effort: '', fast: false }, false)).toMatch(/^Docs: /);
  });

  it('opens Design work and shows the user\'s words by kind, whatever the role is called', () => {
    expect(roleOpening('design')).toBe(designerText());
    expect(roleOpening('verify')).toBe(verifierText());
    expect(roleOpening('verify')).toMatch(/^How to do QA work: .*Call verify_report last/s);
    expect(roleOpening('build')).toBe('');
    const said = { messages: [{ text: 'Make it calm', at: 1 }] };
    expect(userSaidPart('build', said as never)).toBe('');
    expect(userSaidPart('design', said as never)).not.toBe('');
    expect(withRoleOpening('build', 'Brief')).toBe('Brief');
  });
});
