// Decide before installing dependencies. Only ordinary MR pipelines may narrow their checks.
//   node scripts/ci/checks.mjs --choose   once in a pipeline (`choose-checks`): what it checks, for every job after it
//   node scripts/ci/checks.mjs            whether this job, or this part of one, has work: prints run or skip
//   node scripts/ci/checks.mjs --test     runs this part's tests
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { isVersion } from '../../app/release-channel.mjs';
import { pagesOf } from '../../ui/tests/built-pages.ts';
import { RELEASE_LINE } from '../release/release-branches.mjs';
import { readersOf } from './server-test-readers.mjs';
import { testFiles } from './test-files.mjs';
import { FALLBACK_PARTS, readTimes, split } from './test-parts.mjs';
import { note } from './test-times.mjs';

const ui = ['typecheck-ui', 'test-ui', 'test-browser', 'build-ui'];
const server = ['typecheck-server', 'test-server'];
export const all = [...ui, ...server, 'test-app'];
// Pure libraries whose sources the server and the UI both import: utilities and the type:domain libraries.
const SHARED_LIBRARIES = 'session-tags|git-defaults|conversation|code-review|navigation|factories|setup|' +
  'imported-sessions|bearings|settings|whats-new|artifacts|panes';
const sharedLibraryTest = new RegExp(`^packages\\/(${SHARED_LIBRARIES}|agent-contract|provider-(?:claude|codex|opencode))\\/src\\/[\\w/-]+\\.test\\.ts$`);
const sharedLibrarySource = new RegExp(`^packages\\/(${SHARED_LIBRARIES})\\/src\\/[\\w/-]+\\.ts$`);
// Shapes and rules the server, the UI and the adapters import, so every one of their jobs runs, but nothing here is read any
// other way: the server tests are those that import it, and test-app runs only for what the installer's tests import.
const contractSource = /^packages\/agent-contract\/src\/[\w/-]+\.ts$/;
// server/vitest.config.ts loads these before any test, so no test's imports show them (checks.test.mjs holds the list to it).
const testSetup = /^server\/src\/test-(temp|temp-setup|temp-global|git-env|workers)\.ts$/;
const serverSource = path => /^server\/src\/[\w./-]+\.tsx?$/.test(path) && !path.includes('/fixtures/') && !testSetup.test(path);
// The folder's layout, which test-app checks, changes only when a file at the top comes or goes (layout.test.mjs).
const layoutTop = /^(server|ui)\/src\/[^/]+\.tsx?$/;
// The installer's tests, which test-app runs, reach these (scripts/release/install.test.mjs; checks.test.mjs holds the list to it).
const installerSource = /^(server\/src\/shared\/node-(bundle|sandbox)|packages\/agent-contract\/src\/(computers\/node-(service|update)|core\/shutdown))\.ts$/;
const full = reason => ({ jobs: all, vitest: ['run'], libraries: 'all', pages: true, reason });

/** The checks for a merge request's changes: paths that were edited, or `{ path, status }` with git's A, M or D. A move
 *  is a removal and an addition. What imported a removed file had to change with it, so its importers are in the same
 *  list and bring their tests; the tests that read files without importing them are added by path. */
