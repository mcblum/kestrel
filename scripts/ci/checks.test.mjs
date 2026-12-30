import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PAGES } from '../../ui/tests/built-pages.ts';
import { ACCEPTED, affectedProjects, choose, IDLE, plan, RESERVATIONS, reservations, select, serverPart, uiPart, variablesOf } from './checks.mjs';
import { testFiles } from './test-files.mjs';

const ui = ['typecheck-ui', 'test-ui', 'test-browser', 'build-ui'];
const server = ['typecheck-server', 'test-server'];
const all = [...ui, ...server, 'test-app'];

test('UI, browser gallery and desktop checks compose across a whole MR', () => {
  for (const path of ['ui/tests/layout.test.ts',
    'design/card-style-guide/example.tsx', 'design/design-review-docked/vite.config.mjs', 'design/listings/drawing.tsx', 'design/factory-context/fixtures.ts']) {
    assert.deepEqual(select([path]).jobs, ui);
  }
  assert.deepEqual(select(['app/menu-template.mjs']).jobs, ['test-app']);
  assert.deepEqual(select(['ui/src/store.ts', 'app/edit-menu.mjs', 'README.md']).jobs, [...ui, 'test-server', 'test-app']);
});

test('UI sources include the server tests that read UI files directly', () => {
  const result = select(['ui/src/styles/app.css', 'ui/src/store.ts']);
  assert.deepEqual(result.jobs, [...ui, 'test-server']);
  assert.deepEqual(result.vitest, ['run', 'src/held/one-way.test.ts', 'src/appearance.test.ts', 'src/shared/brought-in-requests.test.ts']);
});

test('changed server tests run directly, provider edits include local and related tests', () => {
  const changed = 'server/src/jobs/service.test.ts';
  assert.deepEqual(select([changed]).vitest, ['run', 'src/jobs/service.test.ts']);
  assert.deepEqual(select([changed]).jobs, server);
  assert.deepEqual(select(['server/src/browser-contract.test.ts']).jobs, [...server, 'test-browser']);
  for (const provider of ['claude', 'codex', 'opencode']) {
    const dir = 'src/agents/' + provider;
    const { jobs, vitest } = select(['server/' + dir + '/index.ts', changed]);
    assert.deepEqual(jobs, server);
    assert.deepEqual(vitest.slice(0, 2), ['related', '--run']);
    assert.ok(vitest.includes(dir + '/index.ts'));
    assert.ok(vitest.includes(dir + '/adapter.test.ts'));
    assert.ok(vitest.includes('src/jobs/service.test.ts'));
  }
});

test('any server source runs the tests related to it and the ones that read it without importing it', () => {
  const chosen = select(['server/src/jobs/service.ts', 'agents/rules/jobs.md', 'docs/designs/kestrel.md']);
  assert.deepEqual(chosen.jobs, [...server, 'test-browser']);
  assert.deepEqual(chosen.vitest, ['related', '--run', 'src/jobs/service.ts', 'src/background/commands-one-way.test.ts',
    'src/held/one-way.test.ts', 'src/setup-values/copy.test.ts']);
  assert.equal(chosen.libraries, 'none');
  assert.ok(select(['server/src/node-control/worker-onboarding/screen.tsx']).vitest.includes('src/node-control/worker-onboarding/screen.tsx'));
  // With an interface change beside it the interface's checks run too; with a library's source, every server test.
  assert.deepEqual(new Set(select(['server/src/jobs/service.ts', 'ui/src/store.ts']).jobs), new Set([...ui, ...server]));
  assert.deepEqual(select(['server/src/jobs/service.ts', 'packages/navigation/src/index.ts']).vitest, ['run']);
});

