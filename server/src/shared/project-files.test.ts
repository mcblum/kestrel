import { describe, expect, test } from 'vitest';
import { fileNameProblem, fileSizeProblem, filesText, filesUsage, PROJECT_FILE_MAX, PROJECT_FILES_LISTED, PROJECT_FILES_MAX, uniqueFileName } from '@kestrel/agent-contract/shared/project-files';

describe('project file names', () => {
  test('a plain file name is fine', () => {
    for (const name of ['spec.md', 'Brand guide (v2).pdf', 'données.csv', 'a'.repeat(120)]) expect(fileNameProblem(name)).toBeNull();
  });

  test('a folder, traversal, a hidden name, control characters or a long name is refused with the reason', () => {
    expect(fileNameProblem('docs/spec.md')).toMatch(/folder in its name/);
    expect(fileNameProblem('..\\up.md')).toMatch(/folder in its name/);
    expect(fileNameProblem('..')).toBe('That is not a file name.');
    expect(fileNameProblem('.env')).toMatch(/starts with a dot/);
    expect(fileNameProblem('a\nb')).toMatch(/control characters/);
    expect(fileNameProblem('a'.repeat(121))).toMatch(/at most 120/);
    expect(fileNameProblem('')).toBe('The file needs a name.');
    expect(fileNameProblem(undefined)).toBe('The file needs a name.');
  });

  test('a name no computer of the account can hold is refused for everyone: a Windows device name, a trailing dot or space, a colon', () => {
    for (const name of ['CON', 'con.txt', 'Nul', 'aux.md', 'COM1.log', 'lpt9', 'prn.tar.gz']) expect(fileNameProblem(name)).toMatch(/Windows/);
    for (const name of ['notes.', 'notes ', 'a:b.md']) expect(fileNameProblem(name)).not.toBeNull();
    for (const name of ['console.md', 'com10.txt', 'contract.pdf', 'auxiliary.md']) expect(fileNameProblem(name)).toBeNull();
  });

  test('a name in use, in any case, gets the next free number before its extension', () => {
    expect(uniqueFileName('spec.md', [])).toBe('spec.md');
    expect(uniqueFileName('spec.md', ['SPEC.md'])).toBe('spec (2).md');
    expect(uniqueFileName('spec.md', ['spec.md', 'spec (2).md'])).toBe('spec (3).md');
    expect(uniqueFileName('Makefile', ['makefile'])).toBe('Makefile (2)');
  });
});

describe('project file sizes', () => {
  test('per file and per project, each with the reason', () => {
    expect(fileSizeProblem(0, 0)).toMatch(/empty/);
    expect(fileSizeProblem(PROJECT_FILE_MAX, 0)).toBeNull();
    expect(fileSizeProblem(PROJECT_FILE_MAX + 1, 0)).toMatch(/at most 20 MB/);
    expect(fileSizeProblem(1, PROJECT_FILES_MAX - 1)).toBeNull();
    expect(fileSizeProblem(2, PROJECT_FILES_MAX - 1)).toMatch(/200 MB\. Remove some first/);
    expect(filesUsage(12 * 1024 * 1024)).toBe('12 MB of 200 MB');
  });
});

describe('the standing instruction’s files part', () => {
  test('nothing for none; the folder and names, never more than the fixed count', () => {
    expect(filesText('P', '/d', [])).toEqual([]);
    const names = Array.from({ length: PROJECT_FILES_LISTED + 7 }, (_, i) => `f${i}.md`);
    const lines = filesText('P', '/d', names);
    expect(lines.filter((l) => /^- f\d+\.md$/.test(l))).toHaveLength(PROJECT_FILES_LISTED);
    expect(lines.at(-1)).toBe('- and 7 more (list the folder to see them)');
    expect(lines.join('\n')).toContain('in /d.');
  });
});
