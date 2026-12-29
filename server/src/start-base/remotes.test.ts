// Work that must hold nothing but the base, when git cannot say whether the repository has a remote: that is never taken for
// having none, where the local base branch would do, unpushed commits and all.
import { execFileSync } from 'node:child_process';
import { beforeEach, expect, it, vi } from 'vitest';
import { makeRepoWithOrigin, makeRepo } from '../test-repo.ts';

const broken = vi.hoisted(() => ({ remote: false }));
vi.mock('../repository/git-run.ts', async (original) => {
  const real = await original<typeof import('../repository/git-run.ts')>();
  const git: typeof real.git = async (cwd, args, options) => {
    if (!broken.remote || args[0] !== 'remote') return real.git(cwd, args, options);
    // As the real one does for a git that could not be run.
    if (options?.allowFail) return '';
    throw new Error('spawn git EAGAIN');
  };
  return { ...real, git };
});
const { BaseRefresh } = await import('../base-refresh.ts');
const { freshBase } = await import('../followups/branch-state.ts');

const MAIN = { baseBranch: 'main', remote: 'origin' };
const offline = new BaseRefresh({ enabled: async () => false });
beforeEach(() => { broken.remote = false; });

it.each([['with a remote', () => makeRepoWithOrigin('shop')], ['with none', makeRepo]])('refuses a start from the base and the check of a branch when the remotes cannot be listed (%s)', async (_name, make) => {
  const repo = make();
  broken.remote = true;
  await expect(offline.startOnBase(repo, MAIN)).rejects.toThrow('EAGAIN');
  await expect(freshBase(repo, MAIN)).rejects.toThrow('EAGAIN');
});

it('takes the local base branch once git says there is no remote', async () => {
  const repo = makeRepo();
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
  expect((await offline.startOnBase(repo, MAIN)).start.head).toBe(head);
  expect(await freshBase(repo, MAIN)).toMatchObject({ tip: head, problem: null });
});
