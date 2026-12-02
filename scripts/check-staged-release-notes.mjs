import { execFileSync } from 'node:child_process';
import { parseNotes } from '../server/src/shared/whats-new.ts';
import { notesFormatProblems } from '../server/src/shared/whats-new-layout.ts';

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
