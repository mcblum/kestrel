// What makes a cached check run again (nx.json). A file missing here replays an old pass over a change that breaks it,
// so each check is asked about files it reads as well as files it does not. Nx answers from its own reading of the
// configuration. Change nx.json or a project's `nx.targets` only together with this list.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { environment } from './nx-environment.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const run = promisify(execFile);

/** The files of the workspace `target` is a function of. */
async function inputs(target) {
  const { stdout } = await run(process.execPath, [join(root, 'node_modules/nx/dist/bin/nx.js'), 'show', 'target', 'inputs', target, '--json'], {
    cwd: root, maxBuffer: 1 << 26, env: { ...process.env, NX_DAEMON: 'false', NX_ISOLATE_PLUGINS: 'false' },
  });
  return new Set(JSON.parse(stdout.slice(stdout.indexOf('{'))).files);
}

const WORKSPACE = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'nx.json'];
const UNRELATED = ['.gitlab-ci.yml', 'README.md', 'app/package.json', 'app/main.mjs', 'scripts/ci/checks.mjs'];
const CHECKS = {
  '@kestrel/ui:build-ci': {
    reads: ['ui/index.html', 'ui/package.json', 'ui/tsconfig.json', 'ui/vite.config.ts', 'ui/public/favicon.svg',
      'ui/src/main.tsx', 'ui/src/styles/prototype.css', 'ui/src/preview/tables.md', 'packages/panes/src/index.ts',
      'packages/agent-host/package.json'],
    ignores: ['ui/tests/run.ts', 'server/src/index.ts', 'packages/agent-contract/src/core/protected-files.test.ts'],
  },
  '@kestrel/ui:typecheck': {
    reads: ['ui/package.json', 'ui/tsconfig.json', 'ui/vite.config.ts', 'ui/src/main.tsx', 'packages/panes/src/index.ts'],
    ignores: ['ui/tests/run.ts', 'ui/src/styles/prototype.css', 'ui/index.html', 'server/src/index.ts',
      'packages/agent-contract/src/core/protected-files.test.ts'],
  },
  '@kestrel/server:typecheck': {
    // Its tsconfig.json takes in every package's tests.
    reads: ['server/package.json', 'server/tsconfig.json', 'server/src/index.ts', 'server/src/browser-contract.test.ts',
      'packages/panes/src/index.ts', 'packages/agent-contract/src/core/protected-files.test.ts'],
    ignores: ['ui/src/main.tsx'],
  },
  '@kestrel/provider-codex:test-unit': {
    reads: ['packages/provider-codex/package.json', 'packages/provider-codex/src/adapter/usage.test.ts',
      'packages/provider-codex/src/adapter/fixtures/chat.jsonl', 'packages/agent-host/src/worktree-repo.ts',
      'packages/session-tags/src/index.ts'],
    ignores: ['packages/agent-contract/src/core/protected-files.test.ts', 'packages/panes/src/index.ts', 'server/src/index.ts',
      'ui/src/main.tsx'],
  },
};

for (const [target, { reads, ignores }] of Object.entries(CHECKS)) {
  test(`${target} runs again for what it reads, and only that`, async () => {
    const files = await inputs(target);
    for (const file of [...WORKSPACE, ...reads]) assert.ok(files.has(file), `${file} must be an input`);
    for (const file of [...UNRELATED, ...ignores]) {
      assert.ok(existsSync(join(root, file)), `${file} is gone: name another file here`);
      assert.ok(!files.has(file), `${file} must not be an input`);
    }
  });
}

test('the server typecheck reads the tests of every package, one it does not depend on yet included', async () => {
  const files = await inputs('@kestrel/server:typecheck');
  const missing = readdirSync(join(root, 'packages')).flatMap(name =>
    readdirSync(join(root, 'packages', name, 'src'), { recursive: true }).filter(file => file.endsWith('.ts'))
      .map(file => `packages/${name}/src/${file.replaceAll('\\', '/')}`)).filter(file => !files.has(file));
  assert.deepEqual(missing, []);
});

test('the root package.json counts except for its scripts and version, which no cached check reads', () => {
  const { json, excludeFields } = JSON.parse(readFileSync(join(root, 'nx.json'), 'utf8')).namedInputs.workspaceConfig
    .find(input => input.json);
  assert.deepEqual([json, excludeFields], ['{workspaceRoot}/package.json', ['scripts', 'version']]);
});

test('the environment differs with the image and Node settings, not with the pipeline or a secret', () => {
  const system = { node: 'v24' };
  const base = environment({ CI: 'true' }, system);
  for (const change of [{ CI_JOB_IMAGE: 'x' }, { NODE_OPTIONS: '--conditions=x' }, { TZ: 'UTC' }]) {
    assert.notEqual(environment({ CI: 'true', ...change }, system), base);
  }
  assert.notEqual(environment({ CI: 'true' }, { node: 'v25' }), base);
  assert.equal(environment({ CI: 'true', CI_PIPELINE_ID: '1', SOME_TOKEN: 'secret' }, system), base);
});
