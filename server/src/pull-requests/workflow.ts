import { randomUUID } from 'node:crypto';
import { Refused } from '../refused.ts';
import type { SessionView } from '../model.ts';
import type { Workspace } from '../workspace.ts';
import { Runner } from '../background/runner.ts';
import { PR_STEPS, resumableStep, workflowActive, workflowFinished, workflowSteps, type PRWorkflowProgress } from '../shared/pr-workflow.ts';
import { isWanted } from '../shared/autopilot.ts';
import { findWorkflow } from './workflow-records.ts';
import type { PRForm } from './create.ts';
import type { PullRequest } from '../shared/details.ts';
import type { Review } from '../shared/worktree-guests.ts';
import type { HostKind } from '../shared/host-terms.ts';

export interface PRWorkflowRecord extends PRWorkflowProgress {
  form?: PRForm;
  branch?: string;
  number?: number;
  host?: HostKind;
  autopilotRun?: string;
  terminal?: true;
  retry?: true;
  skipped?: true;
  cancelled?: true;
  cancellationPending?: true;
  /** Started or resumed over Kestrel Connect: its Mark session complete touches only what that device may (runtime.ts). */
  connectGuard?: true;
}

interface Deps {
  workspace: Workspace;
  publish(session: SessionView, form: PRForm, branch?: string): Promise<{ number: number; host: HostKind }>;
  ready(session: SessionView, url: string, host: HostKind): Promise<void>;
  /** Start the session's review for `flow`, with its choices (ask before fixing, merge after). */
  review(session: SessionView, comment: boolean, flow: PRWorkflowRecord): Promise<Review>;
  reviewState(session: SessionView): Promise<{ review: Review | null; held: boolean; problem?: string }>;
  closeFailedReview?(session: SessionView, review: Review): Promise<void>;
  pullRequest(id: string, number: number): PullRequest | undefined;
  autopilot(id: string, merge: boolean, watch: boolean, number: number, workflowId?: string): Promise<string | void>;
  cancelOwned?(id: string, flow: PRWorkflowRecord): Promise<void>;
  /** `connectGuard`: the workflow was started or resumed over Kestrel Connect, so the device's rule applies. */
  complete(id: string, connectGuard: boolean): Promise<NonNullable<PRWorkflowProgress['completion']>>;
}

/** One workflow among a session's, for the runner's own bookkeeping. */
const keyOf = (sessionId: string, workflowId: string | undefined): string => JSON.stringify([sessionId, workflowId ?? null]);

/** Waiting for a sibling: what its step says meanwhile. */
const WAIT_REVIEW = 'Waiting for the review of another pull request of this session to finish.';
const waitAutopilot = (number: number | undefined) => `Waiting for Autopilot to finish with ${number === undefined ? 'another pull request' : `#${number}`}.`;

