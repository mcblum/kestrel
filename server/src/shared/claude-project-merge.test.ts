import { describe, expect, it } from 'vitest';
import { claudeProjectMerge, claudeVariant, INSTRUCTIONS_FILE, intoChoices, newProjectName, safeFileName, sameNameProject } from './claude-project-merge.ts';
import { PROJECT_INSTRUCTIONS_MAX } from '@kestrel/agent-contract/shared/project-instructions';
import { PROJECT_FILE_MAX, PROJECT_FILES_MAX } from '@kestrel/agent-contract/shared/project-files';

const doc = (name: string, sha256 = name, size = 10) => ({ name, size, sha256 });
const source = (over: Partial<Parameters<typeof claudeProjectMerge>[0]> = {}) => ({ name: 'Cafe', instructions: 'Answer briefly.', docs: [doc('suppliers.md')], ...over });
const empty = { instructions: null, files: [] };

describe('claudeProjectMerge', () => {
  it('into a new project: its instructions set and its documents added', () => {
    const plan = claudeProjectMerge(source(), empty);
    expect(plan.instructions).toEqual({ kind: 'set', text: 'Answer briefly.' });
    expect(plan.files).toEqual([{ from: 'suppliers.md', name: 'suppliers.md', size: 10, action: 'add' }]);
    expect(plan.lines).toEqual(['Its instructions become the project’s instructions.', '1 file is added.']);
  });

  it('sets the instructions of a project that has none, and adds after the project’s own otherwise, under a line naming the Claude Project', () => {
    expect(claudeProjectMerge(source(), { name: 'Wren', instructions: '  ', files: [] }).instructions.kind).toBe('set');
    const plan = claudeProjectMerge(source(), { name: 'Wren', instructions: 'Use pnpm.\n', files: [] });
    expect(plan.instructions).toEqual({ kind: 'append', text: 'Use pnpm.\n\nFrom the Claude Project “Cafe”:\n\nAnswer briefly.', added: '\n\nFrom the Claude Project “Cafe”:\n\nAnswer briefly.' });
    expect(plan.lines[0]).toBe('Its instructions are added after Wren’s own, under a line naming “Cafe”.');
  });

  it('adds the instructions as a file when together they would pass the limit', () => {
    const own = 'x'.repeat(PROJECT_INSTRUCTIONS_MAX - 10);
    const plan = claudeProjectMerge(source(), { name: 'Wren', instructions: own, files: [] }, (text) => ({ name: INSTRUCTIONS_FILE, size: text.length, sha256: 'h' }));
    expect(plan.instructions).toEqual({ kind: 'file', name: INSTRUCTIONS_FILE, text: 'Answer briefly.' });
    expect(plan.files.at(-1)).toEqual({ from: INSTRUCTIONS_FILE, name: INSTRUCTIONS_FILE, size: 15, action: 'add' });
    expect(plan.lines[0]).toBe('Its instructions are added as the file “Claude Project instructions.md”: with Wren’s own they would pass 8,000 characters.');
  });

  it('brings no instructions when the Claude Project has none', () => {
    expect(claudeProjectMerge(source({ instructions: ' ', docs: [] }), empty)).toEqual({ instructions: { kind: 'none' }, files: [], lines: ['It has no instructions or files to bring.'] });
  });

  it('skips a file of the same name and content, and adds one of the same name and other content as “(Claude)”, case aside', () => {
    const plan = claudeProjectMerge(source({ docs: [doc('Suppliers.md', 'same'), doc('menu.md', 'new'), doc('notes')] }), { name: 'Wren', instructions: null, files: [doc('suppliers.md', 'same'), doc('MENU.md', 'old'), doc('notes', 'other')] });
    expect(plan.files.map((f) => [f.from, f.name, f.action])).toEqual([['Suppliers.md', 'suppliers.md', 'skip'], ['menu.md', 'menu (Claude).md', 'renamed'], ['notes', 'notes (Claude)', 'renamed']]);
    expect(plan.lines).toContain('Already there, skipped: “Suppliers.md”.');
    expect(plan.lines).toContain('Added under another name, because the project has a different file of that name: “menu.md” as “menu (Claude).md”, “notes” as “notes (Claude)”.');
  });

  it('skips a document imported before under its “(Claude)” name', () => {
    const plan = claudeProjectMerge(source({ docs: [doc('menu.md', 'new')] }), { instructions: null, files: [doc('menu.md', 'old'), doc('menu (Claude).md', 'new')] });
    expect(plan.files).toEqual([{ from: 'menu.md', name: 'menu (Claude).md', size: 10, action: 'skip' }]);
  });

  it('keeps to the 200 MB a project’s files take, and names what does not fit', () => {
    const big = PROJECT_FILE_MAX;
    const full = Array.from({ length: Math.floor(PROJECT_FILES_MAX / big) }, (_, i) => doc(`f${i}`, `f${i}`, big));
    const plan = claudeProjectMerge(source({ docs: [doc('a.md', 'a', 1024), doc('b.md', 'b', big + 1)] }), { name: 'Wren', instructions: null, files: full });
    expect(plan.files.map((f) => f.action)).toEqual(['no-room', 'refused']);
    expect(plan.lines).toContain('Not added, past the 200 MB a project’s files can take: “a.md”.');
    expect(plan.lines.some((l) => l.startsWith('Not added, “b.md”: It is'))).toBe(true);
  });

  it('makes a document’s name one a project file may have', () => {
    expect(safeFileName('notes/2026.md')).toBe('notes-2026.md');
    expect(safeFileName('.hidden')).toBe('hidden');
    expect(safeFileName('a'.repeat(200) + '.md')).toHaveLength(120);
    expect(claudeVariant('menu.tar')).toBe('menu (Claude).tar');
    expect(claudeProjectMerge(source({ docs: [doc('', 'x', 4), doc('e.md', 'e', 0)] }), empty).files.map((f) => f.action)).toEqual(['add', 'refused']);
  });
});

describe('which project a Claude Project goes into', () => {
  const projects = [{ id: 'w', name: 'Wren' }, { id: 'c', name: 'my  Cafe' }];
  it('offers the one of the same name first, case and spacing ignored, and never chooses it', () => {
    expect(sameNameProject('My Cafe', projects)?.id).toBe('c');
    expect(sameNameProject('Cafes', projects)).toBeNull();
    expect(intoChoices('mycafe', projects).map((p) => p.id)).toEqual(['c', 'w']);
  });
  it('names a new project after it, with “(Claude)” when the name is in use', () => {
    expect(newProjectName('Bakery', projects)).toBe('Bakery');
    expect(newProjectName('wren', projects)).toBe('wren (Claude)');
    expect(newProjectName('Wren', [...projects, { name: 'Wren (Claude)' }])).toBe('Wren (Claude 2)');
  });
});
