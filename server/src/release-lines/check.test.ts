// The version check and the versions lines say (release-lines-plan.md, B.13): Kestrel picks the test value wherever it
// knows what comes next and asks only for names; tags in any format; a name's tag by its place in the history.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReleaseLineConfig } from '@kestrel/agent-contract/projects';
import { checkSource, sameTestValue, testVersionAfter } from './check.ts';
import { repoGit } from './git.ts';
import { testRepo, versionsFor, type TestRepo } from './test-repo.ts';
import { versionOfLine } from './versions.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';

// Builds real git repositories: room under a loaded machine (test-timeouts.ts).
vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const repos: TestRepo[] = [];
afterEach(() => repos.splice(0).forEach((r) => r.done()));
const text: ReleaseLineConfig = { enabled: true, branchPattern: 'stable', developBranch: '', version: { from: 'file', path: 'VERSION', field: '', format: 'text' }, prerelease: '', notes: null };
const deps = (r: TestRepo) => ({ checkout: async (projectId: string) => ({ projectId, path: r.clone }), baseBranch: async () => '', versions: versionsFor(r) });
const repo = (): TestRepo => { const r = testRepo(); repos.push(r); return r; };

describe('checkSource', () => {
  it('asks for a test value only where nothing says what comes next, and takes any other than the current one', async () => {
    const r = repo();
    const commit = r.commit('one', { VERSION: 'autumn\n' });
    r.push('main');
    expect(await checkSource(deps(r), { projectId: 'p1', config: text })).toEqual({ state: 'needs-value', branch: 'main', commit, current: 'autumn' });
    expect(await checkSource(deps(r), { projectId: 'p1', config: text, testValue: 'winter' })).toMatchObject({ state: 'passed', current: 'autumn', test: 'winter', files: ['VERSION'] });
    await expect(checkSource(deps(r), { projectId: 'p1', config: text, testValue: 'autumn' })).rejects.toThrow(sameTestValue('autumn'));
    expect(r.git('status', '--porcelain')).toBe('');
  });

  it('refuses a source that does not work, with what to change', async () => {
    const r = repo();
    r.commit('one', { 'Cargo.toml': '[package]\nname = "a"\nversion.workspace = true\n' });
    r.push('main');
    const cargo: ReleaseLineConfig = { ...text, version: { from: 'file', path: 'Cargo.toml', field: 'package.version', format: 'toml' } };
    await expect(checkSource(deps(r), { projectId: 'p1', config: cargo })).rejects.toThrow(/workspace/);
    await expect(checkSource(deps(r), { projectId: 'p1', config: { ...text, developBranch: 'trunk' } })).rejects.toThrow(/no branch trunk/);
  });
});

describe('checking tags', () => {
  const tags: ReleaseLineConfig = { ...text, branchPattern: 'release/{major}.{minor}', version: { from: 'tag', pattern: 'v{version}' } };

  it('says a tag that is on the host already, wherever it is, and takes a test value whose tag is free', async () => {
    const r = repo();
    r.commit('one', { 'a.txt': '1' });
    r.git('switch', '--quiet', '-c', 'side');
    const side = r.commit('two', { 'a.txt': '2' });
    r.push('main', 'side');
    r.git('--git-dir', r.origin, 'update-ref', 'refs/tags/v1.0.0', side);
    expect(await checkSource(deps(r), { projectId: 'p1', config: tags })).toMatchObject({ state: 'needs-value', current: null, taken: 'v1.0.0' });
    expect(await checkSource(deps(r), { projectId: 'p1', config: tags, testValue: '1.1.0' })).toMatchObject({ state: 'passed', test: '1.1.0', tag: 'v1.1.0' });
    expect(r.git('--git-dir', r.origin, 'tag')).toBe('v1.0.0');
  });
});