/**
 * Runs every session's pull request workflows. A session may have several, one per request (design/workflow-dock/):
 * each advances on its own, and is cancelled, resumed and started by its own id, never touching its siblings. What a
 * session has only one of (its review, its Autopilot) is held by one workflow at a time: another waits, and says so.
 */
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

  private async flowOf(id: string, workflowId: unknown, number?: unknown): Promise<PRWorkflowRecord | undefined> {
    return findWorkflow((await this.deps.workspace.prWorkflowLists())[id], workflowId, number);
  }

  /** `workflowId` names the workflow; a caller from before several gives only the step and request number. */
  async resume(id: string, index: unknown, number: unknown, workflowId?: unknown, viaConnect = false): Promise<void> {
    const flow = await this.flowOf(id, workflowId, number);
    const step = resumableStep(flow);
    if (!flow || flow.cancelled || !step || flow.index !== index || flow.number !== number) throw new Refused('This workflow step has changed.');
    // Who resumes decides the guard from here on: over Kestrel Connect it is set, and at this computer it is cleared, so
    // the step a device was refused ("Mark it complete at a computer") goes through when resumed here.
    const saved = await this.deps.workspace.setPRWorkflow(id, {
      ...flow, terminal: undefined, retry: true, status: 'working', line: PR_STEPS[step], connectGuard: viaConnect ? true : undefined,
    }, flow);
    if (!saved) throw new Refused('This workflow step has changed.');
  }

  async cancel(id: string, expectedId: unknown): Promise<void> {
    if (typeof expectedId !== 'string') throw new Refused('This workflow has changed or is being cancelled.');
    const key = keyOf(id, expectedId);
    if (this.cancelling.has(key)) throw new Refused('This workflow has changed or is being cancelled.');
    this.cancelling.add(key);
    try {
      const { workspace } = this.deps;
      for (;;) {
        const flow = await this.flowOf(id, expectedId);
        if (!flow || flow.skipped) throw new Refused('This workflow has changed.');
        if (flow.cancelled) break;
        if (workflowFinished(flow)) throw new Refused('This workflow has already finished.');
        if (await workspace.setPRWorkflow(id, {
          ...flow, terminal: true, cancelled: true, cancellationPending: true, awaitingStart: false, retry: undefined,
          status: 'failed',
          line: 'Workflow cancelled',
        }, flow)) break;
      }
      // A host call already in flight may still finish. Its receipt is recorded without re-opening the workflow.
      await this.active.get(key);
      const cancelled = await this.flowOf(id, expectedId);
      if (cancelled) await this.cleanCancelled(id, cancelled);
    } finally {
      this.cancelling.delete(key);
    }
  }

  private async cleanCancelled(id: string, flow: PRWorkflowRecord): Promise<void> {
    if (!flow.cancellationPending && !flow.reviewerId && !flow.autopilotRun) return;
    await this.deps.cancelOwned?.(id, flow);
    const saved = await this.flowOf(id, flow.id);
    if (saved?.cancelled) {
      await this.deps.workspace.setPRWorkflow(id, { ...saved, reviewerId: undefined, autopilotRun: undefined, cancellationPending: undefined }, saved);
    }
  }

  private async advance(): Promise<void> {
    const { workspace } = this.deps;
    const state = await workspace.state();
    const lists = await workspace.prWorkflowLists();
    for (const session of state.sessions) {
      for (const flow of lists[session.id] ?? []) {
        const key = keyOf(session.id, flow.id);
        if (this.cancelling.has(key)) continue;
        const step = this.advanceFlow(session, flow);
        this.active.set(key, step);
        try { await step; }
        finally { this.active.delete(key); }
      }
    }
  }

  /** `seen` is the workflow as this pass listed it: read again, by its id (or, stored before ids, as it was). */
  private async advanceFlow(session: SessionView, seen: PRWorkflowRecord): Promise<void> {
    const { workspace } = this.deps;
    const list = (await workspace.prWorkflowLists())[session.id] ?? [];
    const stored = seen.id ? list.find(flow => flow.id === seen.id) : list.find(flow => JSON.stringify(flow) === JSON.stringify(seen));
    if (!stored || this.cancelling.has(keyOf(session.id, stored.id))) return;
    if (stored.cancelled) return this.cleanCancelled(session.id, stored);
    // A merge is noted once, whatever step the workflow is on and after it has finished or stopped: the card
    // above the message box goes then, and the column says when.
    const merged = stored.mergedAt === undefined && stored.number !== undefined && this.deps.pullRequest(session.id, stored.number)?.state === 'merged';
    // One stored before instances had ids is given its id here, once, so its steps carry it from now on.
    const flow = merged || !stored.id ? { ...stored, id: stored.id ?? randomUUID(), ...(merged ? { mergedAt: Date.now() } : {}) } : stored;
    if (flow !== stored && !(await workspace.setPRWorkflow(session.id, flow, stored))) return;
    const key = keyOf(session.id, flow.id);
    if (flow.terminal || this.cancelling.has(key)) return;
    const step = workflowSteps(flow.choices, flow.existing)[flow.index];
    if (!step && !flow.awaitingStart) return;
    // The session's other workflows that still run: what they hold of the session, this one waits for.
    const siblings = list.filter(other => other.id !== flow.id && !other.cancelled && workflowActive(other));
    const save = async (change: Partial<PRWorkflowRecord>) => {
      const next = { ...flow, ...change };
      if (JSON.stringify(next) === JSON.stringify(flow) || await workspace.setPRWorkflow(session.id, next, flow)) return;
      const cancelled = await this.flowOf(session.id, flow.id);
      if (cancelled?.cancelled) {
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
    // An earlier workflow in the same pass may already have started or updated the session's Autopilot.
    const ap = await workspace.autopilot(session.id);
    const requestAutopilot = ap && (ap.runId === flow.autopilotRun && flow.autopilotRun !== undefined || ap.number === flow.number) ? ap : undefined;
    // The session's Autopilot, while a sibling's run (or a round repairing it) has it.
    const apHolder = isWanted(ap) ? siblings.find(other => other.autopilotRun && (ap.runId === other.autopilotRun || ap.repairOf === other.autopilotRun)) : undefined;
    const startAutopilot = async (number: number, merge: boolean, watch: boolean) => {
      if (apHolder) return save({ status: 'working', line: waitAutopilot(apHolder.number) });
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
        await next({ ...opened, title: flow.form.title, form: undefined });
      } else if (step === 'review') {
        if (flow.number !== undefined && !pr) return;
        // One review of the session at a time: another workflow's review is waited for, never taken over.
        if ((!flow.reviewerId || flow.retry) && siblings.some(other => other.reviewerId && workflowSteps(other.choices, other.existing)[other.index] === 'review')) {
          await save({ status: 'working', line: WAIT_REVIEW });
          return;
        }
        const { review, held, problem } = await this.deps.reviewState(session);
        if (this.cancelling.has(key)) return;
        if (flow.retry && review && (review.status !== 'done' || (review.reviewerId === flow.reviewerId && !problem))) {
          await save({ reviewerId: review.reviewerId, retry: undefined });
        } else if (!flow.reviewerId || flow.retry) {
          if (flow.retry && review && problem && held) {
            await this.deps.closeFailedReview?.(session, review);
          }
          if (this.cancelling.has(key) || session.state === 'running' || session.state === 'attention') return;
          const started = await this.deps.review(session, flow.number !== undefined, flow);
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
        else if (apHolder) await save({ status: 'working', line: waitAutopilot(apHolder.number) });
        else if (requestAutopilot?.stopped) await blocked(requestAutopilot.stopped);
        else if (requestAutopilot?.merge) await save({ status: 'working', line: PR_STEPS.merge });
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
        await next({ completion: await this.deps.complete(session.id, flow.connectGuard === true) });
      }
    } catch (error) {
      await save({ status: 'failed', terminal: true, line: error instanceof Error ? error.message : String(error) });
    }
  }
}
