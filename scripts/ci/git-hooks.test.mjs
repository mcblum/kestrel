import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { enableGitHooks } from '../enable-git-hooks.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
// None of this computer's own git settings, none a git hook running these tests would hand on, and not the mark that
// makes a test run inside another count as passed.
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && k !== 'CI' && k !== 'NODE_TEST_CONTEXT')), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

function repo(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-hooks-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.test');
  const write = (path, text = '') => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  const hooksPath = () => git('config', '--default', '', '--get', 'core.hooksPath');
  return { dir, git, write, hooksPath };
}

test('a new clone gets the hooks, once', (t) => {
  const { dir, hooksPath } = repo(t);
  assert.equal(enableGitHooks(dir, env), 'on');
  assert.equal(hooksPath(), '.githooks');
  assert.equal(enableGitHooks(dir, env), 'already on');
});

test('hooks somebody set up stay as they are', (t) => {
  const set = repo(t);
  set.git('config', 'core.hooksPath', 'my-hooks');
  assert.match(enableGitHooks(set.dir, env), /^left/);
  assert.equal(set.hooksPath(), 'my-hooks');

  const own = repo(t);
  own.write('.git/hooks/pre-push', '#!/bin/sh\n');
  assert.match(enableGitHooks(own.dir, env), /^left/);
  assert.equal(own.hooksPath(), '');
});

test('CI, a folder inside another repository and one in none are left alone', (t) => {
  const { dir, write, hooksPath } = repo(t);
  assert.equal(enableGitHooks(dir, { ...env, CI: 'true' }), 'left: CI');
  write('copy/package.json');
  assert.match(enableGitHooks(join(dir, 'copy'), env), /^left/);
  assert.equal(hooksPath(), '');
  assert.match(enableGitHooks(dirname(dir), { ...env, GIT_CEILING_DIRECTORIES: dirname(dirname(dir)) }), /^left/);
});

/** A clone with the hooks on and one file on the legacy list, committed. */
function cloneWithHooks(t) {
  const clone = repo(t);
  const { dir, git, write } = clone;
  for (const path of ['.githooks/pre-commit', 'scripts/ci/layout.test.mjs']) cpSync(join(ROOT, path), join(dir, path));
  const legacy = (...files) => write('scripts/ci/layout-legacy.json', JSON.stringify({ files }));
  legacy('server/src/old.ts');
  write('server/src/old.ts');
  write('server/src/feature/new.ts');
  enableGitHooks(dir, env);
  const commit = () => spawnSync('git', ['commit', '-qm', 'x'], { cwd: dir, env, encoding: 'utf8' });
  git('add', '-A');
  const first = commit();
  assert.equal(first.status, 0, first.stderr);
  return { ...clone, legacy, commit };
}

const onWindows = { skip: process.platform === 'win32' };

test('a commit that adds a file at the top of server/src or ui/src is refused until it is moved', onWindows, (t) => {
  const { dir, git, write, commit } = cloneWithHooks(t);
  write('ui/src/stray.ts');
  git('add', '-A');
  const refused = commit();
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /Put these in their domain or feature folder[^]*ui\/src\/stray\.ts/);

  mkdirSync(join(dir, 'ui/src/feature'));
  git('mv', 'ui/src/stray.ts', 'ui/src/feature/stray.ts');
  const moved = commit();
  assert.equal(moved.status, 0, moved.stderr);
});

test('only what is staged counts: the list as staged, and no file left out of the commit', onWindows, (t) => {
  const { git, write, legacy, commit } = cloneWithHooks(t);
  git('mv', 'server/src/old.ts', 'server/src/feature/old.ts');
  legacy();
  const listLeftOut = commit();
  assert.notEqual(listLeftOut.status, 0);
  assert.match(listLeftOut.stderr, /Remove them from scripts\/ci\/layout-legacy\.json[^]*server\/src\/old\.ts/);

  git('add', 'scripts/ci/layout-legacy.json');
  write('ui/src/scratch.ts');
  const whole = commit();
  assert.equal(whole.status, 0, whole.stderr);
});

test('a change to the list alone is checked too', onWindows, (t) => {
  const { git, legacy, commit } = cloneWithHooks(t);
  legacy();
  git('add', '-A');
  assert.notEqual(commit().status, 0);
});
