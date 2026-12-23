// The project's own version in its lock file (release-lines-plan.md, B.13), on real repositories: only that version's
// characters change, the right package is found from any folder of a workspace, and a lock file Kestrel cannot be sure
// of stops the release before anything is made. The npm and uv files are as those tools write them.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FileSource } from '@kestrel/release-lines';
import { repoGit } from '../git.ts';
import { testRepo, versionsFor, type TestRepo } from '../test-repo.ts';
import { releaseFilesAt } from './index.ts';
import { GIT_TEST_TIMEOUT_MS } from '../../test-timeouts.ts';

// Builds real git repositories: room under a loaded machine (test-timeouts.ts).
vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const repos: TestRepo[] = [];
afterEach(() => repos.splice(0).forEach((r) => r.done()));

const npm = (path = 'package.json'): FileSource => ({ from: 'file', path, field: 'version' });
const toml = (path: string, field: string): FileSource => ({ from: 'file', path, field, format: 'toml' });
const cargo = (path = 'Cargo.toml') => toml(path, 'package.version');
const cargoWorkspace = toml('Cargo.toml', 'workspace.package.version');
const python = (path = 'pyproject.toml') => toml(path, 'project.version');

function project(files: Record<string, string>) {
  const r = testRepo();
  repos.push(r);
  return { r, sha: r.commit('files', files) };
}

/** Sets `version` and answers each changed file with its text before and after. */
async function set(files: Record<string, string>, source: FileSource, version = '2.0.0') {
  const { r, sha } = project(files);
  const done = await versionsFor(r).prepare(r.clone, sha, source, null, () => version, { branch: 'main', outcome: 'No request opened.' });
  if (done.version === null) throw new Error('nothing was set');
  // What the dialog and the version check say ahead is what is changed.
  expect([...(await releaseFilesAt(repoGit(r.clone), sha, source))].sort()).toEqual(done.files);
  expect(readFileSync(join(r.clone, source.path), 'utf8')).toBe(files[source.path]);
  const raw = (path: string) => repoGit(r.clone)(['show', `${done.tree}:${path}`]);
  return { files: done.files, after: Object.fromEntries(await Promise.all(done.files.map(async (f) => [f, await raw(f)] as const))) };
}
const refusal = (files: Record<string, string>, source: FileSource, version = '2.0.0') => set(files, source, version).then(() => 'nothing refused', (e: Error) => e.message);

/** `text` with the version put where `@` marks it, and the marks gone. */
const marked = (text: string, version: string): string => text.replaceAll('@', version);

const NPM_ROOT = '{"name":"shop","version":"1.4.0","private":true,"workspaces":["packages/*","!packages/old","apps/web"]}\n';
const member = (name: string, version = '1.4.0') => `{"name":"${name}","version":"${version}"}\n`;
const npmLock = (root: string, web: string, own = root) => `{
  "name": "shop",
  "version": "${root}",
  "lockfileVersion": 3,
  "requires": true,
  "packages": {
    "": {
      "name": "shop",
      "version": "${own}",
      "workspaces": ["packages/*", "apps/web"]
    },
    "apps/web": {
\t  "version" :"${web}", "dependencies": { "@o/a": "1.4.0" }
    },
    "node_modules/shop": {
      "version": "1.4.0",
      "resolved": "https://registry.example.com/shop/-/shop-1.4.0.tgz"
    },
    "packages/a": { "name": "@o/a", "version": "1.4.0" }
  }
}`;

