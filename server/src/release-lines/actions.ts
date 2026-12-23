// The workflow actions of release lines (release-lines-plan.md, B.5), a module the workflow runner is given
// (`WorkflowActions`), so the engine stays generic: `backport` ships the run's merged request (kept by its request
// stages as `data.request`) through the same backport every trigger uses, and `cut-release` opens a line's next version
// through the same cut. Each waits, with what it started kept on the run under its stage's try, until every request is
// open, then passes with their links. A run's lead is the session of the change, so a backport is its delegate child.
import { formatVersion, nextVersions, noNextVersion, parseVersion, type CutLine, type Proposal } from '@kestrel/release-lines';
import type { HostKind } from '@kestrel/agent-contract/core';
import { tagNeedsPerson } from '@kestrel/agent-contract/projects';
import type { BackportRequest, BackportStarted, CutRequest, CutStarted, ReleaseLineConfig, ReleaseLineView } from '@kestrel/agent-contract/projects';
import { attemptOf, type ActionResult, type Run, type RunEvent } from '@kestrel/agent-contract/workflows';
import type { WorkflowActions } from '../workflows/runner.ts';
import type { SessionRequest } from './backport.ts';
import { stillReading } from './versions.ts';

export interface ReleaseActionDeps {
  /** The project of the run's lead session; null when it has none. */
  projectOf(sessionId: string): Promise<string | null>;
  config(projectId: string): Promise<ReleaseLineConfig | null>;
  views(projectId: string): Promise<ReleaseLineView[]>;
  backport(req: BackportRequest): Promise<BackportStarted>;
  cut(req: CutRequest): Promise<CutStarted>;
  requestOf(sessionId: string, branch: string, opts?: { fresh?: boolean }): Promise<SessionRequest | null>;
  readingWaitMs?: number;
  /** Why the session's PR workflow for `branch` ended without opening a request; null while it runs. */
  workflowEnded(sessionId: string, branch: string): Promise<string | null>;
}

/** How long a stage waits for a project's command to say a line's version, and how often it looks. */
const READING_WAIT_MS = 90_000;
const READING_LOOK_MS = 1_000;

type Send = (id: string, event: RunEvent) => Promise<Run | null>;

/** What one try of a stage started: a request per line, its address once open. */
interface Started {
  items: { line: string; sessionId: string; branch: string; url: string | null }[];
}

const ACTIONS = new Set(['backport', 'cut-release']);
const live = (run: Run): boolean => run.state === 'running' || run.state === 'waiting';
const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const alreadyThere = /is already on /;

function stageOf(run: Run): { stage: string; does: Record<string, unknown> } | null {
  if (!run.at) return null;
  const does = run.def.stages[run.at]?.does as Record<string, unknown> | undefined;
  return does && typeof does.action === 'string' && ACTIONS.has(does.action) ? { stage: run.at, does } : null;
}

/**
 * The proposals each bump takes. A patch cut on a release line is its next release, so also the first one of a new line
 * and the next of a version made of numbers. A minor is semver's own idea, so no other version has one.
 */
const BUMP_KINDS: Record<string, readonly Proposal['kind'][]> = { patch: ['patch', 'first-release', 'next'], prerelease: ['prerelease', 'first-prerelease'], minor: ['first-prerelease', 'next-release'] };

/** The version a cut with `bump` writes on a line now at `current`, or why there is none. */
export function cutVersionFor(view: ReleaseLineView, bump: string, config: ReleaseLineConfig, existing: readonly { major: number; minor: number }[]): { ok: true; version: string } | { ok: false; reason: string } {
  // The one known before the tags or branches changed is only shown: the next version follows from one read now.
  if (view.reading) return { ok: false, reason: `${stillReading(view.branch)} Try the stage again when it has.` };
  if (!view.version) return { ok: false, reason: view.versionProblem ?? `${view.branch} has no version to cut from.` };
  const line: CutLine = view.develop ? { kind: 'develop' } : view.fixed ? { kind: 'fixed' } : { kind: 'release', major: view.major, minor: view.minor };
  const proposals = nextVersions(view.version, line, config, existing);
  if (!proposals.ok) return proposals;
  // Nothing says which version comes next, so nothing automatic chooses one.
  if (!proposals.value.length) return { ok: false, reason: noNextVersion(view.version) };
  const found = proposals.value.find((p) => BUMP_KINDS[bump]?.includes(p.kind) && (bump !== 'minor' || isNextMinor(p.version, view.version!)));
  return found ? { ok: true, version: found.version } : { ok: false, reason: `${view.branch} at ${view.version} has no ${bump} version to cut: a ${bump} cut is ${bump === 'patch' ? 'for a release line' : 'for the develop line'}.` };
}