test('a server change opens a browser for the browser tools only, in one part', () => {
  const parts = (paths, times) => [1, 2, 3].map(index => uiPart('browser', select(paths), env(index, 3), times));
  for (const times of [null, recorded({ 'tests/a-browser.test.ts': 90 }, { 'browser-contract': 19 })]) {
    const served = parts(['server/src/jobs/service.ts'], times);
    assert.deepEqual(served.map(part => part.files), [[], [], []]);
    assert.deepEqual(served.map(part => part.contract), [true, false, false]);
    for (const paths of [['server/src/jobs/service.ts', 'ui/src/store.ts'], ['packages/navigation/src/index.ts'], ['pnpm-lock.yaml']]) {
      assert.deepEqual(parts(paths, times).flatMap(part => part.files).toSorted(), testFiles().browser);
    }
  }
});

test('a suite whose recorded files are quick fits in one part, browser tools included', () => {
  const quick = recorded(Object.fromEntries(testFiles().browser.map(file => [file, 1])), { 'browser-contract': 5 });
  const [first, ...rest] = everyPart(3, given => uiPart('browser', { pages: true }, given, quick));
  assert.deepEqual(first.files.toSorted(), testFiles().browser);
  assert.equal(first.contract, true);
  assert.ok(rest.every(part => !part.files.length && !part.contract));
});

test('a removed or moved file brings what changed with it, and is never asked for itself', () => {
  const gone = path => ({ path, status: 'D' });
  const moved = select([gone('server/src/jobs/old.ts'), { path: 'server/src/jobs/new.ts', status: 'A' }, 'server/src/jobs/service.ts']);
  assert.equal(moved.vitest[0], 'related');
  assert.ok(!moved.vitest.includes('src/jobs/old.ts'));
  assert.ok(moved.vitest.includes('src/jobs/new.ts') && moved.vitest.includes('src/jobs/service.ts'));
  // Removed alone: the tests that read the source still run.
  assert.ok(select([gone('server/src/jobs/old.ts')]).vitest.includes('src/held/one-way.test.ts'));
  assert.deepEqual(select([gone('server/src/jobs/old.test.ts')]).vitest, []);
  assert.deepEqual(select([gone('server/src/jobs/old.test.ts')]).jobs, server);
  assert.ok(!select([gone('packages/provider-opencode/src/gone.ts')]).vitest.some(arg => arg.includes('gone')));
  for (const path of ['server/src/agents/claude/fixtures/a.ts', 'packages/navigation/package.json', 'server/src/shared/a.json']) {
    assert.deepEqual(select([gone(path)]).vitest, ['run'], path);
  }
});

test('a file added to or removed from the top of a source folder is held to the layout', () => {
  for (const status of ['A', 'D']) {
    for (const path of ['server/src/a.ts', 'server/src/a.test.ts', 'ui/src/a.tsx']) assert.ok(select([{ path, status }]).jobs.includes('test-app'), path);
    assert.ok(!select([{ path: 'server/src/jobs/a.ts', status }]).jobs.includes('test-app'));
  }
  assert.ok(!select(['server/src/runtime.ts']).jobs.includes('test-app'));
});

test('server sources that the app job tests import run that job', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const tests = ['app', 'scripts/release'].flatMap(dir => readdirSync(join(root, dir)).filter(f => f.endsWith('.test.mjs')).map(f => join(root, dir, f)));
  const imported = tests.flatMap(file => [...readFileSync(file, 'utf8').matchAll(/['"](?:\.\.\/)+(server\/src\/[^'"]+)['"]/g)].map(m => m[1]));
  assert.ok(imported.length >= 2);
  for (const path of imported) assert.ok(select([path]).jobs.includes('test-app'), path);
});

test('what Vitest loads before every test runs everything', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const imports = path => [...readFileSync(join(root, path), 'utf8').matchAll(/['"](\.\.?\/[^'"]+\.ts)['"]/g)].map(m => posix.join(posix.dirname(path), m[1]));
  const setup = new Set(imports('server/vitest.config.ts'));
  for (const path of setup) for (const next of imports(path)) setup.add(next);
  assert.ok(setup.size >= 4);
  for (const path of setup) assert.deepEqual(select([path]).vitest, ['run'], path);
});