describe('npm', () => {
  it('sets the version at the top and in the root\'s entry, in both kinds of lock file, and no other byte', async () => {
    const files = { 'package.json': NPM_ROOT, 'package-lock.json': npmLock('1.4.0', '1.4.0'), 'npm-shrinkwrap.json': `\uFEFF${npmLock('1.4.0', '1.4.0').replaceAll('\n', '\r\n')}` };
    const done = await set(files, npm());
    expect(done.files).toEqual(['npm-shrinkwrap.json', 'package-lock.json', 'package.json']);
    expect(done.after['package-lock.json']).toBe(npmLock('2.0.0', '1.4.0'));
    expect(done.after['npm-shrinkwrap.json']).toBe(`\uFEFF${npmLock('2.0.0', '1.4.0').replaceAll('\n', '\r\n')}`);
  });

  it('sets a workspace member\'s entry in the root\'s lock file, whatever it said before', async () => {
    const files = { 'package.json': NPM_ROOT, 'apps/web/package.json': member('web'), 'package-lock.json': npmLock('1.4.0', '1.2.0') };
    const done = await set(files, npm('apps/web/package.json'));
    expect(done.files).toEqual(['apps/web/package.json', 'package-lock.json']);
    expect(done.after['package-lock.json']).toBe(npmLock('1.4.0', '2.0.0'));
  });

  it('takes a lock file from npm 6, which has the version once', async () => {
    const old = (v: string) => `{ "name": "shop", "version": "${v}", "lockfileVersion": 1, "dependencies": { "x": { "version": "1.4.0" } } }\n`;
    expect((await set({ 'package.json': member('shop'), 'package-lock.json': old('1.4.0') }, npm())).after['package-lock.json']).toBe(old('2.0.0'));
  });

  it('leaves alone a lock file above that is not this package\'s, and one Git does not track', async () => {
    const files = { 'package.json': NPM_ROOT, 'package-lock.json': npmLock('1.4.0', '1.4.0') };
    for (const path of ['packages/old/package.json', 'examples/x/package.json']) expect((await set({ ...files, [path]: member('x') }, npm(path))).files).toEqual([path]);
    expect((await set({ 'package.json': member('shop') }, npm())).files).toEqual(['package.json']);
  });

  it('refuses a missing entry, one that says no version, and one said twice, naming the file', async () => {
    const without = npmLock('1.4.0', '1.4.0').replace('"packages/a"', '"packages/b"');
    const files = { 'package.json': NPM_ROOT, 'packages/a/package.json': member('@o/a') };
    expect(await refusal({ ...files, 'package-lock.json': without }, npm('packages/a/package.json'))).toMatch(/^package-lock\.json has no entry for packages\/a, .*custom commands.* No request opened\.$/);
    expect(await refusal({ 'package.json': member('shop'), 'package-lock.json': '{"name":"shop","packages":{"":{"name":"shop"}}}' }, npm())).toMatch(/package-lock\.json says no version for this project/);
    expect(await refusal({ 'package.json': member('shop'), 'package-lock.json': '{"version":"1","version":"1.4.0"}' }, npm())).toMatch(/more than one entry/);
    expect(await refusal({ 'package.json': member('shop'), 'package-lock.json': '{' }, npm())).toMatch(/cannot read package-lock\.json/);
  });

  it('only follows the package\'s own version, however the source finds it', async () => {
    const files = { 'package.json': '{\n"name":"shop",\n"version":"1.4.0",\n"app":{"version":"1.4.0"}\n}\n', 'package-lock.json': npmLock('1.4.0', '1.4.0') };
    expect((await set(files, { from: 'file', path: 'package.json', field: 'app.version' })).files).toEqual(['package.json']);
    expect((await set(files, { ...npm(), field: '"version":"{version}",', format: 'pattern' })).files).toEqual(['package-lock.json', 'package.json']);
  });
});

describe('lock files that do not record the project\'s version', () => {
  it('stay untouched, pnpm\'s, Yarn\'s, Bun\'s, Poetry\'s, Go\'s and Dart\'s alike', async () => {
    const others = { 'pnpm-lock.yaml': "lockfileVersion: '9.0'\n\nimporters:\n\n  .: {}\n\n  packages/a: {}\n", 'yarn.lock': '"shop@workspace:.":\n  version: 0.0.0-use.local\n', 'bun.lock': '{ "workspaces": { "": { "name": "shop" } } }', 'pnpm-workspace.yaml': 'packages:\n  - packages/*\n' };
    expect((await set({ ...others, 'package.json': NPM_ROOT, 'packages/a/package.json': member('a') }, npm('packages/a/package.json'))).files).toEqual(['packages/a/package.json']);
    expect((await set({ 'poetry.lock': 'package = []\n', 'pyproject.toml': '[project]\nname = "shop"\nversion = "1.4.0"\n' }, python())).files).toEqual(['pyproject.toml']);
    expect((await set({ 'pubspec.lock': 'packages: {}\n', 'go.sum': '', 'pubspec.yaml': 'name: shop\nversion: 1.4.0\n' }, { from: 'file', path: 'pubspec.yaml', field: 'version', format: 'yaml' })).files).toEqual(['pubspec.yaml']);
  });
});

const crate = (name: string, version = '"1.4.0"', rest = '') => `[package]\nname = "${name}"\nversion = ${version}\n${rest}`;
const inherits = (name: string, rest = '') => `[package]\nname = "${name}"\nversion.workspace = true\n${rest}`;

