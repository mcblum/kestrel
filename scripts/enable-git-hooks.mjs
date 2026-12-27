// Turns on the repository's hooks (.githooks) for this clone, after `pnpm install` (the root `prepare` script). Without
// it a new clone has none, and what the hook catches in a moment is found by CI minutes later. It never replaces hooks
// somebody set up, and never fails an install: a clone without the hooks still works.
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const HOOKS_PATH = '.githooks';

const hooksIn = (dir) => {
  try {
    return readdirSync(dir).filter((name) => !name.endsWith('.sample'));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
};

/** Turns the hooks on in the clone at `cwd`. Returns what it did, or why it left the clone as it was. */
export function enableGitHooks(cwd, env = process.env) {
  if (env.CI) return 'left: CI';
  const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    // A copy of the sources inside another repository is not this clone.
    if (git('rev-parse', '--show-prefix') !== '') return 'left: not the top of a repository';
  } catch {
    return 'left: no repository';
  }
  try {
    const set = git('config', '--default', '', '--get', 'core.hooksPath');
    if (set) return set === HOOKS_PATH ? 'already on' : 'left: other hooks are set';
    if (hooksIn(join(git('rev-parse', '--path-format=absolute', '--git-common-dir'), 'hooks')).length > 0) return 'left: the clone has hooks of its own';
    git('config', '--local', 'core.hooksPath', HOOKS_PATH);
    return 'on';
  } catch (error) {
    return `left: ${error instanceof Error ? error.message : String(error)}`;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const done = enableGitHooks(process.cwd());
  if (done === 'on') console.log('Turned on the quick checks before each commit (.githooks).');
  else if (done.startsWith('left:') && done !== 'left: CI') console.log(`The checks before each commit are off (${done.slice(6)}). To turn them on: git config --local core.hooksPath ${HOOKS_PATH}`);
}