/** A later minor of the same major: the next one, or the first after the lines that exist. */
const isNextMinor = (next: string, now: string): boolean => {
  const a = parseVersion(next);
  const b = parseVersion(now);
  return a.ok && b.ok && a.value.major === b.value.major && a.value.minor > b.value.minor && formatVersion(a.value) === next;
};

export class ReleaseActions implements WorkflowActions {
  constructor(private readonly deps: ReleaseActionDeps) {}

  handles(run: Run): boolean {
    return live(run) && !!run.lead && stageOf(run) !== null;
  }

  async pass(runs: readonly Run[], send: Send): Promise<void> {
    for (const run of runs) await this.look(run, send).catch((error: unknown) => console.error('[kestrel] a release-line stage could not be carried out', run.id, reasonOf(error)));
  }

  private async look(run: Run, send: Send): Promise<void> {
    const at = stageOf(run);
    if (!at || !run.lead) return;
    const attempt = attemptOf(run, at.stage);
    const all = (run.data.release ?? {}) as Record<string, Started>;
    const answer = (result: ActionResult) => send(run.id, { type: 'action', stage: at.stage, result, attempt }).catch(() => null);
    const kept = all[attempt];
    if (kept) return this.check(kept, all, attempt, answer);
    if (run.state !== 'running') return;
    let started: Started;
    try {
      started = at.does.action === 'backport' ? await this.backport(run, at.does) : await this.cut(run, at.does);
    } catch (error) {
      return void (await answer({ outcome: 'failed', reason: reasonOf(error) }));
    }
    return this.check(started, all, attempt, answer, true);
  }

  /** Passes once every request is open; otherwise waits, keeping what was started (written once, and when it changes). */
  private async check(started: Started, all: Record<string, Started>, attempt: string, answer: (r: ActionResult) => Promise<unknown>, fresh = false): Promise<void> {
    // An open (or since merged) request is the one asked for; a closed one, or a workflow that ended without opening
    // one, fails the stage with the reason rather than waiting for ever (review round 1, finding 10).
    // Every item is asked again, a link kept from an earlier look too: a request closed since is a failure, never a pass
    // (round 2, finding 10).
    // Only a state the host confirmed on this look counts (round 3, finding 10): a link kept from before is shown, but
    // an item whose request cannot be read now (the host unreachable) keeps the stage waiting, never passes it.
    const look = await this.lookAt(started, false);
    // A pass rests on the host's answer now, never a held one (round 4, finding 10): asked again, fresh, before passing.
    const { items, confirmed, failure } = look.failure || !look.items.every((i) => look.confirmed.has(i.line)) ? look : await this.lookAt(started, true);
    const now: Started = { items };
    const data = { release: { ...all, [attempt]: now } };
    if (failure) {
      await answer({ outcome: 'failed', reason: failure, data });
      return;
    }
    if (items.every((i) => confirmed.has(i.line))) {
      const summary = items.length ? `Opened ${items.map((i) => `${i.url} (${i.line})`).join(', ')}.` : 'Every release line has the change already.';
      await answer({ outcome: 'done', summary, data });
      return;
    }
    if (!fresh && JSON.stringify(now) === JSON.stringify(started)) return;
    const waiting = items.filter((i) => !confirmed.has(i.line)).map((i) => i.line).join(', ');
    await answer({ outcome: 'waiting', wait: { line: `Waiting for the request on ${waiting} to open.`, tone: 'working' }, data });
  }

