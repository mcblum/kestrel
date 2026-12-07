import { randomUUID } from 'node:crypto';
import { Refused } from '../refused.ts';
import type { SessionView } from '../model.ts';
import type { Workspace } from '../workspace.ts';
import { Runner } from '../background/runner.ts';
import { PR_STEPS, resumableStep, workflowSteps, type PRWorkflowProgress } from '../shared/pr-workflow.ts';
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
}

interface Deps {
  workspace: Workspace;
  publish(session: SessionView, form: PRForm, branch?: string): Promise<{ number: number; host: HostKind }>;
  ready(session: SessionView, url: string, host: HostKind): Promise<void>;
  review(session: SessionView, comment: boolean): Promise<Review>;
  reviewState(session: SessionView): Promise<{ review: Review | null; held: boolean; problem?: string }>;
  closeFailedReview?(session: SessionView, review: Review): Promise<void>;
  pullRequest(id: string, number: number): PullRequest | undefined;
  autopilot(id: string, merge: boolean, watch: boolean, number: number): Promise<void>;
  complete(id: string): Promise<NonNullable<PRWorkflowProgress['completion']>>;
}

export class PRWorkflow {
  private readonly runner: Runner;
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
    if (!flow || !step || flow.index !== index || flow.number !== number) throw new Refused('This workflow step has changed.');
    const saved = await this.deps.workspace.setPRWorkflow(id, {
      ...flow, terminal: undefined, retry: true, status: 'working', line: PR_STEPS[step],
    }, flow);
    if (!saved) throw new Refused('This workflow step has changed.');
  }

  private async advance(): Promise<void> {
    const { workspace } = this.deps;
    const state = await workspace.state();
    if (!state.sessions.some(session => session.prWorkflow)) return;
    const records = await workspace.prWorkflowRecords();
    for (const session of state.sessions) {
      const stored = records[session.id];
      if (!stored) continue;
      // A merge is noted once, whatever step the workflow is on and after it has finished or stopped: the card
      // above the message box goes then, and the column says when.
      const merged = stored.mergedAt === undefined && stored.number !== undefined && this.deps.pullRequest(session.id, stored.number)?.state === 'merged';
      // One stored before instances had ids is given its id here, once, so its steps carry it from now on.
      const flow = merged || !stored.id ? { ...stored, id: stored.id ?? randomUUID(), ...(merged ? { mergedAt: Date.now() } : {}) } : stored;
      if (flow !== stored && !(await workspace.setPRWorkflow(session.id, flow, stored))) continue;
      if (flow.terminal) continue;
      const step = workflowSteps(flow.choices, flow.existing)[flow.index];
      if (!step && !flow.awaitingStart) continue;
      const save = async (change: Partial<PRWorkflowRecord>) => {
        const next = { ...flow, ...change };
        if (JSON.stringify(next) !== JSON.stringify(flow)) await workspace.setPRWorkflow(session.id, next, flow);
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
        await this.deps.autopilot(session.id, merge, watch, number);
        const record = await workspace.autopilot(session.id);
        if (!record?.runId) throw new Error('Autopilot did not start.');
        await save({ autopilotRun: record.runId, retry: undefined });
      };
      try {
        if (pr?.state === 'closed') {
          await save({ awaitingStart: false, status: 'failed', terminal: true, line: 'The pull request was closed.', form: undefined });
          continue;
        }
        if (flow.awaitingStart) {
          if (pr?.state === 'merged') await save({ awaitingStart: false, index: workflowSteps(flow.choices, flow.existing).length, line: 'The pull request was merged.' });
          continue;
        }
        if (step === 'draft' || step === 'open') {
          if (!flow.form) throw new Error('The pull request form is missing.');
          const opened = await this.deps.publish(session, { ...flow.form, draft: step === 'draft' }, flow.branch);
          await next({ ...opened, form: undefined });
        } else if (step === 'review') {
          if (flow.number !== undefined && !pr) continue;
          const { review, held, problem } = await this.deps.reviewState(session);
          if (flow.retry && review && (review.status !== 'done' || (review.reviewerId === flow.reviewerId && !problem))) {
            await save({ reviewerId: review.reviewerId, retry: undefined });
          } else if (!flow.reviewerId || flow.retry) {
            if (flow.retry && review && problem && held) {
              await this.deps.closeFailedReview?.(session, review);
            }
            if (session.state === 'running' || session.state === 'attention') continue;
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
          if (!pr) continue;
          if (pr.state === 'draft') await this.deps.ready(session, pr.url, flow.host);
          await next();
        } else if (flow.retry && (step === 'ci' || step === 'merge' || step === 'pipeline') && flow.number !== undefined) {
          if (!pr) continue;
          if (step !== 'pipeline' && pr.state === 'merged') { await next(); continue; }
          // A stopped watch can already be looking after the PR opened to repair its pipeline.
          const repair = step === 'pipeline' && flow.autopilotRun && ap?.number &&
            (ap.runId === flow.autopilotRun || ap.repairOf === flow.autopilotRun) ? ap.number : undefined;
          await startAutopilot(repair ?? flow.number, flow.choices.merge, flow.choices.pipeline);
        } else if (step === 'ci' && flow.number !== undefined) {
          if (pr?.state === 'merged') { await next(); continue; }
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
            continue;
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
}
