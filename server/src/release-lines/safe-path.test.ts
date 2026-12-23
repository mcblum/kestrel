// A release cut never writes through a link or outside its worktree (review round 1, finding 1), in the version file or
// the notes stub, and refuses before anything is written.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ReleaseLineConfig } from '@kestrel/agent-contract/projects';
import { writeCut } from './cut.ts';
import { repoGit } from './git.ts';
import { testRepo, versionFile, type TestRepo } from './test-repo.ts';

const repos: TestRepo[] = [];
afterEach(() => repos.splice(0).forEach((r) => r.done()));
const config: ReleaseLineConfig = { enabled: true, branchPattern: 'release/{major}.{minor}', developBranch: '', version: { from: 'file', path: 'app/package.json', field: 'version' }, prerelease: '', notes: { path: 'notes/{version}.md', newFileFor: 'every' } };

function project(): TestRepo {
  const r = testRepo();
  repos.push(r);
  r.commit('1.0.0', { 'app/package.json': versionFile('1.0.0') });
  return r;
}

describe('writeCut', () => {
  it('refuses a notes folder that is a link, writing nothing anywhere', async () => {
    const r = project();
    const elsewhere = mkdtempSync(join(tmpdir(), 'outside-'));
    symlinkSync(elsewhere, join(r.clone, 'notes'));
    await expect(writeCut(repoGit(r.clone), r.clone, config, '1.0.1')).rejects.toThrow(/notes in notes\/1.0.1.md is a symbolic link/);
    expect(existsSync(join(elsewhere, '1.0.1.md'))).toBe(false);
    expect(readFileSync(join(r.clone, 'app/package.json'), 'utf8')).toContain('"1.0.0"');
  });

  it('refuses a version file that is a link', async () => {
    const r = project();
    const elsewhere = mkdtempSync(join(tmpdir(), 'outside-'));
    mkdirSync(join(r.clone, 'meta'));
    symlinkSync(join(r.clone, 'app/package.json'), join(r.clone, 'meta/v.json'));
    await expect(writeCut(repoGit(r.clone), r.clone, { ...config, notes: null, version: { from: 'file', path: 'meta/v.json', field: 'version' } }, '1.0.1')).rejects.toThrow(/symbolic link/);
    expect(existsSync(elsewhere)).toBe(true);
  });

  it('refuses a path that leaves the worktree', async () => {
    const r = project();
    await expect(writeCut(repoGit(r.clone), r.clone, { ...config, notes: { path: '../x/{version}.md', newFileFor: 'every' } }, '1.0.1')).rejects.toThrow(/not a path inside the project/);
  });

  it('writes plain files as before', async () => {
    const r = project();
    expect(await writeCut(repoGit(r.clone), r.clone, config, '1.0.1')).toEqual(['app/package.json', 'notes/1.0.1.md']);
  });
});
