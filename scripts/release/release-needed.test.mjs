import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, 'release-needed.sh');
const root = mkdtempSync(join(tmpdir(), 'kestrel-feeds-'));
let n = 0;

/** Asks the script about `version` against a folder of feeds serving `stable` and `beta` (null: no such feed). */
function ask(version, { stable = null, beta = null, mode, branch } = {}) {
  const dir = join(root, String(n++));
  mkdirSync(dir);
  if (stable !== null) writeFileSync(join(dir, 'latest-mac.yml'), `version: ${stable}\nfiles:\n  - url: x\n`);
  if (beta !== null) writeFileSync(join(dir, 'beta-mac.yml'), `version: ${beta}\nfiles:\n  - url: x\n`);
  // The branch the pipeline runs on, as CI says it; the run's own CI variables never leak in (a beta branch runs these tests too).
  const { CI_COMMIT_BRANCH: _b, CI_DEFAULT_BRANCH: _d, ...env } = process.env;
  const onBranch = branch ? { CI_COMMIT_BRANCH: branch, CI_DEFAULT_BRANCH: 'main' } : {};
  const run = spawnSync('bash', [script, '--feeds', dir, '--version', version, ...(mode ? [mode] : [])], { encoding: 'utf8', env: { ...env, ...onBranch } });
  return { code: run.status, said: run.stdout + run.stderr };
}

test('a release newer than the stable feed is due', () => {
  const { code, said } = ask('0.0.32', { stable: '0.0.31', beta: '0.0.31' });
  assert.equal(code, 0);
  assert.match(said, /a release of 0\.0\.32 is due/);
});

test('no feed at all is the first release', () => {
  assert.equal(ask('0.0.32').code, 0);
});

test('a feed that already serves this version, or a later one: not due, and says why', () => {
  const same = ask('0.0.31', { stable: '0.0.31' });
  assert.equal(same.code, 1);
  assert.match(same.said, /no release due \(bump the version to cut one\)/);
  assert.equal(ask('0.0.31', { stable: '0.1.0' }).code, 1);
});

test('versions are compared as numbers, not as text', () => {
  // 0.0.9 is older than 0.0.23, though "9" sorts after "2".
  assert.equal(ask('0.0.23', { stable: '0.0.9' }).code, 0);
  assert.equal(ask('0.0.9', { stable: '0.0.23' }).code, 1);
});

test('a release is compared with the stable feed only: a newer beta of it does not hold it up', () => {
  assert.equal(ask('0.0.32', { stable: '0.0.31', beta: '0.0.32-beta.3' }).code, 0);
});

test('a beta is due when newer than both feeds, and the first beta needs no beta feed', () => {
  const first = ask('0.0.32-beta.1', { stable: '0.0.31' });
  assert.equal(first.code, 0);
  assert.match(first.said, /a beta of 0\.0\.32-beta\.1 is due/);
  assert.equal(ask('0.0.32-beta.2', { stable: '0.0.31', beta: '0.0.32-beta.1' }).code, 0);
  assert.equal(ask('0.0.32-beta.10', { stable: '0.0.31', beta: '0.0.32-beta.9' }).code, 0);
});

test('a beta already out, or one for a version already released, is not due', () => {
  assert.equal(ask('0.0.32-beta.1', { stable: '0.0.31', beta: '0.0.32-beta.1' }).code, 1);
  assert.equal(ask('0.0.32-beta.1', { stable: '0.0.31', beta: '0.0.32-beta.2' }).code, 1);
  // 0.0.32 is out: its betas are older than it, even when the beta feed was never written.
  assert.equal(ask('0.0.32-beta.4', { stable: '0.0.32' }).code, 1);
});

test('a version that is neither 1.2.3 nor 1.2.3-beta.4 is "cannot tell", never "not due"', () => {
  const rc = ask('0.0.32-rc.1', { stable: '0.0.31' });
  assert.equal(rc.code, 2);
  assert.match(rc.said, /1\.2\.3-beta\.4 for a beta/);
});

