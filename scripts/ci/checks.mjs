// Decide before installing dependencies. Only ordinary MR pipelines may narrow their checks.
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { isVersion } from '../../app/release-channel.mjs';
import { RELEASE_LINE } from '../release/release-branches.mjs';

const ui = ['typecheck-ui', 'test-ui', 'test-browser', 'build-ui'];
const server = ['typecheck-server', 'test-server'];
export const all = [...ui, ...server, 'test-app'];
// Pure libraries whose sources the server and the UI both import: utilities and the type:domain libraries.
const SHARED_LIBRARIES = 'session-tags|git-defaults|conversation|code-review|navigation|factories|setup|' +
  'imported-sessions|bearings|settings|whats-new|artifacts|panes';
const sharedLibraryTest = new RegExp(`^packages\\/(${SHARED_LIBRARIES}|provider-(?:claude|codex|opencode))\\/src\\/[\\w/-]+\\.test\\.ts$`);
const sharedLibrarySource = new RegExp(`^packages\\/(${SHARED_LIBRARIES})\\/src\\/[\\w/-]+\\.ts$`);
const full = reason => ({ jobs: all, vitest: ['run'], libraries: 'all', reason });

export function select(paths) {
  const jobs = new Set();
  const sources = new Set();
  const providers = new Set();
  let librarySource = false;
  let libraryTests = false;
  for (const path of paths) {
    if (/^(docs\/|CLAUDE\.md$|DEVELOPMENT\.md$|README\.md$|RELEASING\.md$)/.test(path)) continue;
    const providerSource = path.match(/^packages\/provider-(claude|codex|opencode)\/src\/[\w/-]+\.ts$/);
    if (sharedLibraryTest.test(path)) {
      for (const job of server) jobs.add(job);
      libraryTests = true;
    } else if (providerSource && !path.includes('/fixtures/')) {
      for (const job of server) jobs.add(job);
      providers.add(providerSource[1]);
      sources.add('../' + path);
      libraryTests = true;
    } else if (sharedLibrarySource.test(path)) {
      for (const job of [...server, ...ui]) jobs.add(job);
      librarySource = true;
    } else if (/^(ui\/(src|tests)\/|design\/(card-style-guide|design-review-docked|listings|factory-context)\/)/.test(path)) {
      for (const job of ui) jobs.add(job);
      // These Vitest files read UI source and styles directly with readFileSync.
      if (path.startsWith('ui/src/')) {
        jobs.add('test-server');
        sources.add('src/appearance.test.ts');
        sources.add('src/shared/brought-in-requests.test.ts');
      }
    } else if (/^app\/(menu-template|edit-menu|quit-guard|open-folders|open-links|folder-chooser|server-log)(\.test)?\.mjs$/.test(path)) {
      jobs.add('test-app');
    } else if (/^server\/src\/[\w./-]+\.test\.ts$/.test(path)) {
      for (const job of server) jobs.add(job);
      sources.add(path.slice('server/'.length));
      // Its part on a real page runs where there is a browser.
      if (path === 'server/src/browser-contract.test.ts') jobs.add('test-browser');
    } else {
      // Only these private adapters are scoped. Shared exports, routes, persistence,
      // setup files, fixtures, build inputs and new areas all take the full path.
      const adapter = path.match(/^server\/src\/agents\/(claude|codex|opencode)\/[\w/-]+\.ts$/);
      if (!adapter || path.includes('/fixtures/')) return full('Unscoped change: ' + path);
      for (const job of server) jobs.add(job);
      providers.add(adapter[1]);
      sources.add(path.slice('server/'.length));
    }
  }
  if (!jobs.size) return full('No recognized code changes');

  // Include the whole provider suite even when a subprocess or dynamic import hides
  // an edge. Vitest also follows static imports into tests outside the provider.
  for (const provider of providers) {
    const dir = 'src/agents/' + provider;
    const tests = readdirSync('server/' + dir, { recursive: true }).filter(file => file.endsWith('.test.ts'));
    if (!tests.length) return full('Missing provider tests');
    for (const test of tests) sources.add(dir + '/' + test);
  }
  const vitest = librarySource ? ['run'] : providers.size ? ['related', '--run', ...sources] :
    sources.size ? ['run', ...sources] : [];
  return { jobs: [...jobs], vitest, libraries: librarySource || libraryTests ? 'affected' : 'none', reason: 'Affected checks' };
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
function versionBump(base, head) {
  const manifest = rev => JSON.parse(git('show', rev + ':app/package.json'));
  const { version: before, ...oldFields } = manifest(base);
  const { version: after, ...newFields } = manifest(head);
  return isVersion(before) && isVersion(after) && before !== after && isDeepStrictEqual(oldFields, newFields);
}

export function plan(env) {
  if (env.CI_PIPELINE_SOURCE !== 'merge_request_event' || env.CI_JOB_MANUAL === 'true' ||
      env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME?.startsWith('github-pr/') ||
      env.KESTREL_FULL_CI === '1' || env.CI_MERGE_REQUEST_LABELS?.split(',').includes('full-ci')) {
    return full('Full verification');
  }
  // A backport goes into a shipping branch: a small diff, but suites can behave differently on the older code.
  if (RELEASE_LINE.test(env.CI_MERGE_REQUEST_TARGET_BRANCH_NAME ?? '')) return full('Release line');
  const base = env.CI_MERGE_REQUEST_DIFF_BASE_SHA;
  const head = env.CI_COMMIT_SHA;
  if (![base, head].every(sha => /^[0-9a-f]{40}$/.test(sha) && !/^0+$/.test(sha))) return full('Missing MR comparison');
  try {
    // Compare the complete MR. With rename detection off a move includes a deletion.
    const diff = git('diff', '--raw', '--no-abbrev', '--no-renames', '-z', base, head, '--').split('\0');
    const paths = [];
    let bumped = false;
    for (let i = 0; i < diff.length - 1; i += 2) {
      const path = diff[i + 1];
      if (!/^:(100644 100644|000000 100644) [0-9a-f]+ [0-9a-f]+ [MA]$/.test(diff[i])) {
        return full('Deletion, move or file mode change');
      }
      if (path === 'app/package.json' && versionBump(base, head)) bumped = true;
      else paths.push(path);
    }
    if (bumped && !paths.length) return { jobs: [], vitest: [], reason: 'Version only' };
    return select(paths);
  } catch (error) {
    return full('Cannot determine changes: ' + error.message);
  }
}

/** What one part of a `parallel` test-server job runs. The whole suite is split by test file, and the first part also runs
 *  the libraries' tests. A narrowed selection stays in the first part: Vitest refuses more parts than it has files. */
export function serverPart({ vitest, libraries }, env) {
  const total = Number(env.CI_NODE_TOTAL ?? 1);
  const index = Number(env.CI_NODE_INDEX ?? 1);
  if (!(total > 1)) return { vitest, libraries };
  const whole = vitest.length === 1 && vitest[0] === 'run';
  return {
    vitest: whole ? ['run', `--shard=${index}/${total}`] : index === 1 ? vitest : [],
    libraries: index === 1 ? libraries : 'none',
  };
}

if (import.meta.main) {
  const { jobs, reason, ...chosen } = plan(process.env);
  // GitLab names the parts of a `parallel` job "test-browser 1/3": they are chosen as the one job they are.
  const job = process.env.CI_JOB_NAME?.replace(/ \d+\/\d+$/, '');
  const { vitest, libraries = 'none' } = job === 'test-server' ? serverPart(chosen, process.env) : chosen;
  const idle = job === 'test-server' && !vitest.length && libraries === 'none';
  console.error(reason, jobs.join(', '));
  if (process.argv[2] === '--server') {
    if (!jobs.includes('test-server')) throw new Error('Unexpected server test invocation');
    if (libraries !== 'none') {
      const targets = libraries === 'all' ? ['run-many', '-t', 'test-unit'] :
        ['affected', '-t', 'test-unit', '--base', process.env.CI_MERGE_REQUEST_DIFF_BASE_SHA,
          '--head', process.env.CI_COMMIT_SHA];
      execFileSync('pnpm', ['exec', 'nx', ...targets, '--output-style=static'], { stdio: 'inherit' });
    }
    if (vitest.length) {
      console.log('vitest', ...vitest);
      execFileSync('pnpm', ['--filter', '@kestrel/server', 'exec', 'vitest', ...vitest], { stdio: 'inherit' });
    }
  } else {
    // Manual package jobs use the same setup but are independent of test selection.
    if (!all.includes(job) && !job?.startsWith('package-')) throw new Error('Unknown CI job: ' + job);
    console.log((jobs.includes(job) && !idle) || (jobs.length && job.startsWith('package-')) ? 'run' : 'skip');
  }
}
