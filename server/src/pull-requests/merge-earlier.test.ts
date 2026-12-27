// A session's earlier request merges though its checkout moved on to another branch; a request that is not the session's
// does not. A real repository on real branches, with GitHub's answers given.
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutopilotRecord } from '@kestrel/agent-contract/reviews';
import { commitIsHere } from '../git.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import { Workspace } from '../workspace.ts';
import type { CommandRunner } from './types.ts';

const gh = vi.hoisted(() => ({ run: null as unknown as CommandRunner }));
vi.mock('./github.ts', async (original) => ({ ...(await original<typeof import('./github.ts')>()), execRunner: ((command, args, options) => gh.run(command, args, options)) as CommandRunner }));
const { mergeContextOf, mergePRRoute, mergeWhenGreen } = await import('./merge-api.ts');

const store = { due: vi.fn() } as never;

async function world() {
  const cwd = mkdtempSync(join(tmpdir(), 'kestrel-merge-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', 'https://github.com/Owner/repo.git');
  git('commit', '-q', '--allow-empty', '-m', 'base');
  git('checkout', '-q', '-b', 'feat/a');
  git('commit', '-q', '--allow-empty', '-m', 'a');
  const a = git('rev-parse', 'HEAD');
  git('checkout', '-q', '-b', 'feat/b', 'main');
  const workspace = new Workspace(memoryPersistence());
  await workspace.addProject({ id: 'p', name: 'P', path: cwd, isGit: true });
  const session = await workspace.addSession({ title: 'S', agent: 'claude', startedIn: 'p', branch: 'feat/b', worktreePath: cwd } as Parameters<Workspace['addSession']>[0]);
  await workspace.recordRequests(session.id, [
    { host: 'github', number: 10, url: 'https://github.com/owner/repo/pull/10', branch: 'feat/a' },
    { host: 'github', number: 12, url: 'https://github.com/owner/repo/pull/12', branch: 'feat/b' },
    { host: 'github', number: 13, url: 'https://github.com/other/repo/pull/13', branch: 'feat/c' },
  ]);
  await workspace.setAutopilot(session.id, { runId: 'run', number: 10, merge: true, watch: false, watchMinutes: 60, roundMinutes: 60, rounds: 0, maxRounds: 3, handled: [] } as AutopilotRecord);
  return { cwd, git, a, workspace, id: session.id };
}

/** The host: the requests by number, and the merges asked of it. */
function host(requests: Record<number, { branch: string; sha: string; state?: string }>) {
  const merges: string[] = [];
  gh.run = async (_command, args) => {
    const put = args.find((arg) => /\/pulls\/\d+\/merge$/.test(arg));
    if (put) { merges.push([put, ...args.filter((arg) => arg.startsWith('sha='))].join(' ')); return { stdout: '{"merged":true}' }; }
    if (args[0] !== 'pr') return { stdout: '{"allow_squash_merge":true}' };
    const number = Number(args[2]);
    const { branch, sha, state = 'OPEN' } = requests[number]!;
    return { stdout: JSON.stringify({ number, state, headRefName: branch, baseRefName: 'main', headRefOid: sha, mergeStateStatus: 'CLEAN', mergeable: 'MERGEABLE', url: `https://github.com/owner/repo/pull/${number}` }) };
  };
  return merges;
}

describe('merging a session’s earlier request', () => {
  beforeEach(() => vi.clearAllMocks());

  it('merges it at the checked commit from the card and by Autopilot, though another branch is checked out', async () => {
    const { workspace, id, a } = await world();
    const merges = host({ 10: { branch: 'feat/a', sha: a } });
    const answer = await mergePRRoute(['api', 'sessions', id, 'pr-merge'], 'POST', async () => ({ number: 10, sha: a, base: 'main', method: 'squash' }), workspace, false, store);
    expect(answer).toEqual({ status: 200, body: { merged: true } });
    await mergeWhenGreen(workspace, store, id, 10, a, 'run');
    expect(merges).toEqual(Array(2).fill(`repos/Owner/repo/pulls/10/merge sha=${a}`));
    expect((await mergeContextOf(workspace, id, 12))!.ctx.branch).toBe('feat/b');
  });

  it('refuses one that is not the session’s, one of another repository, and one whose branch is another than was linked', async () => {
    const { workspace, id, a } = await world();
    const merges = host({ 10: { branch: 'feat/x', sha: a }, 13: { branch: 'feat/c', sha: a }, 99: { branch: 'theirs', sha: a } });
    for (const number of [10, 13, 99]) await expect(mergeWhenGreen(workspace, store, id, number, a, 'run')).rejects.toThrow('not from this session’s');
    expect(merges).toEqual([]);
  });

  it('merges nothing twice, and nothing but the commit that was checked', async () => {
    const { workspace, id, a } = await world();
    const merged = host({ 10: { branch: 'feat/a', sha: a, state: 'MERGED' } });
    expect(await mergeWhenGreen(workspace, store, id, 10, a, 'run')).toBe(false);
    expect(merged).toEqual([]);
    const moved = host({ 10: { branch: 'feat/a', sha: 'f'.repeat(40) } });
    expect(await mergeWhenGreen(workspace, store, id, 10, a, 'run')).toBe(false);
    expect(moved).toEqual([]);
  });

  it('sends no merge when the user takes the permission back while the host is read, though Autopilot stays on', async () => {
    const { workspace, id, a } = await world();
    const merges = host({ 10: { branch: 'feat/a', sha: a } });
    let granted = true;
    const answer = gh.run;
    gh.run = async (...args) => {
      const said = await answer(...args);
      granted = false;
      return said;
    };
    expect(await mergeWhenGreen(workspace, store, id, 10, a, 'run', undefined, async () => granted)).toBe(false);
    expect(merges).toEqual([]);
    expect((await workspace.autopilot(id))?.merge).toBe(true);
    gh.run = answer;
    await mergeWhenGreen(workspace, store, id, 10, a, 'run', undefined, async () => true);
    expect(merges).toHaveLength(1);
  });

  it('knows the earlier branch’s commits as made here, and not somebody else’s', async () => {
    const { cwd, a, git } = await world();
    expect(await commitIsHere(cwd, a)).toBe(false);
    expect(await commitIsHere(cwd, a, 'feat/a')).toBe(true);
    const theirs = git('commit-tree', '-m', 'theirs', 'HEAD^{tree}');
    expect(await commitIsHere(cwd, theirs, 'feat/a')).toBe(false);
  });
});
