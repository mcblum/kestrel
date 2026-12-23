// The widened push guard (release-lines-plan.md, B.4 step 5): with release lines on, Kestrel never pushes a line
// branch, any branch the pattern matches, or the develop branch, from any path that opens a request; a project without
// release lines is unchanged.
import { describe, expect, it } from 'vitest';
import type { ReleaseLineConfig } from '@kestrel/agent-contract/projects';
import { publishPR } from '../pull-requests/create.ts';
import type { CommandRunner } from '../pull-requests/types.ts';
import { releasePushGuard } from './push-guard.ts';

const config: ReleaseLineConfig = { enabled: true, branchPattern: 'stable-{major}-{minor}', developBranch: '', version: { from: 'file', path: 'version.json', field: 'v' }, prerelease: '', notes: null };

function guard(over: { config?: ReleaseLineConfig | null; base?: string; hostDefault?: string | null } = {}) {
  return releasePushGuard({
    config: async (projectId) => (projectId === 'p1' ? (over.config === undefined ? config : over.config) : null),
    baseBranch: async () => over.base ?? '',
    hostDefault: async () => (over.hostDefault === undefined ? 'trunk' : over.hostDefault),
  });
}

describe('releasePushGuard', () => {
  it('refuses a line branch, a branch the pattern matches and the develop branch', async () => {
    const g = guard();
    expect(await g('p1', '/repo', 'stable-2-1')).toMatch(/release line/);
    expect(await g('p1', '/repo', 'stable-9-9')).toMatch(/release line/);
    expect(await g('p1', '/repo', 'trunk')).toMatch(/develop branch/);
  });

  it('takes the develop branch from the settings, else the project\'s base branch, else the host\'s default', async () => {
    expect(await guard({ config: { ...config, developBranch: 'next' } })('p1', '/repo', 'next')).toMatch(/develop/);
    expect(await guard({ base: 'dev' })('p1', '/repo', 'dev')).toMatch(/develop/);
    expect(await guard({ base: 'dev' })('p1', '/repo', 'trunk')).toBeNull();
  });

  it('lets a session\'s own branch go, and changes nothing without release lines', async () => {
    expect(await guard()('p1', '/repo', 'kestrel/backport/7-to-stable-2-1')).toBeNull();
    expect(await guard({ config: { ...config, enabled: false } })('p1', '/repo', 'stable-2-1')).toBeNull();
    expect(await guard()('p2', '/repo', 'stable-2-1')).toBeNull();
    expect(await guard()(null, '/repo', 'stable-2-1')).toBeNull();
  });
});

describe('publishPR with the guard', () => {
  it('refuses before anything is pushed', async () => {
    const calls: string[][] = [];
    const run: CommandRunner = async (bin, args) => { calls.push([bin, ...args]); return { stdout: '' }; };
    const g = guard();
    await expect(publishPR('/repo', 'stable-2-1', { title: 't', body: '', base: 'stable-2-1', draft: false }, { run, refusePush: (branch) => g('p1', '/repo', branch) })).rejects.toThrow(/release line/);
    expect(calls.some((c) => c[1] === 'push')).toBe(false);
  });

  it('pushes a branch the guard lets go', async () => {
    const calls: string[][] = [];
    const run: CommandRunner = async (bin, args) => { calls.push([bin, ...args]); return { stdout: args[0] === 'pr' && args[1] === 'create' ? 'https://github.com/o/r/pull/3' : args[0] === 'pr' ? '[]' : '' }; };
    const g = guard();
    expect(await publishPR('/repo', 'feat/x', { title: 't', body: '', base: 'stable-2-1', draft: false }, { run, refusePush: (branch) => g('p1', '/repo', branch) })).toEqual({ url: 'https://github.com/o/r/pull/3' });
    expect(calls.some((c) => c[1] === 'push')).toBe(true);
  });
});
