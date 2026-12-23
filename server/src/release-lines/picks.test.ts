// Which commits a backport cherry-picks (release-lines-plan.md, B.4 step 2), for each way a request can be merged, on
// real repositories: the host's record says what it knows, Git the rest. And whether a change is already on a line, by
// patch-id, so a cherry-pick made by hand counts.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MergedRequest } from '../pull-requests/merged.ts';
import { repoGit, remoteRef } from './git.ts';
import { cherryPickFor, pickedOnLine } from './picks.ts';
import { testRepo, type TestRepo } from './test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';

// Builds real git repositories: room under a loaded machine (test-timeouts.ts).
vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const repos: TestRepo[] = [];
afterEach(() => repos.splice(0).forEach((r) => r.done()));

function project(): TestRepo {
  const r = testRepo();
  repos.push(r);
  r.commit('start', { 'a.txt': 'a\n' });
  r.git('branch', 'release/1.0');
  return r;
}

const record = (over: Partial<MergedRequest>): MergedRequest => ({ host: 'github', number: 5, title: 'Fix', url: 'https://example.com/pull/5', state: 'merged', baseBranch: 'main', mergeSha: null, method: null, commits: [], ...over });

describe('cherryPickFor', () => {
  it('picks a merge commit against its first parent', async () => {
    const r = project();
    r.git('checkout', '--quiet', '-b', 'fix');
    const one = r.commit('one', { 'b.txt': 'b\n' });
    const two = r.commit('two', { 'c.txt': 'c\n' });
    r.git('checkout', '--quiet', 'main');
    r.commit('elsewhere', { 'd.txt': 'd\n' });
    r.git('merge', '--quiet', '--no-ff', '-m', 'Merge pull request #5 from acme/fix', 'fix');
    const merge = r.git('rev-parse', 'HEAD');
    r.push('main', 'release/1.0');
    const pick = await cherryPickFor(repoGit(r.clone), record({ mergeSha: merge, commits: [{ sha: one, subject: 'one', parents: null }, { sha: two, subject: 'two', parents: null }] }));
    expect(pick).toEqual({ ok: true, value: { commits: [merge], mainline: 1 } });
  });

  it('picks the one squashed commit', async () => {
    const r = project();
    const squash = r.commit('Fix (#5)', { 'b.txt': 'b\n', 'c.txt': 'c\n' });
    r.push('main', 'release/1.0');
    const pick = await cherryPickFor(repoGit(r.clone), record({ mergeSha: squash, commits: [{ sha: 'e'.repeat(40), subject: 'one', parents: null }, { sha: 'f'.repeat(40), subject: 'two', parents: null }] }));
    expect(pick).toEqual({ ok: true, value: { commits: [squash], mainline: null } });
  });

  /** The request's own commits on a branch of their own, as the host keeps them; answers their ids. */
  const requestBranch = (r: TestRepo): [string, string] => {
    r.git('checkout', '--quiet', '-b', 'fix', 'main');
    const a = r.commit('one', { 'b.txt': 'b\n' });
    const b = r.commit('two', { 'c.txt': 'c\n' });
    r.git('checkout', '--quiet', 'main');
    return [a, b];
  };

  it('picks GitHub\'s rebased commits from the base, oldest first, when their patches are the request\'s', async () => {
    const r = project();
    const [a, b] = requestBranch(r);
    r.commit('before', { 'z.txt': 'z\n' });
    r.git('cherry-pick', a, b);
    const two = r.git('rev-parse', 'HEAD');
    const one = r.git('rev-parse', 'HEAD~1');
    r.push('main', 'release/1.0');
    const pick = await cherryPickFor(repoGit(r.clone), record({ mergeSha: two, commits: [{ sha: a, subject: 'one', parents: null }, { sha: b, subject: 'two', parents: null }] }));
    expect(pick).toEqual({ ok: true, value: { commits: [one, two], mainline: null } });
  });

  it('takes a squash whose subject collides with an earlier develop commit for a squash, picking only it (finding 3)', async () => {
    const r = project();
    const [a, b] = requestBranch(r);
    r.commit('one', { 'unrelated.txt': 'another request\n' });
    const squash = r.commit('two', { 'b.txt': 'b\n', 'c.txt': 'c\n' });
    r.push('main', 'release/1.0');
    const pick = await cherryPickFor(repoGit(r.clone), record({ mergeSha: squash, commits: [{ sha: a, subject: 'one', parents: null }, { sha: b, subject: 'two', parents: null }] }));
    expect(pick).toEqual({ ok: true, value: { commits: [squash], mainline: null } });
  });

  it('refuses rather than guesses when subjects match and the request\'s commits cannot be had (finding 3)', async () => {
    const r = project();
    r.commit('one', { 'b.txt': 'b\n' });
    const two = r.commit('two', { 'c.txt': 'c\n' });
    r.push('main', 'release/1.0');
    const pick = await cherryPickFor(repoGit(r.clone), record({ mergeSha: two, commits: [{ sha: 'e'.repeat(40), subject: 'one', parents: null }, { sha: 'f'.repeat(40), subject: 'two', parents: null }] }));
    expect(pick).toEqual({ ok: false, reason: expect.stringMatching(/cannot tell whether #5 was rebased or squashed/) });
  });

  it('picks GitLab\'s fast-forwarded commits as they are', async () => {
    const r = project();
    const one = r.commit('one', { 'b.txt': 'b\n' });
    const two = r.commit('two', { 'c.txt': 'c\n' });
    r.push('main', 'release/1.0');
    const pick = await cherryPickFor(repoGit(r.clone), record({ host: 'gitlab', method: 'fast-forward', mergeSha: two, commits: [{ sha: one, subject: 'one', parents: 1 }, { sha: two, subject: 'two', parents: 1 }] }));
    expect(pick).toEqual({ ok: true, value: { commits: [one, two], mainline: null } });
  });

  it('refuses a request with no merge commit, with the library\'s reason', async () => {
    const r = project();
    r.push('main', 'release/1.0');
    const pick = await cherryPickFor(repoGit(r.clone), record({ mergeSha: null }));
    expect(pick).toEqual({ ok: false, reason: expect.stringMatching(/merge commit/) });
  });
});

describe('pickedOnLine', () => {
  it('finds a change cherry-picked onto the line by hand, and not one that is missing', async () => {
    const r = project();
    const fix = r.commit('Fix (#5)', { 'b.txt': 'b\n' });
    const other = r.commit('Other (#6)', { 'c.txt': 'c\n' });
    r.git('checkout', '--quiet', 'release/1.0');
    r.git('cherry-pick', '-x', fix);
    r.git('checkout', '--quiet', 'main');
    r.push('main', 'release/1.0');
    const git = repoGit(r.clone);
    expect(await pickedOnLine(git, { commits: [fix], mainline: null }, remoteRef('release/1.0'), remoteRef('main'))).toBe(true);
    expect(await pickedOnLine(git, { commits: [other], mainline: null }, remoteRef('release/1.0'), remoteRef('main'))).toBe(false);
    expect(await pickedOnLine(git, { commits: [fix, other], mainline: null }, remoteRef('release/1.0'), remoteRef('main'))).toBe(false);
  });

  it('finds a merge commit\'s change picked with -m 1', async () => {
    const r = project();
    r.git('checkout', '--quiet', '-b', 'fix');
    r.commit('one', { 'b.txt': 'b\n' });
    r.git('checkout', '--quiet', 'main');
    r.git('merge', '--quiet', '--no-ff', '-m', 'Merge pull request #5', 'fix');
    const merge = r.git('rev-parse', 'HEAD');
    r.git('checkout', '--quiet', 'release/1.0');
    r.git('cherry-pick', '-x', '-m', '1', merge);
    r.git('checkout', '--quiet', 'main');
    r.push('main', 'release/1.0');
    expect(await pickedOnLine(repoGit(r.clone), { commits: [merge], mainline: 1 }, remoteRef('release/1.0'), remoteRef('main'))).toBe(true);
  });

  it('counts a change in the line\'s own history as on it', async () => {
    const r = project();
    const start = r.git('rev-parse', 'release/1.0');
    r.push('main', 'release/1.0');
    expect(await pickedOnLine(repoGit(r.clone), { commits: [start], mainline: null }, remoteRef('release/1.0'), remoteRef('main'))).toBe(true);
  });
});

describe('a rebase next to another change (review round 2, finding 12)', () => {
  it('refuses rather than backporting only the last commit when the rebased patches differ by context', async () => {
    const r = testRepo();
    repos.push(r);
    r.commit('start', { 'f.txt': '1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n' });
    r.git('branch', 'release/1.0');
    r.git('checkout', '--quiet', '-b', 'fix');
    const one = r.commit('one', { 'f.txt': '1\nTWO\n3\n4\n5\n6\n7\n8\n9\n10\n' });
    const two = r.commit('two', { 'f.txt': '1\nTWO\n3\n4\n5\n6\n7\n8\nNINE\n10\n' });
    r.git('checkout', '--quiet', 'main');
    // A change on the base right beside the request's lines: its rebased copies keep the edits, with other context.
    r.commit('context', { 'f.txt': '1\n2\n3\n4\nFIVE\n6\n7\n8\n9\n10\n' });
    r.git('cherry-pick', one, two);
    const merged = r.git('rev-parse', 'HEAD');
    r.push('main', 'release/1.0');
    const pick = await cherryPickFor(repoGit(r.clone), record({ mergeSha: merged, commits: [{ sha: one, subject: 'one', parents: null }, { sha: two, subject: 'two', parents: null }] }));
    expect(pick.ok ? pick.value.commits.length : 0).not.toBe(1);
    expect(pick).toEqual({ ok: false, reason: expect.stringMatching(/cannot tell whether #5 was rebased or squashed/) });
  });
});
