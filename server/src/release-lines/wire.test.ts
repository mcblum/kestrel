// The runtime adapter's request lookup (release-lines/wire.ts; review round 2, finding 2): with nothing in the PR store
// for a session (a restart, a session out of the watched set), a backport's or cut's request and its last-seen state
// come from the session's durable request links, never "opening" again; a fresh ask never falls back.
import { ProjectVersions } from './project-versions.ts';
import { describe, expect, it } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { Workspace } from '../workspace.ts';
import { releaseLinesHost, type ReleaseRuntime } from './wire.ts';
import { memorySettings } from '../suggestions/prefs.ts';
import { CUT_LEDGER_KEY, Cuts } from './cut.ts';

async function adapterWith(state: 'merged' | 'open') {
  const workspace = new Workspace(memoryPersistence());
  const session = await workspace.addSession({ agent: 'claude', title: 'Cut 1.0.1', state: 'done', note: '', worktreePath: null, branch: 'release-cut/1.0.1', startedIn: null, landedIn: null, groupId: null });
  await workspace.recordRequests(session.id, [{ host: 'github', number: 13, url: 'https://github.com/acme/shop/pull/13', branch: 'release-cut/1.0.1', state }]);
  const host = releaseLinesHost({ runtime: {} as ReleaseRuntime, workspace, me: () => null, scratchDir: '/nowhere', samples: () => null, requests: async () => undefined, isLine: async () => false });
  return { host, id: session.id, workspace };
}
const adapter = () => adapterWith('merged');

describe('requestOf with an empty PR store', () => {
  it('answers the request and the state a lookup last saw from the session\'s durable links', async () => {
    const { host, id } = await adapter();
    expect(await host.sessions.requestOf(id, 'release-cut/1.0.1', { saved: true })).toEqual({ url: 'https://github.com/acme/shop/pull/13', number: 13, open: false, state: 'merged' });
    expect(await host.sessions.requestOf(id, 'another-branch', { saved: true })).toBeNull();
  });

  it('never falls back for a fresh ask', async () => {
    const { host, id } = await adapter();
    expect(await host.sessions.requestOf(id, 'release-cut/1.0.1', { fresh: true })).toBeNull();
  });
});

describe('a cut guard with a stale saved link (review round 3, finding 9)', () => {
  it('is not blocked by a saved open state when the PR store holds nothing: the guard asks without the saved fallback', async () => {
    const { host, id, workspace } = await adapterWith('open');
    // What the guard asks (no `saved`): nothing held, so no request; the workflow is gone, so the claim goes.
    expect(await host.sessions.requestOf(id, 'release-cut/1.0.1')).toBeNull();
    const store = memorySettings();
    await store.putSetting(CUT_LEDGER_KEY, JSON.stringify({ 'p1|release/1.0': { sessionId: id, branch: 'release-cut/1.0.1', version: '1.0.1', state: 'opening' } }));
    const cuts = new Cuts({ config: async () => null, checkout: async () => ({ projectId: 'p1', path: '/nowhere' }), baseBranch: async () => '', host: async () => 'github', openCut: async () => null, prefix: async () => '', sessions: host.sessions, versions: new ProjectVersions('/nowhere'), store });
    await (cuts as unknown as { earlierCut(key: string, line: string): Promise<void> }).earlierCut('p1|release/1.0', 'release/1.0');
    expect(await cuts.list()).toEqual({});
    expect(workspace).toBeDefined();
  });
});

describe('a cut guard after its workflow opened a request the PR store has lost (review round 4, finding 9)', () => {
  it('lets the line reach the host\'s check rather than refusing as still opening', async () => {
    const { host, id, workspace } = await adapterWith('open');
    // The cut's PR workflow, done, with its request's number: as a server run keeps it.
    await workspace.setPRWorkflow(id, { choices: { order: 'skip', ci: false, merge: false, pipeline: false, complete: false }, existing: 'open', number: 13, host: 'github', canReview: false, index: 1, status: 'working', line: 'Workflow complete', branch: 'release-cut/1.0.1' }, null);
    expect(await host.sessions.requestOf(id, 'release-cut/1.0.1')).toBeNull();
    expect(await host.sessions.workflowEnded(id, 'release-cut/1.0.1')).toBeNull();
    expect(await host.sessions.workflowOpened!(id, 'release-cut/1.0.1')).toBe(true);
    const store = memorySettings();
    await store.putSetting(CUT_LEDGER_KEY, JSON.stringify({ 'p1|release/1.0': { sessionId: id, branch: 'release-cut/1.0.1', version: '1.0.1', state: 'opening' } }));
    const cuts = new Cuts({ config: async () => null, checkout: async () => ({ projectId: 'p1', path: '/nowhere' }), baseBranch: async () => '', host: async () => 'github', openCut: async () => null, prefix: async () => '', sessions: host.sessions, versions: new ProjectVersions('/nowhere'), store });
    await (cuts as unknown as { earlierCut(key: string, line: string): Promise<void> }).earlierCut('p1|release/1.0', 'release/1.0');
    expect(await cuts.list()).toEqual({});
  });

  it('still refuses while the workflow has yet to open its request', async () => {
    const { host, id, workspace } = await adapterWith('open');
    await workspace.setPRWorkflow(id, { choices: { order: 'skip', ci: false, merge: false, pipeline: false, complete: false }, form: { title: 'chore(release): 1.0.1', body: '', base: 'release/1.0', draft: false }, branch: 'release-cut/1.0.1', index: 0, status: 'working', line: 'Opening' }, null);
    const store = memorySettings();
    await store.putSetting(CUT_LEDGER_KEY, JSON.stringify({ 'p1|release/1.0': { sessionId: id, branch: 'release-cut/1.0.1', version: '1.0.1', state: 'opening' } }));
    const cuts = new Cuts({ config: async () => null, checkout: async () => ({ projectId: 'p1', path: '/nowhere' }), baseBranch: async () => '', host: async () => 'github', openCut: async () => null, prefix: async () => '', sessions: host.sessions, versions: new ProjectVersions('/nowhere'), store });
    await expect((cuts as unknown as { earlierCut(key: string, line: string): Promise<void> }).earlierCut('p1|release/1.0', 'release/1.0')).rejects.toThrow(/still opening/);
  });
});
