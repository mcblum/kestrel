import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { judge, pickedFrom } from './check-backport-origin.mjs';

const script = join(dirname(fileURLToPath(import.meta.url)), 'check-backport-origin.mjs');
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const commit = (message, sha = 'c'.repeat(40)) => ({ sha, subject: message.split('\n')[0], message });

test('reads every cherry-pick line, and only a whole line of the form git writes', () => {
  assert.deepEqual(pickedFrom(`fix: x\n\n(cherry picked from commit ${A})\n`), [A]);
  assert.deepEqual(pickedFrom(`fix: x\n\n(cherry picked from commit ${A})\n(cherry picked from commit ${B})`), [A, B]);
  assert.deepEqual(pickedFrom(`fix: mention (cherry picked from commit ${A}) in passing`), []);
  assert.deepEqual(pickedFrom('fix: x\n\n(cherry picked from commit nothex)'), []);
});

test('a commit passes when one of its cherry-pick lines names a commit on the default branch', () => {
  const onDefaultBranch = sha => sha === B;
  assert.deepEqual(judge([commit(`fix: x\n\n(cherry picked from commit ${A})\n(cherry picked from commit ${B})`)], { onDefaultBranch }).offenders, []);
  const [notThere] = judge([commit(`fix: x\n\n(cherry picked from commit ${A})`)], { onDefaultBranch }).offenders;
  assert.match(notThere.why, /is not on the default branch/);
  const [none] = judge([commit('fix: written on the line')], { onDefaultBranch }).offenders;
  assert.match(none.why, /use git cherry-pick -x/);
});

test('a merge commit is listed for review even when its message carries a cherry-pick line', () => {
  const merge = { ...commit(`Merge branch 'x'\n\n(cherry picked from commit ${A})`), merge: true };
  const [listed] = judge([merge], { onDefaultBranch: () => true }).offenders;
  assert.match(listed.why, /a merge commit: review what it changes by hand/);
});

test('the release-only label skips the check, and only that exact label', () => {
  const commits = [commit('chore(release): 0.4.9')];
  const onDefaultBranch = () => false;
  assert.equal(judge(commits, { labels: 'release-only', onDefaultBranch }).skipped, true);
  assert.equal(judge(commits, { labels: 'full-ci,release-only', onDefaultBranch }).skipped, true);
  assert.equal(judge(commits, { labels: 'not-release-only', onDefaultBranch }).offenders.length, 1);
});

test('in a repository: a backport of a commit on main passes, a commit written on the line is listed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kestrel-backport-'));
  const sh = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
  sh('init', '-q', '-b', 'main');
  sh('config', 'user.name', 'Test'); sh('config', 'user.email', 'test@example.invalid'); sh('config', 'commit.gpgsign', 'false');
  const write = (name, text) => { writeFileSync(join(dir, name), text); sh('add', name); };
  write('a', '1'); sh('commit', '-q', '-m', 'one');
  sh('branch', 'release/0.4');
  write('b', '2'); sh('commit', '-q', '-m', 'fix: on main');
  const fix = sh('rev-parse', 'HEAD');
  // The default branch as the job fetches it.
  sh('update-ref', 'refs/remotes/origin/main', 'main');
  sh('checkout', '-q', '-b', 'backport', 'release/0.4');
  const base = sh('rev-parse', 'HEAD');
  sh('cherry-pick', '-x', fix);
  const env = { ...process.env, CI_MERGE_REQUEST_DIFF_BASE_SHA: base, CI_DEFAULT_BRANCH: 'main', CI_MERGE_REQUEST_LABELS: '' };
  const check = () => spawnSync(process.execPath, [script], { cwd: dir, encoding: 'utf8', env: { ...env, CI_COMMIT_SHA: sh('rev-parse', 'HEAD') } });
  const picked = check();
  assert.equal(picked.status, 0, picked.stdout + picked.stderr);
  write('c', '3'); sh('commit', '-q', '-m', 'fix: only on the line');
  const mixed = check();
  assert.equal(mixed.status, 1);
  assert.match(mixed.stdout, /fix: only on the line: no "\(cherry picked from commit …\)" line/);
  assert.doesNotMatch(mixed.stdout, /fix: on main/);
  // A merge brought in from a side branch: listed, though every commit it joins was picked from main.
  sh('reset', '-q', '--hard', 'HEAD~1');
  sh('checkout', '-q', '-b', 'side', 'HEAD~1');
  // A committer date of its own: the same pick onto the same parent within one second would be the same commit, and
  // the merge below would then make nothing.
  execFileSync('git', ['-C', dir, 'cherry-pick', '-x', fix], { env: { ...process.env, GIT_COMMITTER_DATE: '2001-01-01T00:00:00Z' } });
  sh('checkout', '-q', 'backport');
  assert.notEqual(sh('rev-parse', 'side'), sh('rev-parse', 'backport'));
  sh('merge', '-q', '--no-ff', '--no-edit', 'side');
  assert.equal(sh('rev-list', '--parents', '-n', '1', 'HEAD').split(' ').length, 3, 'the fixture made a merge commit');
  const merged = check();
  assert.equal(merged.status, 1, merged.stdout + merged.stderr);
  assert.match(merged.stdout, /Merge branch 'side'.*: a merge commit/);
  assert.equal(spawnSync(process.execPath, [script], { cwd: dir, encoding: 'utf8', env: { ...env, CI_COMMIT_SHA: '' } }).status, 2);
});
