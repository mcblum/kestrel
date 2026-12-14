import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { testTempDir } from './test-temp.ts';

/**
 * A throwaway git repository with one commit. Three git processes, not five: no template is copied
 * (`--template=`: no sample hooks), and the identity comes with the commit (later commits get it from
 * test-git-env.ts, which also keeps the developer's global config, and its commit signing, out).
 */
export function makeRepo(): string {
  const dir = testTempDir('kestrel-git-');
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'ignore' });
  git('init', '-q', '-b', 'main', '--template=');
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  git('add', '.');
  git('-c', 'user.email=t@example.com', '-c', 'user.name=T', 'commit', '-q', '-m', 'first');
  return dir;
}

/**
 * A throwaway repository whose `origin` is `git@example.org:team/<name>.git` (never fetched), so its project has the
 * repository key `example.org/team/<name>`, which is how a factory names it.
 */
export function makeRepoWithOrigin(name: string): string {
  const dir = makeRepo();
  execFileSync('git', ['remote', 'add', 'origin', `git@example.org:team/${name}.git`], { cwd: dir, stdio: 'ignore' });
  return dir;
}
