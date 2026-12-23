// Backport targets chosen on a pull request workflow before it merges (design/release-lines/README.md, "During PR
// planning"). They begin with none; the person's ticks are kept on the workflow's record (`backportTargets`) until the
// host says the request merged into the develop branch. Then, written as `shipping` first so each starts once, the normal
// backport (backport.ts, by its idempotency key) starts for each line, rechecked there: a line that has the change is
// skipped with the reason. A request closed unmerged, merged elsewhere, or a workflow cancelled first, cancels them. A
// workflow with no targets is never touched.
import { Refused } from '@kestrel/agent-contract/core';
import type { PullRequest } from '@kestrel/agent-contract/core';
import { readTargetLines, type BackportRequest, type BackportStarted, type BackportTargets, type TargetResult } from '@kestrel/agent-contract/projects';
import type { PRWorkflowRecord } from '../pull-requests/pr-runs.ts';

export interface MergeTargetsDeps {
  /** Every session's pull request workflows here. */
  lists(): Promise<Readonly<Record<string, readonly PRWorkflowRecord[]>>>;
  /** Writes one workflow's record only when it is still `expected`; false when it changed meanwhile. */
  save(sessionId: string, record: PRWorkflowRecord, expected: PRWorkflowRecord): Promise<boolean>;
  projectOf(sessionId: string): Promise<string | null>;
  /** The project's develop branch and release lines now; null when it has no release lines. */
  linesOf(projectId: string): Promise<{ develop: string; lines: readonly string[] } | null>;
  /** The workflow's request as the host last said; null when it is not known. */
  request(sessionId: string, number: number): Promise<PullRequest | null>;
  backport(req: BackportRequest): Promise<BackportStarted>;
}

const reasonOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const PATCH_TRIES = 5;
const alreadyThere = /is already on /;

export class MergeTargets {
  private passing: Promise<void> | null = null;
  /** Whether a pass found targets still waiting: changes are looked at only then. */
  pending = true;

  constructor(private readonly deps: MergeTargetsDeps) {}

  /**
   * Changes only the record's targets, against the record as it is now: read, changed, and written only if nothing
   * changed it meanwhile (a cancellation, a step of the workflow), else read again (review round 1, finding 5).
   * `change` answers the new targets, undefined to clear them, or null to leave the record as it is.
   */
  private async patch(sessionId: string, workflowId: string, change: (now: PRWorkflowRecord) => BackportTargets | undefined | null): Promise<PRWorkflowRecord | null> {
    for (let attempt = 0; attempt < PATCH_TRIES; attempt += 1) {
      const now = await this.find(sessionId, workflowId);
      const targets = change(now);
      if (targets === null) return null;
      const { backportTargets: _old, ...rest } = now;
      const next: PRWorkflowRecord = targets ? { ...rest, backportTargets: targets } : rest;
      if (await this.deps.save(sessionId, next, now)) return next;
    }
    throw new Refused('The workflow kept changing. Try again.');
  }

  private async find(sessionId: string, workflowId: string): Promise<PRWorkflowRecord> {
    const record = (await this.deps.lists())[sessionId]?.find((r) => r.id === workflowId);
    if (!record) throw new Refused('That pull request workflow is gone.');
    return record;
  }

  /** The lines the person ticked; [] clears them. Refused once the targets are under way, or for a branch not a line. */
  /**
   * The targets `raw` (the lines a person ticked) makes for a session's workflow, each line checked against the
   * project's lines now, with a reason for one that is not; undefined for none. The one check the targets route and the
   * workflow's Start (`releaseLines`) use.
   */
  async targetsFor(sessionId: string, raw: unknown): Promise<BackportTargets | undefined> {
    const lines = readTargetLines(raw);
    if (!lines.ok) throw new Refused(lines.reason);
    if (!lines.value.length) return undefined;
    const projectId = await this.deps.projectOf(sessionId);
    const now = projectId ? await this.deps.linesOf(projectId) : null;
    if (!now) throw new Refused('This project has no release lines. Turn them on in the project\'s Settings tab first.');
    const odd = lines.value.find((l) => !now.lines.includes(l));
    if (odd) throw new Refused(`${odd} is not a release line of this project. Choose from ${now.lines.join(', ') || 'its lines once it has one'}.`);
    this.pending = true;
    return { lines: lines.value, state: 'pending' };
  }