test('isolated library tests skip Vitest while library implementation edits check their consumers', () => {
  const isolated = select(['packages/session-tags/src/index.test.ts']);
  assert.deepEqual(isolated.jobs, server);
  assert.deepEqual(isolated.vitest, []);
  assert.equal(isolated.libraries, 'affected');

  const shared = select(['packages/git-defaults/src/index.ts']);
  assert.deepEqual(shared.jobs, [...server, ...ui]);
  assert.deepEqual(shared.vitest, ['run']);
  assert.equal(shared.libraries, 'affected');

  const protocol = select(['packages/provider-opencode/src/translate.test.ts']);
  assert.deepEqual(protocol.jobs, server);
  assert.deepEqual(protocol.vitest, []);
  assert.equal(protocol.libraries, 'affected');

  assert.equal(select(['pnpm-lock.yaml']).libraries, 'affected');
});

test('a domain library is narrowed like a utility; a package manifest runs what Nx says depends on it', () => {
  const domainTest = select(['packages/navigation/src/sidebar-fold.test.ts']);
  assert.deepEqual(domainTest.jobs, server);
  assert.deepEqual(domainTest.vitest, []);
  assert.equal(domainTest.libraries, 'affected');

  const domainSource = select(['packages/imported-sessions/src/import-runs.ts']);
  assert.deepEqual(domainSource.jobs, [...server, ...ui]);
  assert.deepEqual(domainSource.vitest, ['run']);
  assert.equal(domainSource.libraries, 'affected');

  const manifest = select(['packages/navigation/package.json']);
  assert.deepEqual(new Set(manifest.jobs), new Set(all));
  assert.deepEqual([manifest.vitest, manifest.libraries], [['run'], 'affected']);
});

test('an agent-contract source runs the server tests that import it, and every job that uses it', () => {
  const path = 'packages/agent-contract/src/core/menu.ts';
  const edited = select([path]);
  assert.deepEqual(edited.jobs, [...server, ...ui]);
  assert.deepEqual(edited.vitest.slice(0, 3), ['related', '--run', '../' + path]);
  assert.ok(edited.vitest.includes('src/held/one-way.test.ts'));
  assert.equal(edited.libraries, 'affected');
  assert.equal(edited.pages, true);

  // Gone, it cannot be related: what imported it changed too, and is.
  const removed = select([{ path, status: 'D' }, 'server/src/git.ts']);
  assert.ok(!removed.vitest.includes('../' + path));
  assert.ok(removed.vitest.includes('src/git.ts'));

  const ownTest = select(['packages/agent-contract/src/core/details.test.ts']);
  assert.deepEqual(ownTest.jobs, server);
  assert.deepEqual(ownTest.vitest, []);
  assert.equal(ownTest.libraries, 'affected');
});

