// Starting a release line (release-lines-plan.md, B.6 step 4; decision B-3): the branch is created on the host at a
// commit of the develop branch, only as confirmed, never over a branch that is there, and checked again on the holder.
import { afterEach, describe, expect, it } from 'vitest';
import { notALine, releaseLinesOff, type ReleaseLineConfig } from '@kestrel/agent-contract/projects';
import { startLine } from './start-line.ts';
import { fetchFails, testRepo, versionFile, type TestRepo } from './test-repo.ts';

const repos: TestRepo[] = [];
afterEach(() => repos.splice(0).forEach((r) => r.done()));

const config: ReleaseLineConfig = { enabled: true, branchPattern: 'release/{major}.{minor}', developBranch: '', version: { from: 'file', path: 'app/package.json', field: 'version' }, prerelease: 'beta', notes: null };

function project() {
  const r = testRepo();
  repos.push(r);
  const first = r.commit('0.5.0-beta.3', { 'app/package.json': versionFile('0.5.0-beta.3') });
  const second = r.commit('more', { 'b.txt': 'b\n' });
  r.push('main');
  return { r, first, second };
}

const deps = (r: TestRepo, c: ReleaseLineConfig | null = config) => ({ config: async () => c, checkout: async (projectId: string) => ({ projectId, path: r.clone }), baseBranch: async () => '' });
const onHost = (r: TestRepo, branch: string): string => r.git('--git-dir', r.origin, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`);

describe('startLine', () => {
  it('creates the branch on the host at the chosen commit of the develop branch', async () => {
    const { r, first } = project();
    const ask = { projectId: 'p1', line: 'release/0.5', sha: first, confirmed: { line: 'release/0.5', sha: first } };
    expect(await startLine(deps(r), ask)).toEqual({ line: 'release/0.5', sha: first, existed: false });
    expect(onHost(r, 'release/0.5')).toBe(first);
    // Asked again: the branch is there at that commit, so nothing is created and the answer says so.
    expect(await startLine(deps(r), ask)).toEqual({ line: 'release/0.5', sha: first, existed: true });
  });

  it('never moves a branch that is there at another commit', async () => {
    const { r, first, second } = project();
    await startLine(deps(r), { projectId: 'p1', line: 'release/0.5', sha: first, confirmed: { line: 'release/0.5', sha: first } });
    await expect(startLine(deps(r), { projectId: 'p1', line: 'release/0.5', sha: second, confirmed: { line: 'release/0.5', sha: second } })).rejects.toThrow(/already on the host at/);
    expect(onHost(r, 'release/0.5')).toBe(first);
  });

  it('refuses a commit that is not on the develop branch', async () => {
    const { r } = project();
    r.git('checkout', '--quiet', '-b', 'side');
    const side = r.commit('side', { 's.txt': 's\n' });
    r.push('side');
    await expect(startLine(deps(r), { projectId: 'p1', line: 'release/0.5', sha: side, confirmed: { line: 'release/0.5', sha: side } })).rejects.toThrow(/not on main/);
  });

  it('refuses a name the pattern does not make, and a project without release lines', async () => {
    const { r, first } = project();
    await expect(startLine(deps(r), { projectId: 'p1', line: 'hotfix/0.5', sha: first, confirmed: { line: 'hotfix/0.5', sha: first } })).rejects.toThrow(notALine('hotfix/0.5'));
    await expect(startLine(deps(r, null), { projectId: 'p1', line: 'release/0.5', sha: first, confirmed: { line: 'release/0.5', sha: first } })).rejects.toThrow(releaseLinesOff);
  });

  it('refuses, pushing nothing, when the fetch fails and the cached develop branch is stale (review round 2, finding 3)', async () => {
    const { r, first } = project();
    // The host has since deleted the develop branch; Kestrel's copy of main still names it at first.
    r.git('--git-dir', r.origin, 'update-ref', '-d', 'refs/heads/main');
    const ask = { projectId: 'p1', line: 'release/0.5', sha: first, confirmed: { line: 'release/0.5', sha: first } };
    await expect(startLine({ ...deps(r), git: fetchFails }, ask)).rejects.toThrow(/could not fetch the project's origin, so it does not start a release line/);
    expect(r.git('--git-dir', r.origin, 'for-each-ref', 'refs/heads/release/')).toBe('');
  });

  it('refuses a commit the host dropped from develop when the checkout fetches only some branches (review round 3, finding 4)', async () => {
    const { r, first, second } = project();
    r.git('config', 'remote.origin.fetch', '+refs/heads/release/*:refs/remotes/origin/release/*');
    // The host rewound main to first: second, still in Kestrel's copy of main, is no longer on develop.
    r.git('--git-dir', r.origin, 'update-ref', 'refs/heads/main', first);
    const ask = { projectId: 'p1', line: 'release/0.5', sha: second, confirmed: { line: 'release/0.5', sha: second } };
    await expect(startLine(deps(r), ask)).rejects.toThrow(/not on main/);
    expect(r.git('--git-dir', r.origin, 'for-each-ref', 'refs/heads/release/')).toBe('');
  });
});