  async set(sessionId: string, workflowId: string, raw: unknown): Promise<BackportTargets | null> {
    const record = await this.find(sessionId, workflowId);
    if (record.cancelled || record.terminal) throw new Refused('The workflow has ended, so its backport targets cannot change. Use Also ship to… on the merged request.');
    if (record.backportTargets && record.backportTargets.state !== 'pending') throw new Refused(`The backport targets are already ${record.backportTargets.state}. Use Also ship to… on the merged request.`);
    const targets = await this.targetsFor(sessionId, raw);
    const lines = { value: targets?.lines ?? [] };
    const next = await this.patch(sessionId, workflowId, (now) => {
      if (now.cancelled || now.terminal) throw new Refused('The workflow has ended, so its backport targets cannot change. Use Also ship to… on the merged request.');
      if (now.backportTargets && now.backportTargets.state !== 'pending') throw new Refused(`The backport targets are already ${now.backportTargets.state}. Use Also ship to… on the merged request.`);
      return lines.value.length ? { lines: lines.value, state: 'pending' } : undefined;
    });
    this.pending = this.pending || lines.value.length > 0;
    return next?.backportTargets ?? null;
  }

  /** One look at every workflow with targets waiting. One pass at a time; a failure is logged and looked at again. */
  pass(): Promise<void> {
    this.passing ??= this.passAll().finally(() => {
      this.passing = null;
    });
    return this.passing;
  }

  private async passAll(): Promise<void> {
    let waiting = false;
    for (const [sessionId, records] of Object.entries(await this.deps.lists())) {
      for (const record of records) {
        const targets = record.backportTargets;
        if (!targets || (targets.state !== 'pending' && targets.state !== 'shipping')) continue;
        try {
          waiting = (await this.look(sessionId, record, targets)) || waiting;
        } catch (error) {
          waiting = true;
          console.log(`[kestrel] backport targets of ${record.id} wait: ${reasonOf(error)}`);
        }
      }
    }
    this.pending = waiting;
  }

  /** Answers whether the targets still wait. */
  private async look(sessionId: string, record: PRWorkflowRecord, targets: BackportTargets): Promise<boolean> {
    const id = record.id!;
    const still = (now: PRWorkflowRecord) => now.backportTargets?.state === targets.state;
    const cancel = async (reason: string) => void (await this.patch(sessionId, id, (now) => (still(now) ? { ...now.backportTargets!, state: 'cancelled', reason } : null)));
    if (targets.state === 'pending' && record.cancelled) { await cancel('The workflow was cancelled before the request merged.'); return false; }
    if (record.number === undefined || !record.host) return true;
    const pr = await this.deps.request(sessionId, record.number);
    if (!pr || pr.state === 'open' || pr.state === 'draft') return true;
    if (pr.state === 'closed') { await cancel('The request closed without merging, so nothing is backported.'); return false; }
    const projectId = await this.deps.projectOf(sessionId);
    const now = projectId ? await this.deps.linesOf(projectId) : null;
    if (!projectId || !now) { await cancel('The project has no release lines any more.'); return false; }
    if (pr.baseBranch && pr.baseBranch !== now.develop) { await cancel(`The request merged into ${pr.baseBranch}, not into ${now.develop}, so it is not backported.`); return false; }
    // Written as shipping first, against the record as it is now, so each line starts once and a cancellation that
    // came meanwhile wins.
    // The lines shipped are the ones the record holds once it says shipping (round 2, finding 13): a person's edit
    // made while the merge was read is what ships, and from then on the list cannot change.
    const shipping = await this.patch(sessionId, id, (now) => (still(now) && !now.cancelled ? { ...now.backportTargets!, state: 'shipping' } : null));
    const frozen = shipping?.backportTargets ?? (targets.state === 'shipping' ? (await this.find(sessionId, id)).backportTargets : undefined);
    if (!frozen || frozen.state !== 'shipping') return true;
    const results: Record<string, TargetResult> = { ...(frozen.results ?? {}) };
    for (const line of frozen.lines) {
      if (results[line]) continue;
      try {
        const started = await this.deps.backport({ projectId, request: { host: record.host, number: record.number }, line, bump: 'none', fromSession: sessionId });
        results[line] = { state: 'started', text: started.branch, sessionId: started.sessionId };
      } catch (error) {
        results[line] = { state: alreadyThere.test(reasonOf(error)) ? 'skipped' : 'failed', text: reasonOf(error) };
      }
    }
    await this.patch(sessionId, id, (now) => (now.backportTargets?.state === 'shipping' && JSON.stringify(now.backportTargets.lines) === JSON.stringify(frozen.lines) ? { ...now.backportTargets, state: 'done', results } : null));
    return false;
  }
}
