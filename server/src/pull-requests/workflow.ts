import { randomUUID } from 'node:crypto';
import { Refused } from '../refused.ts';
import type { SessionView } from '../model.ts';
import type { Workspace } from '../workspace.ts';
import { Runner } from '../background/runner.ts';
import { PR_STEPS, resumableStep, workflowFinished, workflowSteps, type PRWorkflowProgress } from '../shared/pr-workflow.ts';
import type { PRForm } from './create.ts';
import type { PullRequest } from '../shared/details.ts';
import type { Review } from '../shared/worktree-guests.ts';
import type { HostKind } from '../shared/host-terms.ts';

export interface PRWorkflowRecord extends PRWorkflowProgress {
  form?: PRForm;
  branch?: string;
  number?: number;
  host?: HostKind;
  reviewerId?: string;
  autopilotRun?: string;
  terminal?: true;
  retry?: true;
  skipped?: true;
  cancelled?: true;
  cancellationPending?: true;
}

interface Deps {
  workspace: Workspace;
  publish(session: SessionView, form: PRForm, branch?: string): Promise<{ number: number; host: HostKind }>;
  ready(session: SessionView, url: string, host: HostKind): Promise<void>;
  review(session: SessionView, comment: boolean): Promise<Review>;
  reviewState(session: SessionView): Promise<{ review: Review | null; held: boolean; problem?: string }>;
  closeFailedReview?(session: SessionView, review: Review): Promise<void>;
  pullRequest(id: string, number: number): PullRequest | undefined;
  autopilot(id: string, merge: boolean, watch: boolean, number: number, workflowId?: string): Promise<string | void>;
  cancelOwned?(id: string, flow: PRWorkflowRecord): Promise<void>;
  complete(id: string): Promise<NonNullable<PRWorkflowProgress['completion']>>;
}

export class PRWorkflow {
  private readonly runner: Runner;
  private readonly active = new Map<string, Promise<void>>();
  private readonly cancelling = new Set<string>();
  private readonly off: () => void;

  constructor(private readonly deps: Deps) {
    this.runner = new Runner({
      name: 'pr-workflow', failure: 'could not advance PR workflow', registry: deps.workspace.background,
      pass: () => this.advance(),
    });
    this.off = deps.workspace.onChange(() => this.nudge());
  }

  nudge(): void { this.runner.later(50, undefined); }
  stop(): Promise<void> { this.off(); return this.runner.close(); }

  async resume(id: string, index: unknown, number: unknown): Promise<void> {
    const flow = (await this.deps.workspace.prWorkflowRecords())[id];
    const step = resumableStep(flow);
    if (!flow || flow.cancelled || !step || flow.index !== index || flow.number !== number) throw new Refused('This workflow step has changed.');
    const saved = await this.deps.workspace.setPRWorkflow(id, {
      ...flow, terminal: undefined, retry: true, status: 'working', line: PR_STEPS[step],
    }, flow);
    if (!saved) throw new Refused('This workflow step has changed.');
  }

  async cancel(id: string, expectedId: unknown): Promise<void> {
    if (typeof expectedId !== 'string' || this.cancelling.has(id)) throw new Refused('This workflow has changed or is being cancelled.');
    this.cancelling.add(id);
    try {
      const { workspace } = this.deps;
      for (;;) {
        const flow = (await workspace.prWorkflowRecords())[id];
        if (!flow || flow.id !== expectedId || flow.skipped) throw new Refused('This workflow has changed.');
        if (flow.cancelled) break;
        if (workflowFinished(flow)) throw new Refused('This workflow has already finished.');
        if (await workspace.setPRWorkflow(id, {
          ...flow, terminal: true, cancelled: true, cancellationPending: true, awaitingStart: false, retry: undefined,
          status: 'failed',
          line: 'Workflow cancelled',
        }, flow)) break;
      }
      // A host call already in flight may still finish. Its receipt is recorded without re-opening the workflow.
      await this.active.get(id);
      const cancelled = (await workspace.prWorkflowRecords())[id];
      if (cancelled?.id === expectedId) await this.cleanCancelled(id, cancelled);
    } finally {
      this.cancelling.delete(id);
    }
  }