test('an option it does not know is "cannot tell", never "not due"', () => {
  assert.equal(spawnSync('bash', [script, '--nope'], { encoding: 'utf8' }).status, 2);
});

test('companion retries accept the exact live Mac version', () => {
  assert.equal(ask('0.0.37', { stable: '0.0.37', mode: '--include-current' }).code, 0);
  assert.equal(ask('0.0.37', { stable: '0.0.38', mode: '--include-current' }).code, 1);
  assert.equal(ask('0.0.37-beta.2', { beta: '0.0.37-beta.2', mode: '--include-current' }).code, 0);
  assert.equal(ask('0.0.37-beta.2', { stable: '0.0.37', beta: '0.0.37-beta.2', mode: '--include-current' }).code, 1);
});

test('desktop waits for the final stable Mac feed even when its beta twin is live', () => {
  assert.equal(ask('0.0.37', { stable: '0.0.36', beta: '0.0.37', mode: '--mac-ready' }).code, 3);
  assert.equal(ask('0.0.37', { stable: '0.0.37', mode: '--mac-ready' }).code, 0);
  assert.equal(ask('0.0.37', { stable: '0.0.38', mode: '--mac-ready' }).code, 1);
});

// RELEASING.md, "Branches": main publishes betas, release/<x>.<y> stable x.y versions. The feeds as they were when
// release lines began: 0.4.8 stable, 0.5.0-beta.3 beta.
const lines = [
  // branch, version, expected exit, what it says
  ['release/0.4', '0.4.9', 0, /a release of 0\.4\.9 is due/],
  ['release/0.4', '0.4.8', 1, /no release due \(bump the version to cut one\)/],
  ['release/0.4', '0.5.0', 2, /release\/0\.4 publishes stable 0\.4\.x versions only, and app\/package\.json says 0\.5\.0/],
  ['release/0.4', '0.4.9-beta.1', 1, /betas come from main/],
  ['main', '0.5.0-beta.4', 0, /a beta of 0\.5\.0-beta\.4 is due/],
  ['main', '0.5.0-beta.3', 1, /no release due/],
  ['main', '0.5.0', 1, /main publishes betas; stable 0\.5\.0 is released from release\/0\.5/],
  ['release/0.5', '0.5.0', 0, /a release of 0\.5\.0 is due/],
  [null, '0.4.9', 0, /a release of 0\.4\.9 is due/],
  ['feat/0.5.0', '0.5.0-beta.4', 1, /only main \(betas\) and release\/<major>\.<minor>/],
];
for (const [branch, version, code, says] of lines) {
  test(`${branch ?? 'outside CI'} with ${version}: exit ${code}`, () => {
    const run = ask(version, { stable: '0.4.8', beta: '0.5.0-beta.3', branch });
    assert.equal(run.code, code, run.said);
    assert.match(run.said, says);
  });
}

test('the branch rule holds in every mode, so a companion or the stable plan never publishes off its line', () => {
  for (const mode of ['--include-current', '--mac-ready']) {
    assert.equal(ask('0.5.0', { stable: '0.4.8', branch: 'release/0.4', mode }).code, 2, mode);
    assert.equal(ask('0.5.0', { stable: '0.4.8', branch: 'main', mode }).code, 1, mode);
    assert.equal(ask('0.4.9', { stable: '0.4.9', branch: 'release/0.4', mode }).code, 0, mode);
  }
});

test('an older line cannot publish once a newer minor is the stable feed, and the reason says so', () => {
  const old = ask('0.4.10', { stable: '0.5.0', beta: '0.5.0', branch: 'release/0.4' });
  assert.equal(old.code, 1);
  assert.match(old.said, /the stable feed serves 0\.5\.0, from a newer line than 0\.4\.10: no release due, and none can be from this line again/);
});
