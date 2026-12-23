// A release never writes through a link or outside the project (review round 1, finding 1), in the version file, its lock
// file or the notes stub, and refuses before anything is made of it.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReleaseLineConfig } from '@kestrel/agent-contract/projects';
import { testRepo, versionFile, versionsFor, type TestRepo } from './test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';

// Builds real git repositories: room under a loaded machine (test-timeouts.ts).
vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const repos: TestRepo[] = [];
afterEach(() => repos.splice(0).forEach((r) => r.done()));
const config: ReleaseLineConfig = { enabled: true, branchPattern: 'release/{major}.{minor}', developBranch: '', version: { from: 'file', path: 'app/package.json', field: 'version' }, prerelease: '', notes: { path: 'notes/{version}.md', newFileFor: 'every' } };

function project(): TestRepo {
  const r = testRepo();
  repos.push(r);
  r.commit('1.0.0', { 'app/package.json': versionFile('1.0.0') });
  return r;
}

const set = (r: TestRepo, c: ReleaseLineConfig = config) => {
  if (c.version.from !== 'file') throw new Error('a file source');
  return versionsFor(r).prepare(r.clone, r.git('rev-parse', 'HEAD'), c.version, c.notes, () => '1.0.1', { branch: 'main', outcome: 'No request opened.' });
};
/** A link kept in Git, as a checkout then makes it. */
const link = (r: TestRepo, to: string, at: string): void => {
  symlinkSync(to, join(r.clone, at));
  r.git('add', '--all');
  r.git('commit', '--quiet', '-m', 'a link');
};

describe('setting a version', () => {
  it('refuses a notes folder that is a link, writing nothing anywhere', async () => {
    const r = project();
    const elsewhere = mkdtempSync(join(tmpdir(), 'outside-'));
    link(r, elsewhere, 'notes');
    await expect(set(r)).rejects.toThrow(/notes in notes\/1.0.1.md is a symbolic link/);
    expect(existsSync(join(elsewhere, '1.0.1.md'))).toBe(false);
    expect(readFileSync(join(r.clone, 'app/package.json'), 'utf8')).toContain('"1.0.0"');
  });

  it('refuses a version file that is a link', async () => {
    const r = project();
    const elsewhere = mkdtempSync(join(tmpdir(), 'outside-'));
    mkdirSync(join(r.clone, 'meta'));
    link(r, join(r.clone, 'app/package.json'), 'meta/v.json');
    await expect(set(r, { ...config, notes: null, version: { from: 'file', path: 'meta/v.json', field: 'version' } })).rejects.toThrow(/symbolic link/);
    expect(existsSync(elsewhere)).toBe(true);
  });

  it('refuses a lock file that is a link', async () => {
    const r = project();
    const elsewhere = mkdtempSync(join(tmpdir(), 'outside-'));
    writeFileSync(join(elsewhere, 'lock.json'), '{"version":"1.0.0"}');
    link(r, join(elsewhere, 'lock.json'), 'app/package-lock.json');
    await expect(set(r, { ...config, notes: null })).rejects.toThrow(/package-lock\.json is a symbolic link/);
    expect(readFileSync(join(elsewhere, 'lock.json'), 'utf8')).toBe('{"version":"1.0.0"}');
  });

  it('names the branch a missing version file is not on', async () => {
    await expect(set(project(), { ...config, notes: null, version: { from: 'file', path: 'missing/package.json', field: 'version' } })).rejects.toThrow('There is no missing/package.json on main, so Kestrel cannot write its version.');
  });

  it('refuses a path that leaves the worktree', async () => {
    const r = project();
    await expect(set(r, { ...config, notes: { path: '../x/{version}.md', newFileFor: 'every' } })).rejects.toThrow(/not a path inside the project/);
  });

  it('writes plain files as before', async () => {
    const r = project();
    expect(await set(r)).toMatchObject({ files: ['app/package.json', 'notes/1.0.1.md'] });
  });
});