test('every source the app job’s tests reach by import also runs the app job', () => {
  const seen = new Set();
  const queue = JSON.parse(readFileSync('app/package.json', 'utf8')).scripts.test.split(' ')
    .filter(word => word.endsWith('.test.mjs')).map(file => posix.join('app', file));
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    // Node drops a type import before it runs the file.
    const text = readFileSync(file, 'utf8').replace(/^(import|export) type [^;]*;/gm, '');
    for (const [, name] of text.matchAll(/(?:from\s*|import\s*\(?\s*)['"](\.[^'"]+)['"]/g)) {
      const next = posix.join(posix.dirname(file), name);
      if (existsSync(next)) queue.push(next);
    }
  }
  const outside = [...seen].filter(file => /^(server|packages)\//.test(file));
  assert.ok(outside.includes('packages/agent-contract/src/computers/node-service.ts'));
  for (const file of outside) assert.ok(select([file]).jobs.includes('test-app'), file);
});

test('provider source edits run affected package tests and that provider’s server integrations', () => {
  const path = 'packages/provider-opencode/src/adapter/index.ts';
  const result = select([path]);
  assert.deepEqual(result.jobs, server);
  assert.equal(result.libraries, 'affected');
  assert.deepEqual(result.vitest.slice(0, 3), ['related', '--run', '../' + path]);
  assert.ok(result.vitest.includes('src/agents/opencode/v2/adapter.test.ts'));
  assert.ok(result.vitest.slice(3).every(file => file.startsWith('src/agents/opencode/') || file === 'src/background/commands-one-way.test.ts'));
});

test('what every project or the suites themselves depend on runs everything', () => {
  for (const path of ['pnpm-lock.yaml', 'nx.json', '.gitlab-ci.yml', 'scripts/ci/checks.mjs', 'scripts/ci/passed.mjs']) {
    const result = select([path]);
    // Nx finds no library affected by what runs their tests, so those have to run by name.
    assert.equal(result.libraries, /\.gitlab-ci|scripts/.test(path) ? 'all' : 'affected', path);
    assert.deepEqual(new Set(result.jobs), new Set(all), path);
    assert.deepEqual([result.vitest, result.pages], [['run'], true], path);
  }
});

test('a file no rule narrows runs the suites of the projects Nx says it affects, whole', () => {
  const cases = [
    // Nothing reads the pictures of design/, and no suite reads these.
    [['design/cluster/cores-in-use-dark.png', 'design/mail/notes.pdf', 'LICENSE', 'spike/a.ts'], []],
    [['scripts/public/sync-github.sh', 'scripts/ci/pipeline-rules.test.mjs', '.githooks/pre-commit', 'app/main.mjs'], ['test-app', 'typecheck-server']],
    // The browser tests build pages from design/ (ui/tests/built-pages.ts).
    [['design/scope-of-work/pane-built.html'], ui], [['design/nested-prs/built.html'], ui], [['design/cluster/Cluster.tsx'], ui], [['ui/vite.config.ts'], ui],
    [['server/src/agents/claude/fixtures/a.ts', 'server/scripts/connect-drive.ts'], [...server, 'test-browser']],
    [['whats-new/0.5.0.md', 'app/package.json', 'app/native/a.swift', 'scripts/release/install.sh', 'server/vitest.config.ts'], [...server, 'test-browser', 'test-app']],
  ];
  for (const [paths, jobs] of cases) {
    const result = select(paths);
    assert.deepEqual(new Set(result.jobs), new Set(jobs), paths.join());
    assert.deepEqual(result.vitest, jobs.includes('test-server') ? ['run'] : []);
  }
  const mixed = select(['server/src/jobs/service.ts', 'design/cluster/cores-in-use-dark.png']);
  assert.equal(mixed.vitest[0], 'related');
});

test('without an answer from Nx everything runs, and Nx is asked only about files no rule narrows', () => {
  assert.deepEqual(select(['LICENSE'], () => null).vitest, ['run']);
  assert.deepEqual(select(['LICENSE'], () => null).jobs, all);
  const asked = [];
  select(['ui/src/store.ts', 'docs/a.md', 'LICENSE'], files => (asked.push(...files), []));
  assert.deepEqual(asked, ['LICENSE']);
});

test('every file the selector and the suites\' parts are made of is an input of the suites', () => {
  const queue = ['scripts/ci/checks.mjs', 'scripts/ci/node-times.mjs', 'scripts/ci/vitest-times.mjs'];
  const seen = new Set();
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const [, name] of readFileSync(file, 'utf8').matchAll(/from ['"](\.[^'"]+)['"]/g)) {
      const next = posix.join(posix.dirname(file), name);
      if (next.startsWith('scripts/ci/')) queue.push(next);
    }
  }
  for (const file of seen) {
    const affected = affectedProjects([file]);
    for (const project of ['@kestrel/server', '@kestrel/ui', '@kestrel/app']) assert.ok(affected.includes(project), `${file} ${project}`);
  }
});