  /** Each item's request as the host says (fresh: asked now), which are confirmed open, draft or merged, and why one failed. */
  private async lookAt(started: Started, fresh: boolean): Promise<{ items: Started['items']; confirmed: Set<string>; failure: string | null }> {
    let failure: string | null = null;
    const confirmed = new Set<string>();
    const items = await Promise.all(started.items.map(async (item) => {
      const request = await this.deps.requestOf(item.sessionId, item.branch, { fresh });
      if (request?.state === 'closed') failure ??= `The request for ${item.line} (${request.url}) was closed without merging.`;
      if (request && request.state !== 'closed') {
        confirmed.add(item.line);
        return { ...item, url: request.url };
      }
      if (!request) {
        const ended = await this.deps.workflowEnded(item.sessionId, item.branch);
        if (ended) failure ??= `${item.line}: ${ended}`;
      }
      return item;
    }));
    return { items, confirmed, failure };
  }

  private async projectOf(run: Run): Promise<{ projectId: string; config: ReleaseLineConfig; views: ReleaseLineView[] }> {
    const projectId = await this.deps.projectOf(run.lead!);
    if (!projectId) throw new Error('The run\'s session has no project, so it has no release lines.');
    const config = await this.deps.config(projectId);
    if (!config?.enabled) throw new Error('This project has no release lines. Turn them on in the project\'s Settings tab first.');
    return { projectId, config, views: await this.deps.views(projectId) };
  }

  /** The line to cut, once its version is read: a project's command may still be reading it behind the list. */
  private async readLine(projectId: string, named: string, views: readonly ReleaseLineView[]): Promise<{ view: ReleaseLineView; views: readonly ReleaseLineView[] }> {
    const until = Date.now() + (this.deps.readingWaitMs ?? READING_WAIT_MS);
    for (let now = views; ; now = await this.deps.views(projectId)) {
      const view = named === 'develop' ? now.find((v) => v.develop) : named === 'newest' ? now.find((v) => !v.develop) : now.find((v) => v.branch === named);
      if (!view) throw new Error(named === 'newest' ? 'The project has no release line to cut yet.' : `There is no line ${named} on the project's host.`);
      if (!view.reading || Date.now() >= until) return { view, views: now };
      await new Promise((next) => setTimeout(next, READING_LOOK_MS));
    }
  }

  private async backport(run: Run, does: Record<string, unknown>): Promise<Started> {
    const request = run.data.request as { number?: unknown; host?: unknown } | undefined;
    if (typeof request?.number !== 'number' || (request.host !== 'github' && request.host !== 'gitlab')) throw new Error('The run has no merged request to backport: a request stage must open it and a merge stage merge it first.');
    const { projectId, views } = await this.projectOf(run);
    const lines = views.filter((v) => !v.develop).map((v) => v.branch);
    const to = String(does.to);
    const targets = to === 'newest' ? lines.slice(0, 1) : to === 'all-supported' ? lines : [to];
    if (!targets.length) throw new Error('The project has no release line to backport to yet.');
    const bump = does.bump === 'patch' ? 'patch' : 'none';
    const items: Started['items'] = [];
    for (const line of targets) {
      try {
        const b = await this.deps.backport({ projectId, request: { host: request.host as HostKind, number: request.number }, line, bump, fromSession: run.lead! });
        // A backport that stopped says why; the stage fails with its words.
        if (b.state === 'failed') throw new Error(`${line}: ${b.reason ?? 'the backport stopped.'}`);
        items.push({ line, sessionId: b.sessionId, branch: b.branch, url: b.request?.url ?? null });
      } catch (error) {
        // Shipping to every line passes over a line that has the change; a line named on its own does not.
        if (to === 'all-supported' && alreadyThere.test(reasonOf(error))) continue;
        throw error;
      }
    }
    return { items };
  }

  private async cut(run: Run, does: Record<string, unknown>): Promise<Started> {
    const { projectId, config, views: listed } = await this.projectOf(run);
    // Pushing a tag can publish at once: a workflow never does it, however the stage was reached.
    if (config.version.from === 'tag') throw new Error(tagNeedsPerson);
    const { view, views } = await this.readLine(projectId, String(does.line), listed);
    const existing = views.filter((v) => !v.develop).map((v) => ({ major: v.major, minor: v.minor }));
    const version = cutVersionFor(view, String(does.bump), config, existing);
    if (!version.ok) throw new Error(version.reason);
    const cut = await this.deps.cut({ projectId, line: view.branch, version: version.version });
    return { items: [{ line: view.branch, sessionId: cut.sessionId, branch: cut.branch, url: null }] };
  }
}
