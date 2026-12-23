// The release-lines routes (release-lines/api.ts): settings read and written here with the library's reasons, every
// repository operation handed to the funnel's operations, a late holder as unknown (504), never as a refusal.
import { describe, expect, it } from 'vitest';
import { NotAnswered } from '@kestrel/held';
import { Refused } from '@kestrel/agent-contract/core';
import { memorySettings } from '../suggestions/prefs.ts';
import { releaseLinesRoute } from './api.ts';
import { ReleaseLineSettings } from './config-store.ts';
import type { releaseOps } from './held-ops.ts';

const SCOPE = 'account|github.com/acme/shop';
const settings = () => new ReleaseLineSettings({ settings: memorySettings(), names: async () => ({ scopeOf: (id) => (id === 'p1' ? SCOPE : null), idsOf: () => ['p1'] }) });
const config = { enabled: true, branchPattern: 'release/{major}.{minor}', developBranch: '', version: { from: 'file', path: 'package.json', field: 'version' }, prerelease: '', notes: null };

function route(ops: Partial<ReturnType<typeof releaseOps>> = {}, s = settings()) {
  return (method: string, what: string, body: Record<string, unknown> = {}, query = '') => releaseLinesRoute(['api', 'release-lines', what], method, new URLSearchParams(query), async () => body, { settings: s, ops: ops as ReturnType<typeof releaseOps> });
}

describe('releaseLinesRoute', () => {
  it('reads and writes a project\'s settings, refusing with the library\'s reason', async () => {
    const r = route();
    expect(await r('GET', 'config', {}, 'project=p1')).toEqual({ status: 200, body: { config: null } });
    expect(await r('PUT', 'config', { projectId: 'p1', config })).toEqual({ status: 200, body: { config } });
    expect(await r('PUT', 'config', { projectId: 'p1', config: { ...config, branchPattern: 'release/{patch}' } })).toEqual({ status: 400, body: { error: expect.stringMatching(/\{patch\}/) } });
    expect(await r('GET', 'config', {}, 'project=p1')).toEqual({ status: 200, body: { config } });
    expect(await r('DELETE', 'config', {}, 'project=p1')).toEqual({ status: 200, body: { config: null } });
  });

  it('checks a request\'s arguments before the funnel, and hands it the checked ones', async () => {
    const asked: unknown[] = [];
    const r = route({ backport: async (req) => { asked.push(req); return { key: 'k', sessionId: 's', branch: 'b', state: 'opening', request: null, existing: false }; } });
    expect((await r('POST', 'backport', { projectId: 'p1', request: { host: 'gitlab', number: 0 }, line: 'release/1.0' }))!.status).toBe(400);
    expect(asked).toEqual([]);
    expect((await r('POST', 'backport', { projectId: 'p1', request: { host: 'gitlab', number: 4 }, line: 'release/1.0' }))!.status).toBe(200);
    expect(asked).toEqual([{ projectId: 'p1', request: { host: 'gitlab', number: 4 }, line: 'release/1.0', bump: 'none' }]);
  });

  it('says a holder that did not answer is unknown, and a refusal is a refusal', async () => {
    expect(await route({ views: async () => { throw new NotAnswered('Mac mini did not answer in time.', true); } })('GET', 'views', {}, 'project=p1')).toEqual({ status: 504, body: { error: 'Mac mini did not answer in time.', unknown: true } });
    expect(await route({ views: async () => { throw new Refused('This project has no release lines.'); } })('GET', 'views', {}, 'project=p1')).toEqual({ status: 400, body: { error: 'This project has no release lines.' } });
  });

  it('answers only its own paths', async () => {
    expect(await releaseLinesRoute(['api', 'git-defaults'], 'GET', new URLSearchParams(), async () => ({}), { settings: settings(), ops: {} as never })).toBeNull();
  });
});