test('a push to main whose commit passed as a merge request runs only what fills the shared cache', async () => {
  const push = { CI_PIPELINE_SOURCE: 'push', CI_COMMIT_BRANCH: 'main', CI_DEFAULT_BRANCH: 'main', CI_PIPELINE_CREATED_AT: '2026-01-02T12:00:00Z' };
  const history = at => JSON.stringify({ runs: [{ at, suites: {} }] });
  const today = history('2026-01-02T01:00:00Z');
  const passed = async () => ({ iid: '7', reason: 'passed' });
  const never = async () => assert.fail('must not ask');

  const accepted = await choose(push, today, passed);
  assert.deepEqual(accepted, { ...ACCEPTED, reason: 'This commit passed in merge request !7' });
  // The first server part runs the libraries' tests, which are cached; nothing else has work.
  assert.deepEqual(everyPart(4, given => serverPart(accepted, given, null, FILES)).map(({ vitest, libraries }) => [vitest, libraries]),
    [[[], 'all'], [[], 'none'], [[], 'none'], [[], 'none']]);

  assert.deepEqual((await choose(push, today, async () => ({ iid: null, reason: 'unknown' }))).jobs, all);
  // Once a day everything runs, for the recorded times. Without any it is due as well.
  for (const old of [history('2026-01-01T11:00:00Z'), '', '{}']) assert.deepEqual((await choose(push, old, never)).vitest, ['run']);
  for (const other of [{ KESTREL_FULL_CI: '1' }, { CI_COMMIT_BRANCH: 'release/0.6' }, { CI_PIPELINE_SOURCE: 'web' }]) {
    assert.deepEqual((await choose({ ...push, ...other }, today, never)).jobs, all);
  }
});

test('main, beta, imported, manual, forced and incomplete comparisons run all checks', () => {
  for (const vars of [{ CI_PIPELINE_SOURCE: 'push' }, { CI_PIPELINE_SOURCE: 'web' },
    { CI_MERGE_REQUEST_SOURCE_BRANCH_NAME: 'github-pr/1' }, { CI_JOB_MANUAL: 'true' },
    { KESTREL_FULL_CI: '1' }, { CI_MERGE_REQUEST_LABELS: 'fix,full-ci,release' }]) {
    assert.equal(plan({ CI_PIPELINE_SOURCE: 'merge_request_event', ...vars }).reason, 'Full verification');
  }
  assert.deepEqual(plan({ CI_PIPELINE_SOURCE: 'merge_request_event' }).jobs, all);
});

test('a merge request into a release line always runs all checks, and only a release line', () => {
  const mr = { CI_PIPELINE_SOURCE: 'merge_request_event', CI_MERGE_REQUEST_DIFF_BASE_SHA: 'nope' };
  for (const target of ['release/0.4', 'release/10.12']) {
    const into = plan({ ...mr, CI_MERGE_REQUEST_TARGET_BRANCH_NAME: target });
    assert.equal(into.reason, 'Release line', target);
    assert.deepEqual(into.jobs, all);
  }
  for (const target of ['main', 'release/0.4.9', 'xrelease/0.4', 'feat/0.5.0']) {
    assert.equal(plan({ ...mr, CI_MERGE_REQUEST_TARGET_BRANCH_NAME: target }).reason, 'Missing MR comparison', target);
  }
});

const FILES = Array.from({ length: 40 }, (_, i) => `src/${i}.test.ts`);
const recorded = (files, steps = {}, pages = {}) => ({ files: new Map(Object.entries(files)), steps: new Map(Object.entries(steps)),
  pages: new Map(Object.entries(pages)), atOnce: 10 });
const env = (index, total) => ({ CI_JOB_NAME: `test-server ${index}/${total}` });
const everyPart = (total, make) => Array.from({ length: total }, (_, i) => make(env(i + 1, total)));

