import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { NOT_SYNCED, run, versionOf, withVersion } from './sync-version-branches.mjs';

const ident = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };
// The script's own git calls read the process's environment: no user configuration (signing, hooks) reaches them.
Object.assign(process.env, ident, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' });
const env = { ...process.env };
const sh = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const pkg = (version, extra = '') => `{\n  "name": "app",\n  "version": "${version}",\n  "dependencies": {\n    "a": "1.0.0"${extra}\n  }\n}\n`;

function write(dir, path, text) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}

function commit(dir, files, message) {
  for (const [path, text] of Object.entries(files)) write(dir, path, text);
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', message);
}

/** A remote with main at 0.2.13 and feat/0.3.0 at 0.3.0-beta.1, and a working clone that commits to both. */
function setUp() {
  const root = mkdtempSync(join(tmpdir(), 'kestrel-sync-test-'));
  const remote = join(root, 'remote.git');
  const work = join(root, 'work');
  sh(root, 'init', '-q', '--bare', '-b', 'main', remote);
  sh(root, 'clone', '-q', remote, work);
  sh(work, 'checkout', '-q', '-b', 'main');
  commit(work, { 'app/package.json': pkg('0.2.13'), 'a.txt': 'one\n' }, 'start');
  sh(work, 'push', '-q', 'origin', 'main');
  sh(work, 'checkout', '-q', '-b', 'feat/0.3.0');
  commit(work, { 'app/package.json': pkg('0.3.0-beta.1'), 'b.txt': 'beta\n' }, 'beta');
  sh(work, 'push', '-q', 'origin', 'feat/0.3.0');
  sh(work, 'checkout', '-q', 'main');
  const ci = join(root, 'ci');
  sh(root, 'clone', '-q', remote, ci);
  return { remote, work, ci };
}

async function sync(ci, remote) {
  const said = [];
  const code = await run(['--remote', remote], { cwd: ci, env: { ...env, KESTREL_GITLAB_TOKEN: '' }, log: (l) => said.push(l) });
  return { code, said: said.join('\n') };
}

const remoteFile = (remote, ref, path) => sh(remote, 'show', `${ref}:${path}`);

test('the version line is read and set and nothing else changes', () => {
  assert.equal(versionOf(pkg('0.3.0-beta.1')), '0.3.0-beta.1');
  assert.equal(withVersion(pkg('0.2.14'), '0.3.0-beta.1'), pkg('0.3.0-beta.1'));
});

test("a release on main merges into the version's branch, which keeps its own version and gets main's other changes", async () => {
  const { remote, work, ci } = setUp();
  commit(work, { 'app/package.json': pkg('0.2.14', ',\n    "b": "2.0.0"'), 'a.txt': 'two\n' }, 'release 0.2.14');
  sh(work, 'push', '-q', 'origin', 'main');
  const { code, said } = await sync(ci, remote);
  assert.equal(code, 0, said);
  assert.match(said, /feat\/0\.3\.0: merged main and pushed/);
  assert.equal(remoteFile(remote, 'feat/0.3.0', 'app/package.json'), pkg('0.3.0-beta.1', ',\n    "b": "2.0.0"').trim());
  assert.equal(remoteFile(remote, 'feat/0.3.0', 'a.txt'), 'two');
  assert.equal(remoteFile(remote, 'feat/0.3.0', 'b.txt'), 'beta');
  assert.equal(sh(remote, 'log', '-1', '--format=%s', 'feat/0.3.0'), "Merge branch 'main' into feat/0.3.0");
  assert.equal(sh(remote, 'rev-list', '--count', '--merges', 'main..feat/0.3.0'), '1');
});

test('a branch that already has main is left alone', async () => {
  const { remote, ci } = setUp();
  const before = sh(remote, 'rev-parse', 'feat/0.3.0');
  const { code, said } = await sync(ci, remote);
  assert.equal(code, 0);
  assert.match(said, /already has main/);
  assert.equal(sh(remote, 'rev-parse', 'feat/0.3.0'), before);
});

test('any other conflict pushes nothing, names the files, and says it was not synced', async () => {
  const { remote, work, ci } = setUp();
  sh(work, 'checkout', '-q', 'feat/0.3.0');
  commit(work, { 'a.txt': 'branch\n' }, 'branch edit');
  sh(work, 'push', '-q', 'origin', 'feat/0.3.0');
  sh(work, 'checkout', '-q', 'main');
  commit(work, { 'a.txt': 'main\n' }, 'main edit');
  sh(work, 'push', '-q', 'origin', 'main');
  const before = sh(remote, 'rev-parse', 'feat/0.3.0');
  const { code, said } = await sync(ci, remote);
  assert.equal(code, NOT_SYNCED);
  assert.match(said, /conflicts in a\.txt; nothing was pushed/);
  assert.equal(sh(remote, 'rev-parse', 'feat/0.3.0'), before);
});

test('branches that are not a version are never touched', async () => {
  const { remote, work, ci } = setUp();
  for (const name of ['feat/new-sidebar', 'feat/0.4', 'matt/x']) {
    sh(work, 'checkout', '-q', '-b', name, 'main~0');
    commit(work, { [`${name.replace(/\//g, '-')}.txt`]: 'x\n' }, name);
    sh(work, 'push', '-q', 'origin', name);
    sh(work, 'checkout', '-q', 'main');
  }
  commit(work, { 'c.txt': 'c\n' }, 'more on main');
  sh(work, 'push', '-q', 'origin', 'main');
  const before = ['feat/new-sidebar', 'feat/0.4', 'matt/x'].map((b) => sh(remote, 'rev-parse', b));
  const { code, said } = await sync(ci, remote);
  assert.equal(code, 0, said);
  assert.deepEqual(['feat/new-sidebar', 'feat/0.4', 'matt/x'].map((b) => sh(remote, 'rev-parse', b)), before);
  assert.doesNotMatch(said, /new-sidebar|feat\/0\.4:|matt/);
  assert.equal(readFileSync(join(ci, 'c.txt'), 'utf8'), 'c\n');
});
