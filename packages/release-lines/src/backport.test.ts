import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BACKPORT_COMMITS_MAX, backportBranch, backportCommits, cutBranch, cutBranchProblem } from './backport.ts';
import { refNameProblem } from './ref-name.ts';

const sha = (n: number): string => n.toString(16).padStart(40, 'a');
const commit = (n: number, parents = 1) => ({ sha: sha(n), parents });

describe('backportBranch', () => {
  it('names the branch after the request and the line', () => {
    assert.equal(backportBranch(123, 'release/0.4'), 'backport/123-to-release-0.4');
    assert.equal(backportBranch(7, 'maint-1-2'), 'backport/7-to-maint-1-2');
    assert.equal(backportBranch(9, 'a/b/c'), 'backport/9-to-a-b-c');
  });

  it('refuses a request number or a line it cannot name', () => {
    assert.throws(() => backportBranch(0, 'release/0.4'), /request number/);
    assert.throws(() => backportBranch(1.5, 'release/0.4'), /request number/);
    assert.throws(() => backportBranch(3, 'bad name'), /git refuses/);
    assert.throws(() => backportBranch(3, 'stable.lock/1.2'), /\.lock/);
  });

  it('names a backport to any line git takes, however long the whole name', () => {
    // 206 characters: git takes it, as it sets no limit on a whole name.
    const line = `${'r'.repeat(180)}/1.0`;
    const branch = backportBranch(123456789, line);
    assert.equal(branch, `backport/123456789-to-${'r'.repeat(180)}-1.0`);
    assert.equal(branch.length, 206);
  });

  it('refuses a backport whose made part is too long to store, saying so', () => {
    assert.throws(() => backportBranch(1, `${'r'.repeat(246)}/1.0`), /at most 250 bytes/);
  });
});

describe('cutBranch', () => {
  it('names the branch of a release cut', () => {
    assert.equal(cutBranch('0.4.10'), 'release-cut/0.4.10');
    assert.equal(cutBranch('0.5.0-beta.5'), 'release-cut/0.5.0-beta.5');
    assert.equal(cutBranch('1.0.1+build.7'), 'release-cut/1.0.1+build.7');
  });

  it('cleans up what git refuses in a branch name, of any version', () => {
    const cleaned: Record<string, string> = {
      'v1': 'v1', 'Spring Boot 3': 'Spring-Boot-3', '1.0.1-rc.lock': '1.0.1-rc-lock', 'a/b': 'a-b', '1..2': '1-.2', '.5': '-5', '5.': '5-', 'x@{y': 'x--y',
      '1~2^3:4?5*6[7\\8': '1-2-3-4-5-6-7-8', '$(touch x); "é"': '$(touch-x);-"é"',
    };
    for (const [version, part] of Object.entries(cleaned)) {
      assert.equal(cutBranch(version), `release-cut/${part}`);
      assert.equal(refNameProblem(cutBranch(version)), null, version);
    }
    for (const bad of ['', ' 1', '1\n2', '1\u00852', 'a'.repeat(257)]) assert.throws(() => cutBranch(bad), JSON.stringify(bad));
  });

  it('cuts a long version git takes, and blames the real cause when it does not', () => {
    const version = `1.0.1+${'a'.repeat(190)}`;
    assert.equal(cutBranch(version), `release-cut/${version}`);
    assert.equal(cutBranch(version).length, 208);
    const tooLong = `1.0.1+${'a'.repeat(250)}`;
    assert.throws(() => cutBranch(tooLong), /at most 250 bytes/);
    assert.doesNotMatch(cutBranchProblem(tooLong) ?? '', /ending in "\.lock"/);
  });
});

