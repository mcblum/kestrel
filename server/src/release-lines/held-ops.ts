// Release lines on a project any computer of the account holds (Matt, 2026-12-20: "one account, one view"): reading its
// lines, a backport, a cut and a new line are carried out by the computer that holds the project's checkout, through the
// funnel (@kestrel/held), with the same functions whichever computer asked. The funnel finds the holder by the project
// kind (projects/held-ops.ts registers how). A project kept off Kestrel Connect is refused to every other device, by
// whichever name it was asked. Every reply is rebuilt field by field before it is used (`read…`), here or from afar.
import { Refused } from '@kestrel/agent-contract/core';
import { readReleaseActivity, type ReleaseActivity, readBackportStarted, readCutStarted, readLineStarted, readReleaseLineViews, type BackportRequest, type BackportStarted, type CutRequest, type CutStarted, type LineStartRequest, type LineStarted, type ReleaseLineView } from '@kestrel/agent-contract/projects';
import type { HeldFunnel } from '@kestrel/held';
import { ownFor, type ProjectOpsDeps } from '../projects/held-ops.ts';
import type { ReleaseLines } from './service.ts';
import type { MergeTargets } from './targets.ts';

/**
 * How long each operation may take on the holder: a fetch and the reads; a fetch, the host, a session's worktree and a
 * cherry-pick (a conflict answers once Build's turn has begun, never after it); a cut's commit; a push.
 */
export const RELEASE_DEADLINES_MS = { read: 120_000, backport: 300_000, cut: 180_000, line: 120_000 } as const;

export interface ReleaseOpsDeps extends Pick<ProjectOpsDeps, 'workspace' | 'me' | 'keptOff'> {
  lines(): ReleaseLines | null;
  /** The backport targets of this computer's sessions' workflows (targets.ts); null while there are none here. */
  targets?(): MergeTargets | null;
}

const unavailable = 'Release lines are not available on this computer yet. Update Kestrel here and try again.';

export function registerReleaseOps(held: HeldFunnel, deps: ReleaseOpsDeps): void {
  const lines = (): ReleaseLines => {
    const service = deps.lines();
    if (!service) throw new Refused(unavailable);
    return service;
  };
  const own = async (projectId: string, from: string | null, doing: string): Promise<string> => (await ownFor(deps, projectId, from, doing)).id;
  held
    .handle('release.lines.read', async ({ projectId }, from) => lines().views(await own(projectId, from, 'read')))
    .handle('release.activity.read', async ({ projectId }, from) => lines().activity(await own(projectId, from, 'read')))
    .handle('release.backport.start', async (args, from) => lines().backport({ ...args, projectId: await own(args.projectId, from, 'backported') }, from))
    .handle('release.cut.start', async (args, from) => lines().cut({ ...args, projectId: await own(args.projectId, from, 'cut') }, from))
    .handle('session.backportTargets', async ({ sessionId, workflowId, lines: ticked }) => {
      const targets = deps.targets?.();
      if (!targets) throw new Refused(unavailable);
      return { targets: await targets.set(sessionId, workflowId, ticked) };
    })
    .handle('release.line.start', async (args, from) => lines().startLine({ ...args, projectId: await own(args.projectId, from, 'given a new line') }));
}

const checked = <T>(read: { ok: true; value: T } | { ok: false; reason: string }): T => {
  if (!read.ok) throw new Refused(read.reason);
  return read.value;
};

/** What routes, tools and cards call: the operation on whichever computer holds the project. */
export const releaseOps = (held: Pick<HeldFunnel, 'perform'>) => ({
  views: async (projectId: string): Promise<ReleaseLineView[]> => checked(readReleaseLineViews(await held.perform('release.lines.read', { projectId }, { timeoutMs: RELEASE_DEADLINES_MS.read }))),
  activity: async (projectId: string): Promise<ReleaseActivity> => checked(readReleaseActivity(await held.perform('release.activity.read', { projectId }, { timeoutMs: RELEASE_DEADLINES_MS.read }))),
  backport: async (req: BackportRequest): Promise<BackportStarted> => checked(readBackportStarted(await held.perform('release.backport.start', req, { timeoutMs: RELEASE_DEADLINES_MS.backport }))),
  cut: async (req: CutRequest): Promise<CutStarted> => checked(readCutStarted(await held.perform('release.cut.start', req, { timeoutMs: RELEASE_DEADLINES_MS.cut }))),
  targets: async (sessionId: string, workflowId: string, lines: string[]): Promise<unknown> => held.perform('session.backportTargets', { sessionId, workflowId, lines }),
  startLine: async (req: LineStartRequest): Promise<LineStarted> => checked(readLineStarted(await held.perform('release.line.start', req, { timeoutMs: RELEASE_DEADLINES_MS.line }))),
});
