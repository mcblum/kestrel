import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { plan, select, serverPart } from './checks.mjs';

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
  assert.deepEqual(result.vitest, ['run', 'src/appearance.test.ts', 'src/shared/brought-in-requests.test.ts']);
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

  assert.equal(select(['pnpm-lock.yaml']).libraries, 'all');
});

test('a domain library is narrowed like a utility; agent-contract and an unknown package still run everything', () => {
  const domainTest = select(['packages/navigation/src/sidebar-fold.test.ts']);
  assert.deepEqual(domainTest.jobs, server);
  assert.deepEqual(domainTest.vitest, []);
  assert.equal(domainTest.libraries, 'affected');

  const domainSource = select(['packages/imported-sessions/src/import-runs.ts']);
  assert.deepEqual(domainSource.jobs, [...server, ...ui]);
  assert.deepEqual(domainSource.vitest, ['run']);
  assert.equal(domainSource.libraries, 'affected');

  assert.equal(select(['packages/agent-contract/src/core/menu.ts']).libraries, 'all');
  assert.equal(select(['packages/navigationx/src/a.ts']).libraries, 'all');
  assert.equal(select(['packages/navigation/package.json']).libraries, 'all');
});

test('provider source edits run affected package tests and that provider’s server integrations', () => {
  const path = 'packages/provider-opencode/src/adapter/index.ts';
  const result = select([path]);
  assert.deepEqual(result.jobs, server);
  assert.equal(result.libraries, 'affected');
  assert.deepEqual(result.vitest.slice(0, 3), ['related', '--run', '../' + path]);
  assert.ok(result.vitest.includes('src/agents/opencode/v2/adapter.test.ts'));
  assert.ok(result.vitest.slice(3).every(file => file.startsWith('src/agents/opencode/')));
});

test('an unclassified or shared input anywhere forces full verification', () => {
  for (const path of ['server/src/shared/model.ts', 'server/src/agents/claude/fixtures/a.ts',
    'server/src/test-temp.ts', 'server/vitest.config.ts', 'server/src/jobs/service.ts',
    'ui/vite.config.ts', 'pnpm-lock.yaml', 'whats-new/notes.md', 'scripts/ci/checks.mjs', 'unknown']) {
    const result = select(['ui/src/store.ts', path]);
    assert.deepEqual(result.jobs, all);
    assert.deepEqual(result.vitest, ['run']);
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

test('two server parts share the whole suite; a narrowed selection stays in the first', () => {
  const part = (chosen, index, total = 2) => serverPart(chosen, { CI_NODE_INDEX: String(index), CI_NODE_TOTAL: String(total) });
  const whole = plan({ CI_PIPELINE_SOURCE: 'push' });
  assert.deepEqual(part(whole, 1), { vitest: ['run', '--shard=1/2'], libraries: 'all' });
  assert.deepEqual(part(whole, 2), { vitest: ['run', '--shard=2/2'], libraries: 'none' });
  assert.deepEqual(serverPart(whole, {}), { vitest: ['run'], libraries: 'all' });
  const narrow = { vitest: ['run', 'src/a.test.ts'], libraries: 'affected' };
  assert.deepEqual(part(narrow, 1), narrow);
  assert.deepEqual(part(narrow, 2), { vitest: [], libraries: 'none' });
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
  function decision(head, job, from = base, target = 'main') {
    const [, CI_NODE_INDEX = '1', CI_NODE_TOTAL = '1'] = job.match(/ (\d+)\/(\d+)$/) ?? [];
    const env = { ...process.env, CI_NODE_INDEX, CI_NODE_TOTAL, CI_PIPELINE_SOURCE: 'merge_request_event', CI_JOB_NAME: job,
      CI_MERGE_REQUEST_DIFF_BASE_SHA: from, CI_COMMIT_SHA: head, CI_JOB_MANUAL: 'false',
      CI_MERGE_REQUEST_SOURCE_BRANCH_NAME: 'example', KESTREL_FULL_CI: '', CI_MERGE_REQUEST_LABELS: '',
      CI_MERGE_REQUEST_TARGET_BRANCH_NAME: target };
    return execFileSync(process.execPath, [script], { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim();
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
  assert.equal(decision(commit(), 'typecheck-server', mixed), 'run');
  manifest({ version: '1.0.1', dependencies: {} });
  assert.equal(decision(commit(), 'typecheck-server'), 'run');
});
