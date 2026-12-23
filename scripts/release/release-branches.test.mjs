import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { branchAllows } from './release-branches.mjs';

const cli = join(dirname(fileURLToPath(import.meta.url)), 'release-branches.mjs');
const code = (branch, version, defaultBranch = 'main') => branchAllows(branch, defaultBranch, version).code;

test('outside a branch pipeline every version is left to the feeds', () => {
  assert.equal(code('', '0.4.9'), 0);
  assert.equal(code(undefined, '0.5.0-beta.4'), 0);
  assert.equal(code('', '0.4.9', ''), 0);
});

test('the default branch publishes betas, never a stable version', () => {
  assert.equal(code('main', '0.5.0-beta.4'), 0);
  const stable = branchAllows('main', 'main', '0.5.0');
  assert.equal(stable.code, 1);
  assert.match(stable.reason, /main publishes betas; stable 0\.5\.0 is released from release\/0\.5/);
  // The default branch is whatever the project says, not the word "main".
  assert.equal(code('trunk', '0.5.0-beta.4', 'trunk'), 0);
  assert.equal(code('main', '0.5.0-beta.4', 'trunk'), 1);
});

test('a release line publishes stable versions of its own minor only', () => {
  assert.equal(code('release/0.4', '0.4.9'), 0);
  assert.equal(code('release/0.4', '0.4.0'), 0);
  assert.equal(code('release/0.5', '0.5.0'), 0);
  assert.equal(code('release/10.12', '10.12.3'), 0);
  const beta = branchAllows('release/0.4', 'main', '0.4.9-beta.1');
  assert.equal(beta.code, 1);
  assert.match(beta.reason, /release\/0\.4 publishes stable 0\.4\.x versions only; betas come from main/);
});

test('a version of another line on a release branch is a mistake that fails, never a quiet skip', () => {
  const other = branchAllows('release/0.4', 'main', '0.5.0');
  assert.equal(other.code, 2);
  assert.match(other.reason, /release\/0\.4 publishes stable 0\.4\.x versions only, and app\/package\.json says 0\.5\.0/);
  assert.equal(code('release/0.4', '0.3.7'), 2);
  assert.equal(code('release/0.4', '1.4.0'), 2);
  assert.equal(code('release/0.4', '0.5.0-beta.1'), 2);
  // 0.40 is not 0.4.
  assert.equal(code('release/0.4', '0.40.1'), 2);
});

test('every other branch publishes nothing, and says which branches do', () => {
  const feat = branchAllows('feat/0.5.0', 'main', '0.5.0-beta.4');
  assert.equal(feat.code, 1);
  assert.match(feat.reason, /only main \(betas\) and release\/<major>\.<minor>/);
  for (const branch of ['feat/0.5.0', 'release/0.4.9', 'release/0', 'release/x.y', 'backport/fix-release-0.4', 'xrelease/0.4']) {
    assert.equal(code(branch, '0.4.9'), 1, branch);
  }
});

test('a version that is not a Kestrel version, or a branch with no default to compare with, cannot be judged', () => {
  assert.equal(code('main', '0.5.0-rc.1'), 2);
  assert.equal(code('', 'nope'), 2);
  assert.equal(code('release/0.4', '0.4.9', ''), 2);
});

test('the command line exits with the rule\'s code and prints its reason', () => {
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
  const ok = run('allows', 'release/0.4', 'main', '0.4.9');
  assert.equal(ok.status, 0);
  assert.equal(ok.stdout + ok.stderr, '');
  const skip = run('allows', 'main', 'main', '0.5.0');
  assert.equal(skip.status, 1);
  assert.match(skip.stdout, /main publishes betas/);
  const wrong = run('allows', 'release/0.4', 'main', '0.5.0');
  assert.equal(wrong.status, 2);
  assert.match(wrong.stderr, /^!! release\/0\.4 publishes stable 0\.4\.x versions only/);
  assert.equal(run('allows', '', '', '0.4.9').status, 0);
  assert.equal(run('nope').status, 2);
  assert.equal(run('refuses', 'release/0.4', 'main').status, 2);
  assert.equal(run('allows', 'main', 'main').status, 2);
});

test('a merge request is refused for exactly the mistakes the release pipeline would fail on, with the reason', () => {
  const refuses = (...args) => spawnSync(process.execPath, [cli, 'refuses', ...args], { encoding: 'utf8' });
  const wrong = refuses('release/0.4', 'main', '0.5.0');
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /release\/0\.4 publishes stable 0\.4\.x versions only, and app\/package\.json says 0\.5\.0/);
  assert.equal(refuses('release/0.4', 'main', '0.5.0-beta.1').status, 1);
  assert.equal(refuses('release/0.4', 'main', '0.4.9-rc.1').status, 1);
  // Not this line's kind of version, or no change at all: nothing to refuse, and nothing said.
  for (const [target, version] of [['release/0.4', '0.4.9'], ['release/0.4', '0.4.8'], ['release/0.4', '0.4.9-beta.1'], ['main', '0.5.0']]) {
    const ok = refuses(target, 'main', version);
    assert.equal(ok.status, 0, `${target} ${version}`);
    assert.equal(ok.stdout + ok.stderr, '');
  }
});