  private async cleanCancelled(id: string, flow: PRWorkflowRecord): Promise<void> {
    if (!flow.cancellationPending && !flow.reviewerId && !flow.autopilotRun) return;
    await this.deps.cancelOwned?.(id, flow);
    const { workspace } = this.deps;
    const saved = (await workspace.prWorkflowRecords())[id];
    if (saved?.id === flow.id && saved?.cancelled) {
      await workspace.setPRWorkflow(id, { ...saved, reviewerId: undefined, autopilotRun: undefined, cancellationPending: undefined }, saved);
    }
  }

  private async advance(): Promise<void> {
    const { workspace } = this.deps;
    const state = await workspace.state();
    const records = await workspace.prWorkflowRecords();
    for (const session of state.sessions) {
      if (!records[session.id] || this.cancelling.has(session.id)) continue;
      const step = this.advanceSession(session);
      this.active.set(session.id, step);
      try { await step; }
      finally { this.active.delete(session.id); }
    }
  }

  private async advanceSession(session: SessionView): Promise<void> {
    const { workspace } = this.deps;
    const stored = (await workspace.prWorkflowRecords())[session.id];
    if (!stored || this.cancelling.has(session.id)) return;
    if (stored.cancelled) return this.cleanCancelled(session.id, stored);
    // A merge is noted once, whatever step the workflow is on and after it has finished or stopped: the card
    // above the message box goes then, and the column says when.
    const merged = stored.mergedAt === undefined && stored.number !== undefined && this.deps.pullRequest(session.id, stored.number)?.state === 'merged';
    // One stored before instances had ids is given its id here, once, so its steps carry it from now on.
    const flow = merged || !stored.id ? { ...stored, id: stored.id ?? randomUUID(), ...(merged ? { mergedAt: Date.now() } : {}) } : stored;
    if (flow !== stored && !(await workspace.setPRWorkflow(session.id, flow, stored))) return;
    if (flow.terminal || this.cancelling.has(session.id)) return;
    const step = workflowSteps(flow.choices, flow.existing)[flow.index];
    if (!step && !flow.awaitingStart) return;
    const save = async (change: Partial<PRWorkflowRecord>) => {
      const next = { ...flow, ...change };
      if (JSON.stringify(next) === JSON.stringify(flow) || await workspace.setPRWorkflow(session.id, next, flow)) return;
      const cancelled = (await workspace.prWorkflowRecords())[session.id];
      if (cancelled?.cancelled && cancelled.id === flow.id) {
        const { index, form, number, host, reviewerId, autopilotRun, completion } = next;
        await workspace.setPRWorkflow(session.id, { ...cancelled, index, form, number, host, reviewerId, autopilotRun, completion }, cancelled);
      }
    };
    const next = (change: Partial<PRWorkflowRecord> = {}) => {
      const following = workflowSteps(flow.choices, flow.existing)[flow.index + 1];
      return save({ retry: undefined, ...change, index: flow.index + 1, status: 'working', line: following ? PR_STEPS[following] : 'Workflow complete' });
    };
    const needs = (line: string) => save({ status: 'needs your input', line });
    const blocked = (stop: { notify: boolean; why: string } | undefined) => stop?.notify
      ? save({ status: 'failed', line: stop.why })
      : needs(stop?.why ?? 'Autopilot was turned off.');
    const pr = flow.number === undefined ? undefined : this.deps.pullRequest(session.id, flow.number);
    const ap = session.autopilot;
    const startAutopilot = async (number: number, merge: boolean, watch: boolean) => {
      const started = await this.deps.autopilot(session.id, merge, watch, number, flow.id);
      const runId = started ?? (await workspace.autopilot(session.id))?.runId;
      if (!runId) throw new Error('Autopilot did not start.');
      await save({ autopilotRun: runId, retry: undefined });
    };
    try {
      if (pr?.state === 'closed') {
        await save({ awaitingStart: false, status: 'failed', terminal: true, line: 'The pull request was closed.', form: undefined });
        return;
      }
      if (flow.awaitingStart) {
        if (pr?.state === 'merged') await save({ awaitingStart: false, index: workflowSteps(flow.choices, flow.existing).length, line: 'The pull request was merged.' });
        return;
      }
      if (step === 'draft' || step === 'open') {
        if (!flow.form) throw new Error('The pull request form is missing.');
        const opened = await this.deps.publish(session, { ...flow.form, draft: step === 'draft' }, flow.branch);
        await next({ ...opened, form: undefined });
      } else if (step === 'review') {
        if (flow.number !== undefined && !pr) return;
        const { review, held, problem } = await this.deps.reviewState(session);
      if (this.cancelling.has(session.id)) return;
        if (flow.retry && review && (review.status !== 'done' || (review.reviewerId === flow.reviewerId && !problem))) {
          await save({ reviewerId: review.reviewerId, retry: undefined });
        } else if (!flow.reviewerId || flow.retry) {
          if (flow.retry && review && problem && held) {
            await this.deps.closeFailedReview?.(session, review);
          }
          if (this.cancelling.has(session.id) || session.state === 'running' || session.state === 'attention') return;
          const started = await this.deps.review(session, flow.number !== undefined);
          await save({ reviewerId: started.reviewerId, retry: undefined });
        } else if (review?.reviewerId !== flow.reviewerId) {
          throw new Error('The workflow review is no longer available.');
        } else if (review.status === 'done' && problem) {
          await save({ status: 'failed', line: problem });
        } else if (review.status === 'done' && held) {
          await needs('Resolve the review findings to continue.');
        } else if (review.status === 'done') {
          await next();
        } else {
          await save({ status: 'working', line: PR_STEPS.review });
        }
      } else if (step === 'ready' && flow.number !== undefined && flow.host) {
        if (!pr) return;
        if (pr.state === 'draft') await this.deps.ready(session, pr.url, flow.host);
        await next();
      } else if (flow.retry && (step === 'ci' || step === 'merge' || step === 'pipeline') && flow.number !== undefined) {
        if (!pr) return;
        if (step !== 'pipeline' && pr.state === 'merged') { await next(); return; }
        // A stopped watch can already be looking after the PR opened to repair its pipeline.
        const repair = step === 'pipeline' && flow.autopilotRun && ap?.number &&
          (ap.runId === flow.autopilotRun || ap.repairOf === flow.autopilotRun) ? ap.number : undefined;
        await startAutopilot(repair ?? flow.number, flow.choices.merge, flow.choices.pipeline);
      } else if (step === 'ci' && flow.number !== undefined) {
        if (pr?.state === 'merged') { await next(); return; }
        if (!flow.autopilotRun) {
          await startAutopilot(flow.number, flow.choices.merge, flow.choices.pipeline);
        } else if (ap?.runId && ap.runId !== flow.autopilotRun && ap.number === flow.number && !ap.stopped && ap.merge === flow.choices.merge && ap.watch === flow.choices.pipeline) {
          await save({ autopilotRun: ap.runId, status: 'working', line: PR_STEPS.ci });
        } else if (ap?.runId !== flow.autopilotRun || ap.stopped) {
          await blocked(ap?.stopped);
        } else if (ap.green || (flow.choices.merge && pr?.checks === 'passing')) {
          await next();
        }
      } else if (step === 'manualMerge') {
        if (pr?.state === 'merged') await next();
        else await needs('Merge the pull request to start watching the target branch.');
      } else if (step === 'merge') {
        if (pr?.state === 'merged') await next();
        else if (ap?.stopped) await blocked(ap.stopped);
        else if (ap?.merge) await save({ status: 'working', line: PR_STEPS.merge });
        else await needs('Enable Merge when green in Autopilot to continue.');
      } else if (step === 'pipeline') {
        if (!flow.autopilotRun && flow.number !== undefined && pr?.state === 'merged') {
          await startAutopilot(flow.number, false, true);
        } else if (!flow.autopilotRun) {
          return;
        } else if (ap?.runId && ap.runId !== flow.autopilotRun && ap.repairOf !== flow.autopilotRun && ap.number === flow.number && ap.watch && !ap.stopped) {
          // The user started Autopilot again on this request: its pipeline watch is this workflow's now.
          await save({ autopilotRun: ap.runId, status: 'working', line: PR_STEPS.pipeline });
        } else if (!ap || (ap.runId !== flow.autopilotRun && ap.repairOf !== flow.autopilotRun)) {
          // Autopilot now looks after something else: its pipeline result is not this request's. Its own run, or a
          // round repairing this run's failed pipeline through a new request (`repairOf`), is.
          await needs('Autopilot is no longer watching this pull request.');
        } else if (ap.pipelineResult) await next();
        else if (ap.stopped) await blocked(ap.stopped);
        else await save({ status: 'working', line: PR_STEPS.pipeline });
      } else if (step === 'complete' && session.state !== 'running' && session.state !== 'attention') {
        await next({ completion: await this.deps.complete(session.id) });
      }
    } catch (error) {
      await save({ status: 'failed', terminal: true, line: error instanceof Error ? error.message : String(error) });
    }
  }
}
