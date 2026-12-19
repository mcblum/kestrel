// The sync fills the PR store for every session in sight, asks the host again only for sessions that
// changed (or whose time has come), and forgets sessions that left. Sample data: never gh or glab.
import { worktreeOwnerId } from './shared/working-tree.ts';
import { afterEach, describe, expect, it } from 'vitest';
import { PullRequestStore } from './pull-requests/store.ts';
import { DEFAULT_AUTOPILOT_PREFS, newRecord } from '@kestrel/agent-contract/shared/autopilot';
import { CHANGING_POLL_MS } from './shared/pull-request-poll.ts';
import { detailsSources } from './details-api.ts';
import { memoryPersistence } from './persistence/memory.ts';
import { workspaceRequests } from './pull-request-list-api.ts';
import { syncPullRequests, type PullRequestSync } from './pull-request-sync.ts';
import { seedFakeWorkspace } from './seed.ts';
import { Workspace } from './workspace.ts';

let sync: PullRequestSync | null = null;
afterEach(() => sync?.stop());

async function world(backgroundClock?: () => number) {
  const workspace = new Workspace(memoryPersistence());
  await seedFakeWorkspace(workspace);
  const sources = detailsSources(true);
  if (backgroundClock) sources.store = new PullRequestStore(backgroundClock);
  let asked = 0;
  const pullRequestsFor = sources.pullRequests.pullRequestsFor;
  const linkedRequests = sources.pullRequests.linkedRequests;
  sources.pullRequests = { ...sources.pullRequests, pullRequestsFor: (repo, branch) => (asked++, pullRequestsFor(repo, branch)), linkedRequests: (repo, links) => (asked++, linkedRequests(repo, links)) };
  sync = syncPullRequests(workspace, sources, true, () => !!backgroundClock);
  await sync.check();
  return { workspace, sources, sync, asked: () => asked };
}

/** A finished session of its own worktree with a request linked: one the list shows for a week after it is archived. */
async function archivable(workspace: Workspace, sources: ReturnType<typeof detailsSources>) {
  const links = new Set((await workspace.allRequestLinks()).map((row) => row.sessionId));
  return (await workspace.state()).sessions.find((s) => s.state === 'done' && links.has(s.id) && worktreeOwnerId(s) === s.id && sources.store.peek(s.id)?.state === 'ready')!;
}

describe('syncPullRequests', () => {
  it('holds every session in sight before any window asks, a guest’s under its host', async () => {
    const { workspace, sources } = await world();
    const ids = [...new Set((await workspace.state()).sessions.map(worktreeOwnerId))].sort();
    expect(Object.keys(sources.store.all()).sort()).toEqual(ids);
  });

  it('Autopilot does not accelerate background host queries', async () => {
    let now = 0;
    const { workspace, sync, asked } = await world(() => now);
    const link = (await workspace.allRequestLinks()).find(row => row.state === 'open')!;
    await workspace.setAutopilot(link.sessionId, newRecord(link.number, { merge: true, watch: false }, DEFAULT_AUTOPILOT_PREFS));
    const before = asked();
    now += CHANGING_POLL_MS - 1;
    await sync.check();
    expect(asked()).toBe(before);
  });

  it('does not ask the host again when nothing changed', async () => {
    const { sync, asked } = await world();
    const before = asked();
    await sync.check();
    expect(asked()).toBe(before);
  });

  it('asks the host at once about a session whose turn just ended, and not while it runs', async () => {
    const { workspace, sources, sync, asked } = await world();
    // One the host is asked about: a session with no branch or repository is answered without it.
    const session = (await workspace.state()).sessions.find((s) => s.state !== 'running' && sources.store.peek(s.id)?.state === 'ready')!;
    await workspace.setState(session.id, 'running');
    await sync.check();
    const whileRunning = asked();
    await workspace.setState(session.id, 'done');
    await sync.check();
    const afterTurn = asked();
    expect(afterTurn).toBeGreaterThan(whileRunning);
    await sync.check();
    expect(asked()).toBe(afterTurn);
  });

  it('forgets a session that is gone', async () => {
    const { workspace, sources, sync } = await world();
    const id = (await workspace.state()).sessions[0]!.id;
    await workspace.deleteSession(id);
    await sync.check();
    expect(sources.store.all()[id]).toBeUndefined();
  });

  it('keeps an archived session the Pull requests list still shows, so a window holding the list is not told to ask again and the host is not asked again', async () => {
    const { workspace, sources, sync, asked } = await world();
    const session = await archivable(workspace, sources);
    await workspace.setArchived('session', session.id, true, { only: [] });
    await sync.check();
    // The list fills the store for the archived session it still shows.
    await workspaceRequests(workspace, sources, false, true);
    expect(sources.store.peek(session.id)).toBeDefined();
    const before = asked();
    const pushed: (string | null)[] = [];
    sources.store.onChange((id, value) => pushed.push(value === null ? id : null));

    await sync.check();
    await workspaceRequests(workspace, sources, false, true);
    await sync.check();

    expect(pushed).toEqual([]);
    expect(sources.store.peek(session.id)).toBeDefined();
    expect(asked()).toBe(before);
  });

  it('forgets an archived session once the list no longer shows it', async () => {
    const workspace = new Workspace(memoryPersistence());
    await seedFakeWorkspace(workspace);
    const sources = detailsSources(true);
    let now = Date.now();
    sync = syncPullRequests(workspace, sources, true, () => false, () => false, () => false, () => now);
    await sync.check();
    const session = await archivable(workspace, sources);
    await workspace.setArchived('session', session.id, true, { only: [] });
    await sync.check();
    expect(sources.store.peek(session.id)).toBeDefined();

    now += 8 * 24 * 60 * 60 * 1000;
    await sync.check();

    expect(sources.store.peek(session.id)).toBeUndefined();
  });

  it('forgets an archived session with no request linked at once, so its repository is not asked about again', async () => {
    const { workspace, sources, sync } = await world();
    const links = new Set((await workspace.allRequestLinks()).map((row) => row.sessionId));
    const session = (await workspace.state()).sessions.find((s) => s.state === 'done' && !links.has(s.id) && worktreeOwnerId(s) === s.id && sources.store.peek(s.id) !== undefined)!;
    expect(session).toBeDefined();

    await workspace.setArchived('session', session.id, true, { only: [] });
    await sync.check();
    await workspaceRequests(workspace, sources, false, true);
    await sync.check();

    expect(sources.store.ids()).not.toContain(session.id);
  });
});
