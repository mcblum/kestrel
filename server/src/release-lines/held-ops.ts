// Release lines on a project any computer of the account holds (Matt, 2026-12-20: "one account, one view"): reading its
// lines, a backport, a cut and a new line are carried out by the computer that holds the project's checkout, through the
// funnel (@kestrel/held), with the same functions whichever computer asked. The funnel finds the holder by the project
// kind (projects/held-ops.ts registers how). A project kept off Kestrel Connect is refused to every other device, by
// whichever name it was asked. Every reply is rebuilt field by field before it is used (`read…`), here or from afar.
import { Refused } from '@kestrel/agent-contract/core';
import { cutStartedForWire, readReleaseActivity, readReleaseSetup, readSourceCheck, readTagPushed, type ReleaseSetup, type SetupRef, type SetupStartRequest, type SourceCheck, type SourceCheckRequest, type TagPushed, type TagPushRequest, type ReleaseActivity, readBackportStarted, readCutStarted, readLineStarted, readReleaseLineViews, type BackportRequest, type BackportStarted, type CutRequest, type CutStarted, type LineStartRequest, type LineStarted, type ReleaseLineView } from '@kestrel/agent-contract/projects';
import { HeldFailed, type HeldFunnel } from '@kestrel/held';
import { ownFor, type ProjectOpsDeps } from '../projects/held-ops.ts';
import type { ReleaseLines } from './service.ts';
import type { MergeTargets } from './targets.ts';

/**
 * How long each operation may take on the holder: a fetch and the reads; a fetch, the host, a session's worktree and a
 * cherry-pick (a conflict answers once Build's turn has begun, never after it), with a patch bump tried before and made
 * after, each running the project's commands; a cut's commit, after the project's own
 * commands have read, set and read the version (each has its own limit, commands.ts); a push; a version check, those
 * same commands; and an agent's setup, whose session starts or ends here while the rest is read as it goes.
 */
export const RELEASE_DEADLINES_MS = { read: 120_000, backport: 960_000, cut: 540_000, line: 240_000, tag: 300_000, check: 480_000, setup: 120_000 } as const;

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
    .handle('release.cut.start', async (args, from) => cutStartedForWire(await lines().cut({ ...args, projectId: await own(args.projectId, from, 'cut') }, from)))
    .handle('release.tag.push', async (args, from) => lines().pushTag({ ...args, projectId: await own(args.projectId, from, 'tagged') }))
    .handle('release.source.check', async (args, from) => lines().checkSource({ ...args, projectId: await own(args.projectId, from, 'tested') }))
    .handle('release.setup.start', async (args, from) => lines().setupStart({ ...args, projectId: await own(args.projectId, from, 'set up') }))
    .handle('release.setup.read', async ({ projectId, id }, from) => lines().setupRead(await own(projectId, from, 'read'), id))
    .handle('release.setup.cancel', async ({ projectId, id }, from) => lines().setupCancel(await own(projectId, from, 'set up'), id))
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

/** The answer of work that was carried out: one that cannot be read says nothing of what was done, so it is no refusal. */
const done = <T>(read: { ok: true; value: T } | { ok: false; reason: string }): T => {
  if (!read.ok) throw new HeldFailed(read.reason);
  return read.value;
};

/** What routes, tools and cards call: the operation on whichever computer holds the project. */
export const releaseOps = (held: Pick<HeldFunnel, 'perform'>) => ({
  views: async (projectId: string): Promise<ReleaseLineView[]> => checked(readReleaseLineViews(await held.perform('release.lines.read', { projectId }, { timeoutMs: RELEASE_DEADLINES_MS.read }))),
  activity: async (projectId: string): Promise<ReleaseActivity> => checked(readReleaseActivity(await held.perform('release.activity.read', { projectId }, { timeoutMs: RELEASE_DEADLINES_MS.read }))),
  backport: async (req: BackportRequest): Promise<BackportStarted> => done(readBackportStarted(await held.perform('release.backport.start', req, { timeoutMs: RELEASE_DEADLINES_MS.backport }))),
  cut: async (req: CutRequest): Promise<CutStarted> => done(readCutStarted(await held.perform('release.cut.start', req, { timeoutMs: RELEASE_DEADLINES_MS.cut }))),
  targets: async (sessionId: string, workflowId: string, lines: string[]): Promise<unknown> => held.perform('session.backportTargets', { sessionId, workflowId, lines }),
  startLine: async (req: LineStartRequest): Promise<LineStarted> => done(readLineStarted(await held.perform('release.line.start', req, { timeoutMs: RELEASE_DEADLINES_MS.line }))),
  tag: async (req: TagPushRequest): Promise<TagPushed> => done(readTagPushed(await held.perform('release.tag.push', req, { timeoutMs: RELEASE_DEADLINES_MS.tag }))),
  check: async (req: SourceCheckRequest): Promise<SourceCheck> => checked(readSourceCheck(await held.perform('release.source.check', req, { timeoutMs: RELEASE_DEADLINES_MS.check }))),
  setupStart: async (req: SetupStartRequest): Promise<ReleaseSetup> => checked(readReleaseSetup(await held.perform('release.setup.start', req, { timeoutMs: RELEASE_DEADLINES_MS.setup }))),
  setupRead: async (ref: SetupRef): Promise<ReleaseSetup> => checked(readReleaseSetup(await held.perform('release.setup.read', ref, { timeoutMs: RELEASE_DEADLINES_MS.read }))),
  setupCancel: async (ref: SetupRef): Promise<ReleaseSetup> => checked(readReleaseSetup(await held.perform('release.setup.cancel', ref, { timeoutMs: RELEASE_DEADLINES_MS.setup }))),
});