describe('Cargo', () => {
  /** A lock file with a registry package of the same name as the project's own; `@` is the project's own version. */
  const LOCK = `# This file is automatically @generated by Cargo.
version = 4

[[package]]
name = "app"
version = "1.4.0" # kept
dependencies = [
 "serde",
 "shop @",
 "shop 0.9.0",
]

[[package]]
name = "shop"
version = "0.9.0"
source = "registry+https://github.com/rust-lang/crates.io-index"
checksum = "00"

[[package]]
name = "shop"
version = "@"
`.replace('@generated', '%generated');
  const lock = (v: string) => marked(LOCK, v).replace('%generated', '@generated');

  it('sets the package without a source, and where a dependent names its version, and no other byte', async () => {
    const files = { 'Cargo.toml': `[workspace]\nmembers = ["crates/*"]\n${crate('app')}`, 'crates/shop/Cargo.toml': crate('shop'), 'Cargo.lock': lock('1.4.0') };
    const done = await set(files, cargo('crates/shop/Cargo.toml'));
    expect(done.files).toEqual(['Cargo.lock', 'crates/shop/Cargo.toml']);
    expect(done.after['Cargo.lock']).toBe(lock('2.0.0'));
    // Out of step before: still set.
    expect((await set({ ...files, 'Cargo.lock': lock('1.1.0') }, cargo('crates/shop/Cargo.toml'))).after['Cargo.lock']).toBe(lock('2.0.0'));
    // The new version is the other package's: the two would be told apart no more.
    expect(await refusal(files, cargo('crates/shop/Cargo.toml'), '0.9.0')).toMatch(/Cargo\.lock has more than one entry for shop 0\.9\.0/);
  });

  it('sets a workspace\'s version for every member that takes it and no other', async () => {
    const packages = (v: string) => ['app', 'core', 'extra', 'free', 'nested', 'shop'].map((n) => `[[package]]\nname = "${n}"\nversion = "${n === 'free' || n === 'nested' ? '1.4.0' : v}"\n`).join('\n');
    const files = {
      'Cargo.toml': `[workspace]\nmembers = ["crates/*"]\nexclude = ["crates/left"]\n[workspace.package]\nversion = "1.4.0"\n[workspace.dependencies]\nextra = { path = "extra" }\n${inherits('app', '[target."cfg(unix)".dependencies]\nshop = { path = "deep/shop" }\n')}`,
      'crates/core/Cargo.toml': inherits('core', '[dev-dependencies]\nextra.workspace = true\n'),
      'crates/free/Cargo.toml': crate('free'),
      'crates/left/Cargo.toml': inherits('left'),
      'deep/shop/Cargo.toml': inherits('shop'),
      'extra/Cargo.toml': inherits('extra'),
      // A template the workspace does not have: it is in no lock file, and names a member that keeps its own version.
      'templates/x/Cargo.toml': inherits('nested'),
      'Cargo.lock': packages('1.4.0'),
    };
    const done = await set(files, cargoWorkspace);
    expect(done.files).toEqual(['Cargo.lock', 'Cargo.toml']);
    expect(done.after['Cargo.lock']).toBe(packages('2.0.0'));
    expect(await refusal({ ...files, 'Cargo.lock': packages('1.4.0').replace('"core"', '"other"') }, cargoWorkspace)).toMatch(/Cargo\.lock has no entry for core/);
  });

  it('finds the workspace a package names, and keeps to its own lock file when the one above leaves it out', async () => {
    const one = (v: string) => `[[package]]\nname = "shop"\nversion = "${v}"\n`;
    const named = await set({ 'ws/Cargo.toml': '[workspace]\nmembers = ["../shop"]\n', 'shop/Cargo.toml': crate('shop', '"1.4.0"', 'workspace = "../ws"\n'), 'ws/Cargo.lock': one('1.4.0') }, cargo('shop/Cargo.toml'));
    expect(named.after['ws/Cargo.lock']).toBe(one('2.0.0'));
    const left = { 'Cargo.toml': '[workspace]\nmembers = []\nexclude = ["fuzz"]\n', 'Cargo.lock': 'version = 4\n', 'fuzz/Cargo.toml': crate('shop') };
    expect((await set(left, cargo('fuzz/Cargo.toml'))).files).toEqual(['fuzz/Cargo.toml']);
    expect((await set({ ...left, 'fuzz/Cargo.lock': one('1.4.0') }, cargo('fuzz/Cargo.toml'))).files).toEqual(['fuzz/Cargo.lock', 'fuzz/Cargo.toml']);
    // A workspace outside the repository has no lock file here.
    expect((await set({ 'Cargo.toml': crate('shop', '"1.4.0"', 'workspace = "../.."\n'), 'Cargo.lock': one('1.4.0') }, cargo())).files).toEqual(['Cargo.toml']);
  });

  it('refuses an entry that is missing or there twice, and a file that is not TOML', async () => {
    const files = (text: string) => ({ 'Cargo.toml': crate('shop'), 'Cargo.lock': text });
    const own = '[[package]]\nname = "shop"\nversion = "1.4.0"\n';
    expect(await refusal(files(`${own}source = "registry"\n`), cargo())).toMatch(/^Cargo\.lock has no entry for shop, .*custom commands.* No request opened\.$/);
    expect(await refusal(files(own + own), cargo())).toMatch(/Cargo\.lock has more than one entry for shop/);
    expect(await refusal(files('[[package'), cargo())).toMatch(/cannot read Cargo\.lock/);
  });
});

