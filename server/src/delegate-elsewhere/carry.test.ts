// The git half of delegating to another computer, against real repositories (worker-nodes.md section 11.1): what is
// read of the caller's worktree, the commit and push, and the check of a commit on the receiving computer.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { Refused } from '@kestrel/agent-contract/refused';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { carryOut, planFor, startAt } from './carry.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** A bare origin with `main`, a clone on a branch of its own, and a second clone (the other computer's). */
function repos() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-carry-')));
  const origin = join(root, 'origin.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  const clone = (name: string) => {
    const dir = join(root, name);
    git(root, 'clone', '-q', origin, dir);
    git(dir, 'config', 'user.email', 't@example.com');
    git(dir, 'config', 'user.name', 'T');
    git(dir, 'config', 'commit.gpgsign', 'false');
    return dir;
  };
  const here = clone('here');
  writeFileSync(join(here, 'a.txt'), 'one\n');
  git(here, 'add', '.');
  git(here, 'commit', '-q', '-m', 'first');
  git(here, 'push', '-q', 'origin', 'main');
  git(here, 'remote', 'set-head', 'origin', 'main');
  git(here, 'checkout', '-q', '-b', 'kestrel/work');
  return { origin, here, there: clone('there') };
}

const known = { sameProject: true, project: 'Shop', machine: 'Mac mini', keptOff: false, plainFolder: false };

describe('the caller\'s side', () => {
  it('plans a push of its own branch, with a commit when files are changed', async () => {
    const r = repos();
    expect(await planFor({ ...known, worktreePath: r.here })).toEqual({ kind: 'push', branch: 'kestrel/work', commit: false });
    writeFileSync(join(r.here, 'b.txt'), 'two\n');
    expect(await planFor({ ...known, worktreePath: r.here })).toEqual({ kind: 'push', branch: 'kestrel/work', commit: true });
  });

  it('refuses on the base branch, and while a merge is under way', async () => {
    const r = repos();
    git(r.here, 'checkout', '-q', 'main');
    expect(await planFor({ ...known, worktreePath: r.here })).toMatchObject({ kind: 'refused', reason: expect.stringMatching(/`main`, a base branch of Shop/) });
    git(r.here, 'checkout', '-q', 'kestrel/work');
    writeFileSync(join(r.here, 'a.txt'), 'mine\n');
    git(r.here, 'commit', '-qam', 'mine');
    git(r.here, 'checkout', '-q', '-b', 'other', 'main');
    writeFileSync(join(r.here, 'a.txt'), 'theirs\n');
    git(r.here, 'commit', '-qam', 'theirs');
    git(r.here, 'checkout', '-q', 'kestrel/work');
    try {
      git(r.here, 'merge', '-q', 'other');
    } catch {
      // A conflict: the merge is left under way.
    }
    expect(await planFor({ ...known, worktreePath: r.here })).toMatchObject({ kind: 'refused', reason: expect.stringMatching(/A merge is under way/) });
  });

  it('commits, pushes and reads the commit; the other computer finds it on that branch', async () => {
    const r = repos();
    writeFileSync(join(r.here, 'b.txt'), 'two\n');
    const from = await carryOut(r.here, { kind: 'push', branch: 'kestrel/work', commit: true }, 'Run the suite', 'Mac mini');
    expect(from).toEqual({ branch: 'kestrel/work', sha: git(r.origin, 'rev-parse', 'refs/heads/kestrel/work') });
    expect(git(r.here, 'status', '--porcelain')).toBe('');
    expect(await startAt(r.there, from, 'Mac mini')).toEqual({ head: from.sha, base: from.sha, baseRef: 'kestrel/work' });
  });

  it('is refused with git\'s words when the push is rejected, and nothing is forced', async () => {
    const r = repos();
    await carryOut(r.here, { kind: 'push', branch: 'kestrel/work', commit: false }, 'x', 'Mac mini');
    // Someone else moved the branch on origin.
    git(r.there, 'fetch', '-q', 'origin');
    git(r.there, 'checkout', '-q', '-b', 'kestrel/work', 'origin/kestrel/work');
    writeFileSync(join(r.there, 'c.txt'), 'theirs\n');
    git(r.there, 'add', '.');
    git(r.there, 'commit', '-qm', 'theirs');
    git(r.there, 'push', '-q', 'origin', 'kestrel/work');
    writeFileSync(join(r.here, 'd.txt'), 'mine\n');
    await expect(carryOut(r.here, { kind: 'push', branch: 'kestrel/work', commit: true }, 'x', 'Mac mini')).rejects.toThrow(Refused);
    await expect(carryOut(r.here, { kind: 'push', branch: 'kestrel/work', commit: false }, 'x', 'Mac mini')).rejects.toThrow(/Could not push `kestrel\/work` to `origin` for Mac mini/);
  });

  it('refuses a commit that is not on the branch there, and a branch origin does not have', async () => {
    const r = repos();
    await expect(startAt(r.there, { branch: 'main', sha: 'c'.repeat(40) }, 'Mac mini')).rejects.toThrow('ccccccc is not on `main` on `origin` as Mac mini fetched it');
    await expect(startAt(r.there, { branch: 'nowhere', sha: 'c'.repeat(40) }, 'Mac mini')).rejects.toThrow(/Mac mini could not fetch `nowhere` from `origin`/);
  });
});
