// `session.branch` on the computer asked: it reads and pushes only a branch the session made itself.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { Session, WorkspaceState } from '@kestrel/agent-contract/core';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { asBranchState, branchStateHere } from './branch-state.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=T', ...args], { cwd, encoding: 'utf8' }).trim();
function shop() {
  const root = mkdtempSync(join(tmpdir(), 'kestrel-branch-'));
  const [origin, repo, tree] = ['origin.git', 'repo', 'tree'].map((n) => join(root, n)) as [string, string, string];
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  git(root, 'clone', '-q', origin, repo);
  git(repo, 'checkout', '-q', '-B', 'main');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'first');
  git(repo, 'push', '-q', 'origin', 'main');
  git(repo, 'worktree', 'add', '-q', '-b', 'work', tree, 'main');
  writeFileSync(join(tree, 'a.txt'), 'a');
  git(tree, 'add', '.');
  git(tree, 'commit', '-q', '-m', 'feat: a');
  const session = { id: 's1', title: 'Work', branch: 'work', worktreePath: tree, worktreeDiscarded: false, startedIn: 'p1' } as Session;
  const push = (over: Partial<Session>, others: Session[] = []) => branchStateHere({ state: async () => ({ sessions: [{ ...session, ...over }, ...others], archived: { sessions: [] }, projects: [{ id: 'p1', folders: [{ id: 'f1', path: repo, isDefault: true }] }] }) as unknown as WorkspaceState }, { of: async () => ({ baseBranch: 'main', remote: 'origin' }) as never }, 's1', true);
  return { session, repo, tree, push, pushed: () => git(origin, 'branch', '--list', 'work') !== '' };
}

it('goes by the folder a session worked in, not by the others of its project', async () => {
  const folders = [{ id: 'f1', path: '/x', isGit: true }, { id: 'f2', path: '/y', isGit: false }];
  const asked = (folderId: string) => branchStateHere({ state: async () => ({ sessions: [{ id: 's1', title: 'Work', branch: null, worktreePath: null, worktreeDiscarded: false, startedIn: 'p1', folderId }], archived: { sessions: [] }, projects: [{ id: 'p1', folders }] }) as unknown as WorkspaceState }, { of: async () => ({}) as never }, 's1', false);
  await expect(asked('f2')).resolves.toEqual({ plain: true });
  await expect(asked('f1')).rejects.toThrow(/no branch of its own/);
});

it('names the folder with git it worked in, and none once that has no git', async () => {
  const [origin, repo] = ['bare', 'repo'].map((name) => realpathSync(mkdtempSync(join(tmpdir(), `kestrel-branch-${name}-`)))) as [string, string];
  git(origin, 'init', '-q', '--bare', '-b', 'main');
  git(repo, 'init', '-q', '-b', 'work');
  git(repo, 'config', 'user.email', 't@example.com');
  git(repo, 'config', 'user.name', 'T');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'first');
  git(repo, 'branch', 'main');
  const asked = (isGit: boolean) => branchStateHere({ state: async () => ({ sessions: [{ id: 's1', title: 'Work', branch: 'work', worktreePath: repo, worktreeDiscarded: false, startedIn: 'p1', folderId: 'f1' }], archived: { sessions: [] }, projects: [{ id: 'p1', folders: [{ id: 'f0', path: '/elsewhere', isGit: false, isDefault: true }, { id: 'f1', path: repo, isGit }] }] }) as unknown as WorkspaceState }, { of: async () => ({ baseBranch: 'main', remote: 'origin' }) as never }, 's1', false);
  expect(asBranchState(await asked(true))).toMatchObject({ branch: 'work', folder: 'f1' });
  expect(asBranchState(await asked(false))).not.toHaveProperty('folder');
});

it('pushes a session’s own branch, also once its worktree was cleaned up', async () => {
  const [there, gone] = [shop(), shop()];
  await expect(there.push({})).resolves.toMatchObject({ branch: 'work', changed: true });
  await expect(gone.push({ worktreePath: null, worktreeDiscarded: true })).resolves.toMatchObject({ branch: 'work' });
  expect([there.pushed(), gone.pushed()]).toEqual([true, true]);
});

it.each<[string, Partial<Session>, boolean]>([
  ['a review of somebody else’s request', { review: {} as never }, false],
  ['a sidebar', { aside: {} as never }, false],
  ['a guest', { hostId: 'host' }, false],
  ['a session that never had a worktree', { worktreePath: null }, false],
  ['a session whose branch another one works on', { worktreePath: null, worktreeDiscarded: true }, true],
])('pushes nothing for %s', async (_who, over, isShared) => {
  const s = shop();
  await expect(s.push(over, isShared ? [{ ...s.session, id: 's2' }] : [])).rejects.toThrow(/of its own/);
  expect(s.pushed()).toBe(false);
});

it('pushes nothing of a branch cut from work that is not on the base, by the commits’ names, until it is rebased away from it', async () => {
  const s = shop();
  git(s.repo, 'checkout', '-q', '-b', 'other');
  git(s.repo, 'commit', '-q', '--allow-empty', '-m', 'wip: something else');
  git(s.tree, 'reset', '-q', '--hard', 'other');
  git(s.repo, 'config', 'branch.work.kestrelbase', git(s.repo, 'rev-parse', 'other'));
  git(s.tree, 'commit', '-q', '--allow-empty', '-m', 'feat: a');
  await expect(s.push({})).rejects.toThrow(/started from work that is not on main: \w+ wip: something else\. Rebase work onto main/);
  // Read the same where its worktree is gone.
  await expect(s.push({ worktreePath: null, worktreeDiscarded: true })).rejects.toThrow(/wip: something else/);
  expect(s.pushed()).toBe(false);
  git(s.tree, 'rebase', '-q', '--onto', 'main', 'other');
  await expect(s.push({})).resolves.toMatchObject({ changed: true, subjects: ['feat: a'] });
  expect(s.pushed()).toBe(true);
});

it('never takes the local base branch for the base where there is a remote, whether or not it was fetched before', async () => {
  const s = shop();
  git(s.repo, 'commit', '-q', '--allow-empty', '-m', 'private, on main');
  git(s.repo, 'config', 'branch.work.kestrelbase', git(s.repo, 'rev-parse', 'main'));
  git(s.tree, 'rebase', '-q', 'main');
  const forget = () => git(s.repo, 'update-ref', '-d', 'refs/remotes/origin/main');
  forget();
  await expect(s.push({})).rejects.toThrow(/not on main: \w+ private, on main/);
  forget();
  const url = git(s.repo, 'remote', 'get-url', 'origin');
  git(s.repo, 'remote', 'set-url', 'origin', join(tmpdir(), 'kestrel-nowhere.git'));
  await expect(s.push({})).rejects.toThrow(/may hold commits that were never pushed/);
  git(s.repo, 'remote', 'set-url', 'origin', url);
  expect(s.pushed()).toBe(false);
});