test('without recorded times two server parts share the whole suite; and related tests; named tests stay in the first', () => {
  const part = (chosen, given) => {
    const { vitest, libraries } = serverPart(chosen, given, null, FILES);
    return { vitest, libraries };
  };
  const whole = plan({ CI_PIPELINE_SOURCE: 'push' });
  const idle = { vitest: [], libraries: 'none' };
  assert.deepEqual(everyPart(4, given => part(whole, given)),
    [{ vitest: ['run', '--shard=1/2'], libraries: 'all' }, { vitest: ['run', '--shard=2/2'], libraries: 'none' }, idle, idle]);
  assert.deepEqual(part(whole, {}), { vitest: ['run'], libraries: 'all' });
  const narrow = { vitest: ['run', 'src/a.test.ts'], libraries: 'affected' };
  assert.deepEqual(everyPart(3, given => part(narrow, given)), [narrow, idle, idle]);
  const related = { vitest: ['related', '--run', 'src/a.ts'], libraries: 'affected' };
  assert.deepEqual(everyPart(3, given => part(related, given)), [
    { vitest: [...related.vitest, '--shard=1/2'], libraries: 'affected' }, { vitest: [...related.vitest, '--shard=2/2'], libraries: 'none' }, idle]);
  assert.deepEqual(part(related, {}), related);
});

test('with recorded times as many server parts run as the work needs, whatever was chosen', () => {
  const parts = (chosen, seconds, steps) => everyPart(4, given =>
    serverPart(chosen, given, recorded(Object.fromEntries(FILES.map(file => [file, seconds])), steps), FILES).vitest);
  const whole = { vitest: ['run'], libraries: 'all' };
  assert.deepEqual(parts(whole, 10), [['run'], [], [], []]);
  assert.deepEqual(parts(whole, 40), [['run', '--shard=1/2'], ['run', '--shard=2/2'], [], []]);
  assert.deepEqual(parts(whole, 60), [1, 2, 3].map(i => ['run', `--shard=${i}/3`]).concat([[]]));
  // The libraries' tests take their time in the first part.
  assert.equal(parts(whole, 24, { libraries: 80 }).filter(args => args.length).length, 2);
  const three = { vitest: ['run', ...FILES.slice(0, 3)], libraries: 'none' };
  assert.deepEqual(parts(three, 90), [three.vitest, [], [], []]);
  // Vitest finds the files of `related`, so their number is not known: always two parts.
  const related = { vitest: ['related', '--run', FILES[0]], libraries: 'none' };
  assert.deepEqual(parts(related, 500), [[...related.vitest, '--shard=1/2'], [...related.vitest, '--shard=2/2'], [], []]);
});

test('the UI and browser parts hold every test file there is exactly once, with recorded times and without', () => {
  for (const suite of ['ui', 'browser']) {
    const files = testFiles()[suite];
    assert.ok(files.length > 5);
    const varied = recorded(Object.fromEntries(files.slice(2).map((file, i) => [file, (i * 37) % 90])), { 'browser-contract': 19 },
      Object.fromEntries(PAGES.map(page => [page, 30])));
    for (const times of [null, varied]) {
      for (const total of [1, 2, 4]) {
        const parts = everyPart(total, given => uiPart(suite, { pages: true }, given, times));
        assert.deepEqual(parts.flatMap(part => part.files).toSorted(), files);
        assert.equal(parts.filter(part => part.contract).length, suite === 'browser' ? 1 : 0);
        assert.ok(parts.every(part => part.files.length || !part.contract), 'an idle part stops before the browser tools');
      }
    }
  }
});

