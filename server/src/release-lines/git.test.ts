// The host's branches as release lines read them: every branch, in refs Kestrel owns, with the checkout's own
// remote-tracking refs and fetch configuration left exactly as they are.
import { afterEach, describe, expect, it } from 'vitest';
import { commitOf, fetchOrigin, fetchOriginOrLast, remoteBranches, remoteRef, repoGit } from './git.ts';
import { fetchFails, testRepo, type TestRepo } from './test-repo.ts';

const repos: TestRepo[] = [];
afterEach(() => repos.splice(0).forEach((r) => r.done()));

function project(): TestRepo {
  const r = testRepo();
  repos.push(r);
  r.commit('first', { 'a.txt': 'a\n' });
  r.git('branch', 'release/0.4');
  return r;
}

describe('fetching the host\'s branches (review finding 5)', () => {
  it('drops a line the host deleted and leaves the checkout\'s own tracking refs alone', async () => {
    const r = project();
    r.git('config', '--add', 'remote.origin.fetch', '+refs/pull/*/head:refs/remotes/origin/pr/*');
    r.git('push', '--quiet', r.origin, 'main:refs/pull/42/head');
    r.push('main', 'release/0.4');
    expect(await remoteBranches(repoGit(r.clone))).toEqual(['main', 'release/0.4']);

    // The host deletes the line and moves main on.
    r.git('--git-dir', r.origin, 'update-ref', '-d', 'refs/heads/release/0.4');
    const next = r.commit('second', { 'b.txt': 'b\n' });
    r.git('push', '--quiet', r.origin, 'main');
    // The checkout's own refs, put behind the host so that a fetch moving them would show (the push moved them too).
    r.git('update-ref', 'refs/remotes/origin/main', 'main~1');
    const mine = () => r.git('for-each-ref', 'refs/remotes/');
    const before = mine();
    expect(before).toContain('refs/remotes/origin/pr/42');
    expect(before).toContain('refs/remotes/origin/release/0.4');

    expect(await fetchOrigin(repoGit(r.clone))).toBeNull();

    expect(await remoteBranches(repoGit(r.clone))).toEqual(['main']);
    expect(await commitOf(repoGit(r.clone), remoteRef('main'))).toBe(next);
    expect(mine()).toBe(before);
  });

  it('reads the last copy when the host does not answer, and says so when there is none', async () => {
    const r = project();
    r.git('push', '--quiet', 'origin', 'main', 'release/0.4');
    await expect(fetchOriginOrLast(fetchFails(r.clone))).rejects.toThrow(/could not fetch the project's origin, and has no earlier copy/);
    await fetchOriginOrLast(repoGit(r.clone));
    await expect(fetchOriginOrLast(fetchFails(r.clone))).resolves.toBeUndefined();
    expect(await remoteBranches(repoGit(r.clone))).toEqual(['main', 'release/0.4']);
  });
});
