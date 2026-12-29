// The CI images (DEVELOPMENT.md, "CI images"). Building them needs Docker, so image.sh tries each one as it builds it.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const read = file => readFileSync(join(root, file), 'utf8');
const dockerfile = name => read(`scripts/ci/images/${name}.Dockerfile`);
const from = name => /^FROM (\S+)$/m.exec(dockerfile(name))[1];

/** The files image.sh reads, copied so a test can change them. */
function copy(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ci-images-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'scripts/ci'), { recursive: true });
  cpSync(join(root, 'scripts/ci/images'), join(dir, 'scripts/ci/images'), { recursive: true });
  for (const file of ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml']) cpSync(join(root, file), join(dir, file));
  const run = (args, env = {}) => execFileSync('sh', ['scripts/ci/images/image.sh', ...args],
    { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, ...env } }).trim();
  const edit = (file, change) => writeFileSync(join(dir, file), change(readFileSync(join(dir, file), 'utf8')));
  return { run, edit, dir };
}

test('the browser image has the Chromium that playwright-core looks for', () => {
  const version = JSON.parse(read('server/package.json')).dependencies['playwright-core'];
  assert.match(version, /^\d+\.\d+\.\d+$/, 'an exact version');
  assert.equal(from('browser'), `mcr.microsoft.com/playwright:v${version}-noble`);
});

test('the base images are exact versions, so a tag says what is inside', () => {
  assert.match(from('node'), /^node:24\.\d+\.\d+-bookworm$/);
});

test('an image is given the pnpm files and nothing else', () => {
  for (const name of ['node', 'browser']) {
    assert.doesNotMatch(dockerfile(name), /^\s*(COPY|ADD)\b/m, name);
    assert.doesNotMatch(dockerfile(name), /--mount=type=secret/, name);
  }
});

test('the tag changes with what decides the contents, and with nothing else', t => {
  const { run, edit } = copy(t);
  const tags = () => ['node', 'browser'].map(name => run(['tag', name]));
  let before = tags();
  for (const tag of before) assert.match(tag, /^[0-9a-f]{16}$/);
  assert.notEqual(before[0], before[1]);
  edit('package.json', text => text.replace('"private": true', '"private": false'));
  assert.deepEqual(tags(), before);
  for (const [file, change] of [
    ['pnpm-lock.yaml', text => text + '\n# changed\n'],
    ['pnpm-workspace.yaml', text => text + '\n# changed\n'],
    ['package.json', text => text.replace(/pnpm@[\d.]+/, 'pnpm@99.0.0')],
  ]) {
    edit(file, change);
    const after = tags();
    assert.notEqual(after[0], before[0], file);
    assert.notEqual(after[1], before[1], file);
    before = after;
  }
  edit('scripts/ci/images/node.Dockerfile', text => text + '\n# changed\n');
  assert.notEqual(run(['tag', 'node']), before[0]);
  assert.equal(run(['tag', 'browser']), before[1]);
});

test('a job says when its image is behind the lockfile, and never fails for it', t => {
  const { run } = copy(t);
  assert.equal(run(['note']), '', 'not one of our images');
  const behind = run(['note'], { KESTREL_CI_IMAGE_LOCKFILE: '0123456789abcdef' });
  assert.match(behind, /^NOTE: .*image 0123456789abcdef, checkout [0-9a-f]{16}/);
  const now = /checkout ([0-9a-f]{16})/.exec(behind)[1];
  assert.equal(run(['note'], { KESTREL_CI_IMAGE_LOCKFILE: now }), '');
});

test('an unknown image or command is refused', () => {
  for (const args of [['tag', 'other'], ['tag'], ['build'], []]) {
    const { status, stderr } = spawnSync('sh', [join(root, 'scripts/ci/images/image.sh'), ...args], { encoding: 'utf8' });
    assert.equal(status, 2, args.join(' '));
    assert.notEqual(stderr, '');
  }
});

