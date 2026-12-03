// GitLab's changes rules match whole files. Check the entire pipeline diff before
// skipping pnpm setup, since this manifest also controls dependencies and scripts.
import { execFileSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { isVersion } from '../../app/release-channel.mjs';

const env = process.env;
const base = env.CI_MERGE_REQUEST_DIFF_BASE_SHA;
const head = env.CI_COMMIT_SHA;
const manifest = 'app/package.json';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });

function versionOnly() {
  if (![base, head].every(sha => /^[0-9a-f]{40}$/.test(sha) && !/^0+$/.test(sha))) return false;
  // Require an ordinary file modification, including no executable-bit change.
  if (git('diff', '--raw', '--no-abbrev', '-z', base, head, '--')
      .match(/^:100644 100644 [0-9a-f]+ [0-9a-f]+ M\0app\/package\.json\0$/) === null) return false;

  const { version: before, ...oldFields } = JSON.parse(git('show', base + ':' + manifest));
  const { version: after, ...newFields } = JSON.parse(git('show', head + ':' + manifest));
  return isVersion(before) && isVersion(after) && before !== after && isDeepStrictEqual(oldFields, newFields);
}

try {
  process.exitCode = versionOnly() ? 0 : 1;
} catch (error) {
  // For example, a shallow checkout may lack the base. Run normal CI in doubt.
  console.warn('Running normal CI because the version comparison failed.', error.message);
  process.exitCode = 1;
}