export function select(changes) {
  const jobs = new Set();
  const sources = new Set();
  const providers = new Set();
  let librarySource = false;
  let libraryTests = false;
  let related = false;
  let pages = false;
  for (const change of changes) {
    const { path, status } = typeof change === 'string' ? { path: change, status: 'M' } : change;
    const removed = status === 'D';
    if (/^(docs\/|agents\/.*\.md$|CLAUDE\.md$|DEVELOPMENT\.md$|README\.md$|RELEASING\.md$)/.test(path)) continue;
    const providerSource = path.match(/^packages\/provider-(claude|codex|opencode)\/src\/[\w/-]+\.ts$/);
    if (sharedLibraryTest.test(path)) {
      for (const job of server) jobs.add(job);
      libraryTests = true;
    } else if (providerSource && !path.includes('/fixtures/')) {
      for (const job of server) jobs.add(job);
      providers.add(providerSource[1]);
      if (!removed) sources.add('../' + path);
      libraryTests = true;
    } else if (contractSource.test(path)) {
      for (const job of [...server, ...ui]) jobs.add(job);
      libraryTests = true;
      pages = true;
      related = true;
      if (!removed) sources.add('../' + path);
    } else if (sharedLibrarySource.test(path)) {
      for (const job of [...server, ...ui]) jobs.add(job);
      librarySource = true;
      pages = true;
    } else if (/^(ui\/(src|tests)\/|design\/(card-style-guide|design-review-docked|listings|factory-context)\/)/.test(path)) {
      for (const job of ui) jobs.add(job);
      pages = true;
    } else if (/^app\/(menu-template|edit-menu|quit-guard|open-folders|open-links|folder-chooser|server-log)(\.test)?\.mjs$/.test(path)) {
      jobs.add('test-app');
    } else if (/^server\/src\/[\w./-]+\.test\.ts$/.test(path)) {
      for (const job of server) jobs.add(job);
      if (!removed) sources.add(path.slice('server/'.length));
      // Its part on a real page runs where there is a browser.
      if (path === 'server/src/browser-contract.test.ts') jobs.add('test-browser');
    } else {
      // Package manifests, setup files, fixtures, build inputs and new areas all take the full path.
      if (!serverSource(path)) return full('Unscoped change: ' + path);
      for (const job of server) jobs.add(job);
      related = true;
      if (!removed) sources.add(path.slice('server/'.length));
      const adapter = path.match(/^server\/src\/agents\/(claude|codex|opencode)\//);
      if (adapter) providers.add(adapter[1]);
      // The browser tools' test on a real page reaches much of the server, but no adapter.
      else jobs.add('test-browser');
    }
    const readers = readersOf(path);
    for (const test of readers) sources.add(test);
    if (readers.length) jobs.add('test-server');
    if (installerSource.test(path) || (status !== 'M' && layoutTop.test(path))) jobs.add('test-app');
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
  const vitest = librarySource ? ['run'] : related || providers.size ? ['related', '--run', ...sources] :
    sources.size ? ['run', ...sources] : [];
  return { jobs: [...jobs], vitest, libraries: librarySource || libraryTests ? 'affected' : 'none', pages, reason: 'Affected checks' };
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
    // Compare the complete MR. With rename detection off a move is a deletion and an addition.
    const diff = git('diff', '--raw', '--no-abbrev', '--no-renames', '-z', base, head, '--').split('\0');
    const changes = [];
    let bumped = false;
    for (let i = 0; i < diff.length - 1; i += 2) {
      const path = diff[i + 1];
      const status = diff[i].match(/^:(?:100644 100644 \S+ \S+ (M)|000000 100644 \S+ \S+ (A)|100644 000000 \S+ \S+ (D))$/)?.slice(1).find(Boolean);
      if (!status) return full('File mode or type change: ' + path);
      if (path === 'app/package.json' && status === 'M' && versionBump(base, head)) bumped = true;
      else changes.push({ path, status });
    }
    if (bumped && !changes.length) return { jobs: [], vitest: [], reason: 'Version only' };
    return select(changes);
  } catch (error) {
    return full('Cannot determine changes: ' + error.message);
  }
}

/** What `choose-checks` decided, where it and the jobs after it run. Each checkout may hold different history, so a part
 *  that decided for itself could expect another part to run what that one leaves to it. */
const CHOSEN = 'chosen-checks.json';
function chosenChecks() {
  try {
    return JSON.parse(readFileSync(CHOSEN, 'utf8'));
  } catch (error) {
    throw new Error(`Cannot read ${CHOSEN}, which the choose-checks job makes: ${error.message}`);
  }
}

const HERE = fileURLToPath(new URL('.', import.meta.url));
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
/** The recorded times a pipeline loads once, for all its parts (`load-test-times`). */
const TIMES = ROOT + 'test-times.json';
/** What a suite's jobs do besides its files, and which part does it. */
const LIBRARIES = 'libraries';
const CONTRACT = 'browser-contract';

const partOf = env => {
  const total = Number(env.CI_NODE_TOTAL ?? 1);
  return total > 1 ? { index: Number(env.CI_NODE_INDEX ?? 1), total } : { index: 1, total: 1 };
};
const rounded = parts => parts.map(({ seconds }) => `${Math.round(seconds)}s`).join(', ');

/** What one part of a `parallel` test-server job runs. The parts share the files by their recorded times (`times`), or by
 *  Vitest's own split in as many parts as before when there are none. The first part also runs the libraries' tests.
 *  Vitest finds the files of `related` itself, so those always take that many parts, and a part left with none passes. */
export function serverPart({ vitest, libraries }, env, times, files = testFiles().server) {
  const { index, total } = partOf(env);
  const [command, ...chosen] = vitest;
  const start = libraries === 'none' ? 0 : times?.steps.get(LIBRARIES) ?? 0;
  const whole = command === 'run' && !chosen.length;
  let count = 1;
  let how = 'No recorded times: the fixed split';
  if (times && command === 'run') {
    const parts = split(whole ? files : chosen, times, total, { pin: { at: 'first', seconds: start } });
    count = parts.length;
    how = `By recorded times, about ${rounded(parts)}`;
  } else if (whole || command === 'related') {
    count = Math.min(FALLBACK_PARTS.server, total);
    if (times) how = 'Related tests, shared by recorded times';
  }
  return {
    vitest: index > count ? [] : count > 1 ? [...vitest, `--shard=${index}/${count}`] : vitest,
    libraries: index === 1 ? libraries : 'none',
    start, note: how,
  };
}

/** The files of one part of test-ui or test-browser. The last part in use also checks the browser tools on a real page,
 *  which is all test-browser does when only the server changed (no `pages`). */
export function uiPart(suite, { pages }, env, times) {
  const { index, total } = partOf(env);
  const browser = suite === 'browser';
  const files = browser && !pages ? [] : testFiles()[suite];
  if (!times) {
    const count = Math.min(FALLBACK_PARTS[suite], total, Math.max(1, files.length));
    return { files: index > count ? [] : files.filter((_, at) => at % count === index - 1), contract: browser && index === count,
      note: 'No recorded times: the fixed split' };
  }
  const parts = split(files, times, total, browser ? { pagesOf, pin: { at: 'last', seconds: times.steps.get(CONTRACT) ?? 0 } } : {});
  return { files: parts[index - 1]?.files ?? [], contract: browser && index === parts.length,
    note: `By recorded times, about ${rounded(parts)}` };
}

/** Where this part notes its times: only a push to main does, so that each run is of the whole suite on the same code. */
function recordTo(suite, env) {
  if (!env.CI_COMMIT_BRANCH || env.CI_COMMIT_BRANCH !== env.CI_DEFAULT_BRANCH || env.CI_PIPELINE_SOURCE !== 'push') return undefined;
  const file = `${ROOT}test-times/${suite}-${partOf(env).index}.jsonl`;
  mkdirSync(ROOT + 'test-times', { recursive: true });
  rmSync(file, { force: true });
  return file;
}

function runServer({ vitest, libraries, start, note: how }, env) {
  const to = recordTo('server', env);
  if (libraries !== 'none') {
    const targets = libraries === 'all' ? ['run-many', '-t', 'test-unit'] :
      ['affected', '-t', 'test-unit', '--base', env.CI_MERGE_REQUEST_DIFF_BASE_SHA, '--head', env.CI_COMMIT_SHA];
    const started = performance.now();
    execFileSync('pnpm', ['exec', 'nx', ...targets, '--output-style=static'], { stdio: 'inherit' });
    note('step', LIBRARIES, (performance.now() - started) / 1000, to);
  }
  if (!vitest.length) return;
  console.log(how);
  console.log('vitest', ...vitest);
  const reporters = to ? ['--reporter=default', `--reporter=${HERE}vitest-times.mjs`] : [];
  execFileSync('pnpm', ['--filter', '@kestrel/server', 'exec', 'vitest', ...vitest, ...reporters], { stdio: 'inherit',
    // vitest.config.ts shares the files out by these.
    env: { ...env, KESTREL_SPLIT_TIMES: TIMES, KESTREL_SPLIT_START: String(start), ...(to ? { KESTREL_TEST_TIMES: to } : {}) } });
}

function runUi(suite, { files, contract, note: how }, env) {
  const to = recordTo(suite, env);
  const tests = suite === 'browser' ? { ...env, KESTREL_REQUIRE_BROWSER_TESTS: '1' } : env;
  if (contract) {
    // The browser tools on a real page: test-server has no browser and skips that part.
    const started = performance.now();
    execFileSync('pnpm', ['--filter', '@kestrel/server', 'exec', 'vitest', 'run', 'src/browser-contract.test.ts'], { stdio: 'inherit', env: tests });
    note('step', CONTRACT, (performance.now() - started) / 1000, to);
  }
  if (!files.length) return;
  console.log(how);
  console.log(`${files.length} files:`, ...files);
  const reporters = to ? ['--test-reporter=spec', '--test-reporter-destination=stdout',
    `--test-reporter=${HERE}node-times.mjs`, '--test-reporter-destination=stderr'] : [];
  execFileSync(process.execPath, ['tests/run.ts', ...reporters, ...files], { cwd: ROOT + 'ui', stdio: 'inherit',
    env: { ...tests, ...(to ? { KESTREL_TEST_TIMES: to } : {}) } });
}

if (import.meta.main && process.argv[2] === '--choose') {
  const chosen = plan(process.env);
  writeFileSync(CHOSEN, JSON.stringify(chosen));
  console.log(chosen.reason, chosen.jobs.join(', '));
} else if (import.meta.main) {
  // GitLab names the parts of a `parallel` job "test-browser 1/3": they are chosen as the one job they are.
  const job = process.env.CI_JOB_NAME?.replace(/ \d+\/\d+$/, '');
  // A package job has no parts and does not wait for choose-checks.
  const { jobs, reason, vitest, libraries = 'none', pages } = job?.startsWith('package-') ? plan(process.env) : chosenChecks();
  const suite = { 'test-server': 'server', 'test-ui': 'ui', 'test-browser': 'browser' }[job];
  const times = suite && jobs.includes(job) ? readTimes(TIMES, suite, process.env.CI_PIPELINE_CREATED_AT) : null;
  const part = suite === 'server' ? serverPart({ vitest, libraries }, process.env, times) :
    suite ? uiPart(suite, { pages }, process.env, times) : null;
  const idle = suite === 'server' ? !part.vitest.length && part.libraries === 'none' : suite ? !part.files.length && !part.contract : false;
  console.error(reason, jobs.join(', '));
  if (process.argv[2] === '--test') {
    if (!suite || !jobs.includes(job)) throw new Error('Unexpected test invocation');
    if (suite === 'server') runServer(part, process.env);
    else runUi(suite, part, process.env);
  } else {
    // Manual package jobs use the same setup but are independent of test selection.
    if (!all.includes(job) && !job?.startsWith('package-')) throw new Error('Unknown CI job: ' + job);
    console.log((jobs.includes(job) && !idle) || (jobs.length && job.startsWith('package-')) ? 'run' : 'skip');
  }
}
