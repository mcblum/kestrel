// Keeps the PR store (pull-requests/store.ts) filled for every session in sight, so a window has
// every session's pull requests the moment it connects and never waits on gh or glab to show them.
//   - Every CHECK_MS, and soon after the workspace changes: each session in sight that is new to the
//     store, or changed since the last check (`updatedAt`), is looked up through `sessionLookup`. That
//     reads its branch and links, which is cheap, and asks the host only when they changed.
//   - A session whose turn just ended is asked about at once: a turn is where a pull request gets
//     opened ("Pushed and opened: ..."), and while none is linked the store asks only every three
//     minutes, so the Create button stayed up long after the agent had opened one.
//   - Sessions no longer in sight are forgotten, except an archived one the Pull requests list still shows
//     (`keptAfterArchive`, and a request linked): the list fills the store for it, and forgetting it here would have every window
//     that holds the list ask again, the list ask the host again, and so on every CHECK_MS.
//   - While some window is connected, the store asks again about the sessions whose time has come.
//     A session a window has open comes round every few seconds (WATCHED_POLL_MS), so its header keeps up.
//     A session Autopilot `kept` (a round opening a new request after a merge) is asked soon though merged.
import { sessionLookup, type DetailsSources } from './details-api.ts';
import { LOOKUP_CONCURRENCY, mapLimited } from './pull-request-list-api.ts';
import type { SessionState } from '@kestrel/agent-contract/model';
import { keptAfterArchive } from './shared/pull-request-list.ts';
import type { Workspace } from './workspace.ts';
import { Runner } from './background/runner.ts';

export const CHECK_MS = 5_000;
/** How soon after a workspace change the sessions are checked: changes come in bursts. */
export const CHANGE_DELAY_MS = 500;

export interface PullRequestSync {
  /** Check now (tests), and wait for it. */
  check(): Promise<void>;
  stop(): void;
}

export function syncPullRequests(workspace: Workspace, sources: DetailsSources, sample: boolean, watched: () => boolean, watching: (sessionId: string) => boolean = () => false, kept: (sessionId: string) => boolean = () => false, now: () => number = Date.now): PullRequestSync {
  const seen = new Map<string, { updatedAt: number; state: SessionState }>();

  const once = async () => {
    const state = await workspace.state();
    const inSight = new Set(state.sessions.map((s) => s.id));
    // What the list can use, the store keeps: an archived session it still shows (`keptAfterArchive`) that
    // has a request linked. One with none is forgotten, so its repository is not asked about for a week.
    const gone = sources.store.ids().filter((id) => !inSight.has(id));
    const recent = gone.length > 0 ? new Set(keptAfterArchive(state.archived.sessions, now()).map((s) => s.id)) : null;
    const candidates = gone.filter((id) => recent?.has(id));
    const linked = candidates.length > 0 ? new Set((await workspace.allRequestLinks()).map((row) => row.sessionId)) : null;
    for (const id of gone) if (!linked?.has(id) || !recent?.has(id)) sources.store.forget(id);
    for (const id of seen.keys()) if (!inSight.has(id)) seen.delete(id);
    // The state as well as the time: two changes in one millisecond carry the same `updatedAt`.
    const changed = state.sessions.filter((s) => seen.get(s.id)?.updatedAt !== s.updatedAt || seen.get(s.id)?.state !== s.state);
    await mapLimited(changed, LOOKUP_CONCURRENCY, async (session) => {
      const turnEnded = seen.get(session.id)?.state === 'running' && session.state !== 'running';
      await sessionLookup(state, session, workspace, sources, turnEnded, sample).catch(() => undefined);
      seen.set(session.id, { updatedAt: session.updatedAt, state: session.state });
    });
    if (watched()) await sources.store.tick(watching, kept);
  };

  // One check at a time; one asked for during one runs after it.
  const runner = new Runner({
    name: 'pull-request-sync', answer: 'under-way',
    failure: 'could not check pull requests',
    pass: once,
    onError: (error) => console.error('[kestrel] could not check pull requests', error),
    registry: workspace.background,
  });
  const check = (): Promise<void> => runner.run();

  const unsubscribe = workspace.onChange(() => runner.later(CHANGE_DELAY_MS));
  const timer = setInterval(() => void check(), CHECK_MS);
  void check();

  return {
    check,
    stop: () => {
      clearInterval(timer);
      unsubscribe();
      void runner.close();
    },
  };
}