describe('checking tags as a cut on the line would', () => {
  const tags = (over: Partial<ReleaseLineConfig> = {}): ReleaseLineConfig => ({ ...text, branchPattern: 'release/{major}.{minor}', version: { from: 'tag', pattern: 'v{version}' }, ...over });
  const check = (r: TestRepo, config: ReleaseLineConfig, testValue?: string) => checkSource(deps(r), { projectId: 'p1', config, ...(testValue ? { testValue } : {}) });

  it('holds a value to the newest line, and picks one of that line itself', async () => {
    const r = repo();
    r.commit('one', { 'a.txt': '1' });
    r.git('tag', 'v1.4.2');
    r.git('branch', 'release/1.4');
    r.push('main', 'release/1.4');
    r.git('push', '--quiet', 'origin', 'v1.4.2');
    expect(await check(r, tags())).toMatchObject({ state: 'passed', branch: 'release/1.4', current: '1.4.2', tag: 'v1.4.3' });
    await expect(check(r, tags(), '1.5.0')).rejects.toThrow('1.5.0 is not a version of release/1.4: choose a 1.4.x version.');
    await expect(check(r, tags(), '1.4.1')).rejects.toThrow(/newer than 1\.4\.2/);
    r.git('branch', 'release/1.5');
    r.push('release/1.5');
    expect(await check(r, tags())).toMatchObject({ state: 'passed', branch: 'release/1.5', current: null, tag: 'v1.5.0' });
    // On no branch of the host, but in the way of a cut all the same.
    r.git('checkout', '--quiet', '--detach');
    r.commit('elsewhere', { 'a.txt': '2' });
    r.git('tag', 'v1.5.0');
    expect(await check(r, tags())).toMatchObject({ state: 'needs-value', branch: 'release/1.5', current: null, local: 'v1.5.0' });
    await expect(check(r, tags(), '1.5.0')).rejects.toThrow(/of its own/);
    expect(await check(r, tags(), '1.5.1')).toMatchObject({ state: 'passed', tag: 'v1.5.1' });
  });

  it('tests a prerelease on a develop branch that cuts only those, and refuses a tag the branch would not be read by', async () => {
    const r = repo();
    r.commit('one', { 'a.txt': '1' });
    r.push('main');
    expect(await check(r, tags({ prerelease: 'beta' }))).toMatchObject({ state: 'passed', current: null, tag: 'v1.0.0-beta.1' });
    await expect(check(r, tags({ prerelease: 'beta' }), '1.0.0')).rejects.toThrow(/Only prereleases/);
    r.git('tag', 'vwinter');
    r.git('push', '--quiet', 'origin', 'vwinter');
    expect(await check(r, tags())).toMatchObject({ state: 'needs-value', current: 'winter' });
    await expect(check(r, tags(), 'autumn')).rejects.toThrow(/would still say winter/);
  });
});

describe('testVersionAfter', () => {
  it('picks a later version of every format that has one', () => {
    for (const current of ['1.4.0', '1.4', '1.4.0.9', '41', '2026.03.01', '2026.3']) {
      expect(testVersionAfter(current), current).not.toBeNull();
      expect(testVersionAfter(current), current).not.toBe(current);
    }
    expect(testVersionAfter('autumn')).toBeNull();
  });
});

describe('the version tags say', () => {
  const version = (r: TestRepo, pattern: string, ref = 'main') => versionOfLine(repoGit(r.clone), ref, 'main', { from: 'tag', pattern }, null, async () => null);
  const tagged = (r: TestRepo, ...tags: string[]) => tags.forEach((t, i) => { r.commit(t, { 'a.txt': `${t}${i}` }); r.git('tag', t); r.pushTags(t); });

  it('is the newest by its own kind of order', async () => {
    for (const [tags, newest] of [
      [['v1.9.0', 'v1.10.0', 'v1.2.0'], '1.10.0'], [['v1.4.0.2', 'v1.4.0.10', 'v1.4.0.9'], '1.4.0.10'], [['v9', 'v41', 'v5'], '41'],
      [['v2026.01.05', 'v2026.03.01', 'v2025.12.31'], '2026.03.01'], [['v24.12', 'v24.13', 'v24.9'], '24.13'], [['v26.12', 'v27.01', 'v26.09'], '27.01'],
    ] as const) {
      const r = repo();
      tagged(r, ...tags);
      expect((await version(r, 'v{version}')).version, tags.join()).toBe(newest);
    }
  });

  it('is the nearest to the tip for names, and the last by name of two on one commit', async () => {
    const r = repo();
    tagged(r, 'release-winter', 'release-autumn');
    r.commit('more', { 'b.txt': 'b' });
    expect(await version(r, 'release-{version}')).toMatchObject({ version: 'autumn', since: r.git('rev-parse', 'release-autumn') });
    r.git('tag', 'release-summer', 'release-autumn');
    r.git('tag', '-a', '-m', 'spring', 'release-spring', 'release-autumn');
    r.pushTags('release-summer', 'release-spring');
    expect((await version(r, 'release-{version}')).version).toBe('summer');
    expect((await version(r, 'none-{version}')).version).toBeNull();
  });
});