describe('backportCommits', () => {
  it('cherry-picks a merge commit against its first parent', () => {
    assert.deepEqual(backportCommits({ method: 'merge', mergeSha: sha(1) }), { ok: true, value: { commits: [sha(1)], mainline: 1 } });
  });

  it('cherry-picks the one commit of a squash', () => {
    assert.deepEqual(backportCommits({ method: 'squash', mergeSha: sha(2) }), { ok: true, value: { commits: [sha(2)], mainline: null } });
  });

  it('cherry-picks the rebased commits that end at the merge, oldest first', () => {
    const baseHistory = [commit(10), commit(9), commit(8), commit(7, 2)];
    assert.deepEqual(backportCommits({ method: 'rebase', mergeSha: sha(10), commitCount: 3, baseHistory }), { ok: true, value: { commits: [sha(8), sha(9), sha(10)], mainline: null } });
  });

  it('cherry-picks a fast-forward request\'s own commits, which ended on the base unchanged', () => {
    const requestCommits = [commit(4), commit(5), commit(6)];
    assert.deepEqual(backportCommits({ method: 'fast-forward', mergeSha: sha(6), requestCommits }), { ok: true, value: { commits: [sha(4), sha(5), sha(6)], mainline: null } });
  });

  it('refuses a shape it cannot read, saying why', () => {
    const refused = (shape: unknown, pattern: RegExp) => {
      const r = backportCommits(shape as Parameters<typeof backportCommits>[0]);
      assert.ok(!r.ok, JSON.stringify(shape));
      assert.match(r.reason, pattern);
    };
    refused({ method: 'merge', mergeSha: '' }, /merge commit/);
    refused({ method: 'merge', mergeSha: 'HEAD~1' }, /merge commit/);
    refused({ method: 'octopus', mergeSha: sha(1) }, /how the request was merged/);
    refused({ method: 'rebase', mergeSha: sha(10), commitCount: 3, baseHistory: [commit(10), commit(9)] }, /history/);
    refused({ method: 'rebase', mergeSha: sha(10), commitCount: 1, baseHistory: [commit(9)] }, /does not start/);
    refused({ method: 'rebase', mergeSha: sha(10), commitCount: 0, baseHistory: [commit(10)] }, /commit count/);
    refused({ method: 'fast-forward', mergeSha: sha(6), requestCommits: [] }, /no commits/);
    refused({ method: 'fast-forward', mergeSha: sha(6), requestCommits: [commit(4), commit(5)] }, /do not end/);
    refused({ method: 'fast-forward', mergeSha: sha(6), requestCommits: [commit(4), { sha: 'x', parents: 1 }, commit(6)] }, /not a commit/);
    refused({ method: 'fast-forward', mergeSha: sha(6), requestCommits: [commit(6), commit(6)] }, /twice/);
  });

  it('refuses a fast-forward or rebase whose commits include a merge, which git cannot pick without a mainline', () => {
    const ff = backportCommits({ method: 'fast-forward', mergeSha: sha(6), requestCommits: [commit(4), commit(5, 2), commit(6)] });
    assert.ok(!ff.ok);
    assert.match(ff.reason, /merge commit/);
    assert.match(ff.reason, /by hand/);
    const rebase = backportCommits({ method: 'rebase', mergeSha: sha(10), commitCount: 2, baseHistory: [commit(10), commit(9, 2)] });
    assert.ok(!rebase.ok);
    assert.match(rebase.reason, /merge commit/);
  });

  it('refuses a missing commit entry before the tip, on the fast-forward and rebase paths, without throwing', () => {
    const tip = commit(6);
    for (const missing of [null, undefined, 'x', 7, [], {}, { sha: sha(5) }, { parents: 1 }]) {
      const ff = backportCommits({ method: 'fast-forward', mergeSha: tip.sha, requestCommits: [missing, tip] as never });
      assert.ok(!ff.ok, JSON.stringify(missing));
      assert.match(ff.reason, /commit/);
      // Rebase history is newest first, so the missing entry sits after the tip and is picked before it.
      const rebase = backportCommits({ method: 'rebase', mergeSha: tip.sha, commitCount: 2, baseHistory: [tip, missing] as never });
      assert.ok(!rebase.ok, JSON.stringify(missing));
      assert.match(rebase.reason, /commit/);
    }
  });

  it('refuses a commit id that is not text, even one JSON cannot write, without throwing', () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    for (const id of [1n, circular, 7, Symbol('x')]) {
      const r = backportCommits({ method: 'fast-forward', mergeSha: sha(6), requestCommits: [{ sha: id, parents: 1 }, commit(6)] as never });
      assert.ok(!r.ok);
      assert.match(r.reason, /not a commit id/);
    }
  });

  it('refuses commit lists that are not lists, without throwing', () => {
    for (const list of [undefined, null, 'abc', {}]) {
      const ff = backportCommits({ method: 'fast-forward', mergeSha: sha(6), requestCommits: list as never });
      assert.ok(!ff.ok);
      const rebase = backportCommits({ method: 'rebase', mergeSha: sha(6), commitCount: 1, baseHistory: list as never });
      assert.ok(!rebase.ok);
    }
  });

  it('refuses a commit without its parent count', () => {
    const r = backportCommits({ method: 'fast-forward', mergeSha: sha(6), requestCommits: [{ sha: sha(6) }] as never });
    assert.ok(!r.ok);
    assert.match(r.reason, /parents/);
  });

  it('refuses more commits than a backport carries, telling the person what to do', () => {
    const requestCommits = Array.from({ length: BACKPORT_COMMITS_MAX + 1 }, (_, i) => commit(i + 100));
    const r = backportCommits({ method: 'fast-forward', mergeSha: requestCommits.at(-1)!.sha, requestCommits });
    assert.ok(!r.ok);
    assert.match(r.reason, new RegExp(`${BACKPORT_COMMITS_MAX}`));
    assert.match(r.reason, /by hand/);
  });

  it('never hands back the caller\'s array', () => {
    const requestCommits = [commit(4)];
    const r = backportCommits({ method: 'fast-forward', mergeSha: sha(4), requestCommits });
    assert.ok(r.ok);
    assert.notEqual(r.value.commits as unknown, requestCommits);
  });
});
