import { execFileSync } from 'node:child_process';
// Root scripts belong to no workspace project and cannot resolve its package names, so this reaches the
// @kestrel/whats-new entry point by path.
import { notesFormatProblems, parseNotes } from '../packages/whats-new/src/index.ts';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
const changed = git('diff', '--cached', '--no-renames', '--diff-filter=AMT', '--name-only', '-z', '--', ':(top,glob)whats-new/*.md');
for (const path of changed.split('\0').filter(Boolean)) {
  const parsed = parseNotes(git('show', `:${path}`));
  const problems = 'error' in parsed ? [parsed.error] : notesFormatProblems(parsed.body);
  for (const problem of problems) {
    console.error(`${path}: ${problem}`);
    process.exitCode = 1;
  }
}