test('a job with nothing to run reserves next to nothing, and every other one its full share', () => {
  const read = (chosen, times = () => null) => Object.fromEntries(reservations(chosen, {}, times).trim().split('\n').map(line => line.split('=')));
  const idle = (chosen, times) => {
    const reserved = read(chosen, times);
    return Object.entries(RESERVATIONS).filter(([name, full]) => {
      const { cpu, memory } = variablesOf(name);
      const kept = { cpu: reserved[cpu], memory: reserved[memory] };
      if (kept.cpu !== IDLE.cpu) assert.deepEqual(kept, full, name);
      else assert.deepEqual(kept, IDLE, name);
      return kept.cpu === IDLE.cpu;
    }).map(([name]) => name);
  };
  const whole = plan({ CI_PIPELINE_SOURCE: 'push' });
  assert.deepEqual(variablesOf('test-server 2/4'), { cpu: 'TEST_SERVER_2_CPU', memory: 'TEST_SERVER_2_MEMORY' });
  // Without recorded times: the fixed split in two server parts, one of the UI's and two of the browser's.
  const beyond = ['test-server 3/4', 'test-server 4/4', 'test-ui 2/2', 'test-browser 3/4', 'test-browser 4/4'];
  assert.deepEqual(idle(whole), beyond);
  // With them, as many as the split has. Every server file is an average one here, long enough for all four parts.
  const times = suite => suite === 'server' ? recorded({ 'src/a.test.ts': 100 }) : null;
  assert.deepEqual(idle(whole, times), beyond.filter(name => !name.startsWith('test-server')));
  // Checks the change does not need, and a version by itself, which needs none.
  assert.deepEqual(idle({ jobs: ['test-app'], vitest: [], libraries: 'none' }), Object.keys(RESERVATIONS).filter(name => name !== 'test-app'));
  assert.deepEqual(idle({ jobs: [], vitest: [] }), Object.keys(RESERVATIONS));
});