describe('uv', () => {
  const UV = `version = 1
revision = 5
requires-python = ">=3.9"

[manifest]
members = [
    "lib-x",
    "root-app",
]

[[package]]
name = "lib-x"
version = "1.0"
source = { registry = "https://pypi.org/simple" }

[[package]]
name = "lib-x"
version = "@"
source = { editable = "packages/lib_x" }

[[package]]
name = "root-app"
version = "1.4.0"
source = { virtual = "." }
dependencies = [
    { name = "lib-x", version = "1.0", source = { registry = "https://pypi.org/simple" }, marker = "extra == 'old'" },
]

[package.optional-dependencies]
new = [
    { name = "lib-x", version = "@", source = { editable = "packages/lib_x" } },
]

[package.metadata]
requires-dist = [{ name = "lib-x", editable = "packages/lib_x" }]
`;
  const root = '[project]\nname = "Root_App"\nversion = "1.4.0"\n[tool.uv.workspace]\nmembers = ["packages/*"]\nexclude = ["packages/out"]\n';
  const lib = '[project]\nname = "lib_x"\nversion = "1.4.0"\n';

  it('sets the package whose source is the project\'s own folder, at the root and in a member', async () => {
    const files = { 'pyproject.toml': root, 'packages/lib_x/pyproject.toml': lib, 'uv.lock': marked(UV, '1.4.0') };
    const inMember = await set(files, python('packages/lib_x/pyproject.toml'), '2.0.0-beta.1');
    expect(inMember.files).toEqual(['packages/lib_x/pyproject.toml', 'uv.lock']);
    expect(inMember.after['uv.lock']).toBe(marked(UV, '2.0.0-beta.1'));
    const atRoot = await set(files, python());
    expect(atRoot.after['uv.lock']).toBe(marked(UV, '1.4.0').replace('name = "root-app"\nversion = "1.4.0"', 'name = "root-app"\nversion = "2.0.0"'));
    expect((await set({ ...files, 'packages/out/pyproject.toml': lib }, python('packages/out/pyproject.toml'))).files).toEqual(['packages/out/pyproject.toml']);
  });

  it('takes a lock file that rightly says no version: the project\'s is worked out from another field', async () => {
    const files = { 'pyproject.toml': '[project]\nname = "shop"\ndynamic = ["version"]\n[tool.shop]\nversion = "1.4.0"\n', 'uv.lock': '[[package]]\nname = "shop"\nsource = { editable = "." }\n' };
    expect((await set(files, toml('pyproject.toml', 'tool.shop.version'))).files).toEqual(['pyproject.toml']);
  });

  it('refuses a missing entry, two of them, and one that should say a version', async () => {
    const own = '[[package]]\nname = "shop"\nversion = "1.4.0"\nsource = { editable = "." }\n';
    const files = (text: string) => ({ 'pyproject.toml': '[project]\nname = "shop"\nversion = "1.4.0"\n', 'uv.lock': text });
    expect(await refusal(files(own.replace('"."', '"else"')), python())).toMatch(/^uv\.lock has no entry for this project, .*custom commands/);
    expect(await refusal(files(own + own), python())).toMatch(/uv\.lock has more than one entry for this project/);
    expect(await refusal(files(own.replace('version = "1.4.0"\n', '')), python())).toMatch(/uv\.lock says no version for this project/);
  });
});

it('refuses a lock file Git keeps with another version than was written', async () => {
  const { r, sha } = project({ 'package.json': member('shop'), 'package-lock.json': '{"version":"1.4.0"}\n' });
  r.git('config', 'filter.keep.clean', "sed 's/2\\.0\\.0/1.9.0/'");
  writeFileSync(join(r.clone, '.git', 'info', 'attributes'), 'package-lock.json filter=keep\n');
  await expect(versionsFor(r).prepare(r.clone, sha, npm(), null, () => '2.0.0', { branch: 'main', outcome: 'No request opened.' })).rejects.toThrow(/package-lock\.json does not say 2\.0\.0 once Git keeps it/);
});