const DIGEST = `sha256:${'d'.repeat(64)}`;
/** Runs `image.sh build node` with stand-ins for docker and for wget, which answers `registry` for the list of tags. */
function build(t, { alive = "echo '{}'", registry = 'exit 0', push = `echo "x: digest: ${DIGEST} size: 1"`, args = ['--push'] }) {
  const { run, dir } = copy(t);
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  writeFileSync(join(dir, 'scripts/enable-git-hooks.mjs'), '');
  const command = (name, body) => { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755); };
  command('docker', `echo "$1" >> "${dir}/calls"\ncase "$1" in run) cat >/dev/null ;; push) ${push} ;; esac`);
  command('wget', `case "$*" in *tags/list) ${registry} ;; *) ${alive} ;; esac`);
  const { status, stdout, stderr } = spawnSync('sh', ['scripts/ci/images/image.sh', 'build', 'node', ...args], { cwd: dir, encoding: 'utf8',
    env: { PATH: `${bin}:${process.env.PATH}`, CI_IMAGE_REPOSITORY: 'registry.invalid/kestrel', TMPDIR: dir, TAG: run(['tag', 'node']) } });
  const lines = file => existsSync(join(dir, file)) ? readFileSync(join(dir, file), 'utf8').trim().split('\n') : [];
  return { status, output: stdout + stderr, calls: lines('calls'), tag: run(['tag', 'node']) };
}
const NO_IMAGE = 'echo "server returned error: HTTP/1.1 404 Not Found" >&2; exit 1';
const OTHER_TAGS = `echo '{"name":"kestrel/ci-node","tags":["0123456789abcdef"]}'`;

test('a new image is built, tried, pushed and named by the digest of that push', t => {
  for (const registry of [NO_IMAGE, OTHER_TAGS, `echo '{"name":"kestrel/ci-node","tags":null}'`]) {
    const { status, calls, tag, output } = build(t, { registry });
    assert.equal(status, 0, output);
    assert.deepEqual(calls, ['build', 'run', 'push']);
    assert.ok(output.trim().endsWith(`to: registry.invalid/kestrel/ci-node:${tag}@${DIGEST}`), output);
  }
});

test('an image already in the registry is neither used nor replaced', t => {
  const { status, calls, output } = build(t, { registry: `echo "{\\"name\\":\\"kestrel/ci-node\\",\\"tags\\":[\\"0123456789abcdef\\",\\"$TAG\\"]}"` });
  assert.equal(status, 1);
  assert.match(output, /Already in the registry/);
  assert.deepEqual(calls, []);
});

test('without a clear answer from the registry nothing is built or pushed', t => {
  for (const registry of ['echo "server returned error: HTTP/1.1 502 Bad Gateway" >&2; exit 1', 'echo "download timed out" >&2; exit 1',
    'echo "<html>maintenance</html>"', 'exit 0',
    // Cut off, another image's, an error, and a list with something after it.
    ...['{"name":"kestrel/ci-node","tags":[', '{"name":"kestrel/ci-node","tags":["0123456789abcdef"', '{"name":"kestrel/ci-browser","tags":["0123456789abcdef"]}',
      '{"error":"tags"}', '{"name":"kestrel/ci-node","tags":[]}\n<html>'].map(body => `printf '%s\n' '${body}'`)]) {
    const { status, calls, output } = build(t, { registry });
    assert.equal(status, 1, registry);
    assert.match(output, /did not say whether .* nothing is built/, registry);
    assert.deepEqual(calls, [], registry);
  }
});

test('a server that is not a registry stops the build', t => {
  for (const alive of ['exit 1', 'echo "<html>sign in</html>"']) {
    const { status, calls, output } = build(t, { alive, registry: NO_IMAGE });
    assert.equal(status, 1, alive);
    assert.match(output, /does not answer as one/, alive);
    assert.deepEqual(calls, [], alive);
  }
});

test('a push that fails or names no digest gives no image to run', t => {
  for (const push of ['echo "abc: Retrying in 5 seconds"; echo "500 Internal Server Error" >&2; exit 1', 'echo "abc: Retrying in 5 seconds"']) {
    const { status, calls, output } = build(t, { registry: NO_IMAGE, push });
    assert.equal(status, 1, push);
    assert.equal(calls.at(-1), 'push', push);
    assert.match(output, /abc: Retrying in 5 seconds/, 'what Docker said');
    assert.match(output, /failed while pushing registry\.invalid\/kestrel\/ci-node:/);
    assert.doesNotMatch(output, /To use it/, push);
  }
});

test('a push that names its digest and then fails still gives no image to run', t => {
  const { status, output } = build(t, { registry: NO_IMAGE, push: `echo "x: digest: ${DIGEST} size: 1"; exit 1` });
  assert.equal(status, 1);
  assert.match(output, /failed while pushing/);
  assert.doesNotMatch(output, /To use it/);
});

test('a merge request builds and tries the image and pushes nothing', t => {
  const { status, calls } = build(t, { args: [], registry: 'exit 1' });
  assert.equal(status, 0);
  assert.deepEqual(calls, ['build', 'run']);
});