test('compare the complete MR, including version edits, moves and unavailable history', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'ci-checks-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('init', '-q');
  const commit = () => {
    git('add', '.');
    git('-c', 'user.name=CI', '-c', 'user.email=ci@example.com', 'commit', '--no-gpg-sign', '-qm', 'change');
    return git('rev-parse', 'HEAD');
  };
  mkdirSync(join(cwd, 'app'));
  mkdirSync(join(cwd, 'ui/src'), { recursive: true });
  const manifest = fields => writeFileSync(join(cwd, 'app/package.json'), JSON.stringify(fields));
  manifest({ version: '1.0.0' });
  const base = commit();
  const script = fileURLToPath(new URL('./checks.mjs', import.meta.url));
  writeFileSync(join(cwd, '.git/info/exclude'), 'chosen-checks.json\nreservations.env');
  /** What a job prints. The pipeline chooses first, in a checkout that may lack the history (`chosenFrom`) the job's has. */
  function decision(head, job, from = base, target = 'main', chosenFrom = from) {
    const env = { ...process.env, CI_PIPELINE_SOURCE: 'merge_request_event', CI_JOB_NAME: job,
      CI_MERGE_REQUEST_DIFF_BASE_SHA: from, CI_COMMIT_SHA: head, CI_JOB_MANUAL: 'false',
      CI_MERGE_REQUEST_SOURCE_BRANCH_NAME: 'example', KESTREL_FULL_CI: '', CI_MERGE_REQUEST_LABELS: '',
      // The pipeline these tests run in may have loaded recorded times; without its date they are not used.
      CI_MERGE_REQUEST_TARGET_BRANCH_NAME: target, CI_PIPELINE_CREATED_AT: '' };
    const node = (args, vars) => execFileSync(process.execPath, [script, ...args], { cwd, env: { ...env, ...vars }, encoding: 'utf8', stdio: 'pipe' }).trim();
    node(['--choose'], { CI_MERGE_REQUEST_DIFF_BASE_SHA: chosenFrom });
    const reserved = readFileSync(join(cwd, 'reservations.env'), 'utf8');
    const decided = node([]);
    // What was reserved for a job is what it goes on to do.
    if (RESERVATIONS[job] && chosenFrom === from) assert.equal(reserved.includes(`${variablesOf(job).cpu}=${IDLE.cpu}\n`), decided === 'skip', job);
    return decided;
  }
  manifest({ version: '1.0.1-beta.1' });
  const bump = commit();
  assert.equal(decision(bump, 'test-ui'), 'skip');
  assert.equal(decision(bump, 'test-browser 2/3'), 'skip');
  // A version bump into a release line is the stable release itself: everything runs.
  assert.equal(decision(bump, 'test-ui', base, 'release/1.0'), 'run');
  writeFileSync(join(cwd, 'ui/src/a.ts'), '');
  const mixed = commit();
  assert.equal(decision(mixed, 'test-ui'), 'run');
  assert.equal(decision(mixed, 'test-browser 2/3'), 'run');
  assert.equal(decision(mixed, 'test-server'), 'run');
  assert.equal(decision(mixed, 'typecheck-server'), 'skip');
  assert.equal(decision(mixed, 'typecheck-server', base, 'release/1.0'), 'run');
  assert.equal(decision(mixed, 'typecheck-server', '1'.repeat(40)), 'run');
  // Every part of the server's tests runs when all of them do, and only the first when a few were chosen.
  assert.equal(decision(mixed, 'test-server 2/2', base, 'release/1.0'), 'run');
  assert.equal(decision(mixed, 'test-server 1/2'), 'run');
  assert.equal(decision(mixed, 'test-server 2/2'), 'skip');
  renameSync(join(cwd, 'ui/src/a.ts'), join(cwd, 'ui/src/b.ts'));
  const moved = commit();
  // Moved at the top of ui/src: the interface's checks and the layout, and still none of the server's types.
  assert.equal(decision(moved, 'test-ui', mixed), 'run');
  assert.equal(decision(moved, 'test-app', mixed), 'run');
  assert.equal(decision(moved, 'test-server 4/4', mixed), 'skip');
  assert.equal(decision(moved, 'test-ui 1/2', mixed), 'run');
  assert.equal(decision(moved, 'test-ui 2/2', mixed), 'skip');
  assert.equal(decision(moved, 'typecheck-server', mixed), 'skip');
  chmodSync(join(cwd, 'ui/src/b.ts'), 0o755);
  const executable = commit();
  assert.equal(decision(executable, 'typecheck-server', moved), 'run');
  // An edit to a file that already was executable is an edit like any other.
  writeFileSync(join(cwd, 'ui/src/b.ts'), 'edited');
  const edited = commit();
  assert.equal(decision(edited, 'typecheck-server', executable), 'skip');
  assert.equal(decision(edited, 'test-ui', executable), 'run');
  mkdirSync(join(cwd, 'server/src/jobs'), { recursive: true });
  writeFileSync(join(cwd, 'server/src/jobs/a.ts'), '');
  const served = commit();
  const before = git('rev-parse', `${served}~1`);
  assert.equal(decision(served, 'test-server 2/2', before), 'run');
  assert.equal(decision(served, 'test-browser 1/2', before), 'run');
  assert.equal(decision(served, 'test-browser 2/2', before), 'skip');
  assert.equal(decision(served, 'test-ui', before), 'skip');
  // Every part follows the one choice, whatever its own checkout would have said: with the base missing where it was
  // made everything runs, so the last part checks the browser tools and knows it.
  writeFileSync(join(cwd, 'server/src/browser-contract.test.ts'), '');
  const contract = commit();
  assert.deepEqual([1, 2, 3].map(i => decision(contract, `test-browser ${i}/3`, served)), ['run', 'skip', 'skip']);
  assert.deepEqual([1, 2, 3].map(i => decision(contract, `test-browser ${i}/3`, served, 'main', '1'.repeat(40))), ['run', 'run', 'skip']);
  assert.deepEqual([1, 2, 3].map(i => decision(contract, `test-browser ${i}/3`, '1'.repeat(40), 'main', served)), ['run', 'skip', 'skip']);
  rmSync(join(cwd, 'chosen-checks.json'));
  assert.throws(() => execFileSync(process.execPath, [script], { cwd, env: { ...process.env, CI_JOB_NAME: 'test-browser 1/3' }, stdio: 'pipe' }),
    /choose-checks job makes/);
  manifest({ version: '1.0.1', dependencies: {} });
  assert.equal(decision(commit(), 'typecheck-server'), 'run');
});
