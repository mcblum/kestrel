// The pull request workflow's actions (Factories design, section 6), carried out for the workflows of the built-in pull
// request workflow (shared/pr-workflow.ts) by the functions Kestrel always called for them (`PRActionDeps`, given by the
// runtime): publish a request (a draft, or open), start or check its review, mark it ready, start and follow Autopilot
// on its checks, its merge and the target branch's pipeline, wait for a person's merge, mark the session complete.
//
// What each step does is decided here, each pass, as it always was; what comes of it goes to the engine as an event
// (`eventOf`): a step done moves the workflow on along its route, a step that waits on the outside world says how it
// stands, a step that cannot go on stops it with its own words. The engine never sees a pull request; this module never
// chooses the next step. Besides the step under way it notes, once, when a request merged (at any step, and after the
// workflow ended), stops a workflow whose request was closed, finishes one still waiting for its start whose request
// merged, and hands back what a cancelled workflow owned (its review rounds and Autopilot).
//
// What a session has only one of (its review, its Autopilot) is held by one workflow at a time: another waits, and says
// so. A session's workflows are looked at in the order they started, each after the one before has been written.
import { Refused } from '@kestrel/agent-contract/core';
import type { SessionView } from '@kestrel/agent-contract/core';
import type { Workspace } from '../workspace.ts';
import { isWanted } from '@kestrel/agent-contract/reviews';
import { PR_STEPS, type PRStep, workflowActive, workflowSignature, workflowSteps, workflowViewRevision, type PRWorkflowProgress } from '@kestrel/agent-contract/reviews';
import type { Run, RunData, RunEvent } from '@kestrel/agent-contract/workflows';
import type { WorkflowActions } from '../workflows/runner.ts';
import { PR_CONTROL_REFUSAL } from '@kestrel/agent-contract/reviews';
import { isPRRun, prRecordOf, type PRWorkflowRecord } from './pr-runs.ts';
import { CommitRequired, type PRForm } from './create.ts';
import type { PullRequest } from '@kestrel/agent-contract/core';
import type { Review } from '@kestrel/factories';
import type { HostKind } from '@kestrel/agent-contract/core';

export interface PRActionDeps {
  workspace: Workspace;
  publish(session: SessionView, form: PRForm, branch?: string): Promise<{ number: number; host: HostKind }>;
  ready(session: SessionView, url: string, host: HostKind): Promise<void>;
  /** Start the session's review for `flow`, with its choices (ask before fixing, merge after). */
  review(session: SessionView, comment: boolean, flow: PRWorkflowRecord): Promise<Review>;
  reviewState(session: SessionView, savedReviewer?: string): Promise<{ review: Review | null; held: boolean; savedFindings?: boolean; problem?: string }>;
  resumeReview?(session: SessionView, review: Review, number?: number): Promise<void>;
  closeFailedReview?(session: SessionView, review: Review): Promise<void>;
  pullRequest(id: string, number: number): PullRequest | undefined;
  autopilot(id: string, merge: boolean, watch: boolean, number: number, workflowId?: string): Promise<string | void>;
  cancelOwned?(id: string, flow: PRWorkflowRecord): Promise<void>;
  /** A person's Stop of the run from Factories: the card's cancel (workflow.ts, `stopRun`). */
  stopRun?(run: Run, reason: string): Promise<void>;
  /** `connectGuard`: the workflow was started or resumed over Kestrel Connect, so the device's rule applies. */
  complete(id: string, connectGuard: boolean): Promise<NonNullable<PRWorkflowProgress['completion']>>;
}

/** Waiting for a sibling: what its step says meanwhile. */
const WAIT_REVIEW = 'Waiting for the review of another pull request of this session to finish.';
const waitAutopilot = (number: number | undefined) => `Waiting for Autopilot to finish with ${number === undefined ? 'another pull request' : `#${number}`}.`;

/** What the record says that the row keeps as its own state rather than as data. */
const SHOWN = new Set(['id', 'index', 'status', 'line', 'terminal']);

/** The data a change makes to a record: each key whose value changed, a removed one as undefined. */
function dataChange(flow: PRWorkflowRecord, next: PRWorkflowRecord): RunData | undefined {
  const change: RunData = {};
  const keys = new Set([...Object.keys(flow), ...Object.keys(next)]);
  for (const key of keys) {
    if (SHOWN.has(key)) continue;
    const a = (flow as unknown as RunData)[key];
    const b = (next as unknown as RunData)[key];
    if (JSON.stringify(a) !== JSON.stringify(b)) change[key] = b;
  }
  return Object.keys(change).length > 0 ? change : undefined;
}

/**
 * The event a change to a workflow's record is, for the engine: stopped and terminal is a stop with its line; one still
 * waiting for its start whose request merged is finished; the next step is the step done; anything else is the step
 * waiting on the outside world, saying the record's status and line.
 */
export function eventOf(flow: PRWorkflowRecord, next: PRWorkflowRecord, stage: string | null): RunEvent | null {
  const data = dataChange(flow, next);
  if (next.terminal && !flow.terminal) return { type: 'stop', reason: next.line, ...(data ? { data } : {}) };
  if (flow.awaitingStart && next.awaitingStart === false && next.index >= workflowSteps(next.choices, next.existing).length) return { type: 'finish', reason: next.line, ...(data ? { data } : {}) };
  if (!stage) return data ? { type: 'note', data } : null;
  if (next.index === flow.index + 1) return { type: 'action', stage, result: { outcome: 'done', ...(data ? { data } : {}) } };
  const tone = next.status === 'needs your input' ? 'needs-you' : next.status === 'failed' ? 'failed' : 'working';
  return { type: 'action', stage, result: { outcome: 'waiting', wait: { line: next.line, tone }, ...(data ? { data } : {}) } };
}

export class PRActions implements WorkflowActions {
  constructor(private readonly deps: PRActionDeps) {}

  handles(run: Run): boolean {
    return isPRRun(run);
  }

  controlRefusal(): string {
    return PR_CONTROL_REFUSAL;
  }

  async stopRun(run: Run, reason: string): Promise<void> {
    if (!this.deps.stopRun) throw new Refused(PR_CONTROL_REFUSAL);
    await this.deps.stopRun(run, reason);
  }

  /** A change that alters what the workflow shows raises its view revision by one, whoever made it. */
  written(before: Run, after: Run): Run {
    const prior = prRecordOf(before);
    if (workflowSignature(prior) === workflowSignature(prRecordOf(after))) return after;
    return { ...after, data: { ...after.data, viewRevision: workflowViewRevision(prior) + 1 } };
  }

  async pass(runs: readonly Run[], send: (id: string, event: RunEvent) => Promise<Run | null>): Promise<void> {
    const state = await this.deps.workspace.state();
    const byLead = new Map<string, Run[]>();
    for (const run of runs) if (run.lead) byLead.set(run.lead, [...(byLead.get(run.lead) ?? []), run]);
    for (const session of state.sessions) {
      const ids = (byLead.get(session.id) ?? []).sort((a, b) => a.startedAt - b.startedAt || (a.id < b.id ? -1 : 1)).map((run) => run.id);
      for (const id of ids) await this.look(session, id, send);
    }
  }

  /** The session's workflows as they are stored now, oldest first. */
  private async listOf(sessionId: string): Promise<PRWorkflowRecord[]> {
    return (await this.deps.workspace.prWorkflowLists())[sessionId] ?? [];
  }

  private async runOf(id: string): Promise<Run | null> {
    return this.deps.workspace.runs.get(id);
  }

  /** One workflow looked at once: read as stored now, after its elders in the session have been written. */
  private async look(session: SessionView, id: string, send: (id: string, event: RunEvent) => Promise<Run | null>): Promise<void> {
    let run = await this.runOf(id);
    if (!run) return;
    let flow = prRecordOf(run);
    const list = await this.listOf(session.id);
    const note = (data: RunData) => send(id, { type: 'note', data }).catch(() => null);
    if (flow.cancelled) {
      if (!flow.cancellationPending && !flow.reviewerId && !flow.autopilotRun) return;
      await this.deps.cancelOwned?.(session.id, flow);
      await note({ reviewerId: undefined, autopilotRun: undefined, cancellationPending: undefined });
      return;
    }
    // A merge is noted once, whatever step the workflow is on and after it has finished or stopped: the card above the
    // message box goes then, and the column says when.
    if (flow.mergedAt === undefined && flow.number !== undefined && this.deps.pullRequest(session.id, flow.number)?.state === 'merged') {
      run = (await note({ mergedAt: Date.now() })) ?? run;
      flow = prRecordOf(run);
    }
    const at = run.at;
    const before = flow;
    const save = async (change: Partial<PRWorkflowRecord>) => {
      const next = { ...before, ...change } as PRWorkflowRecord;
      if (JSON.stringify(next) === JSON.stringify(before)) return;
      const event = eventOf(before, next, at);
      if (event) await send(id, event).catch(() => undefined);
    };
    if (flow.terminal) return;
    const steps = workflowSteps(flow.choices, flow.existing);
    const step = steps[flow.index];
    if (!step && !flow.awaitingStart) return;
    const following = steps[flow.index + 1];
    // Whether it is still this workflow's to carry out: a cancel made meanwhile is never undone by a host call.
    const still = async () => {
      const now = await this.runOf(flow.id!);
      return !!now && !prRecordOf(now).cancelled;
    };
    return advanceStep(this.deps, { session, flow, step, followingLine: following ? PR_STEPS[following] : 'Workflow complete', list, save, still });
  }
}

/** What one look at a step is given: the step itself and what follows it are the caller's to say (its route, or its definition). */
export interface StepContext {
  session: SessionView;
  flow: PRWorkflowRecord;
  /** The step carried out or looked at; undefined only for a pull request workflow still waiting for its start. */
  step: PRStep | undefined;
  /** The line the record says once the step is done. */
  followingLine: string;
  /** The session's other pull request workflows: what they hold of the session (its review, its Autopilot), this waits for. */
  list: readonly PRWorkflowRecord[];
  save(change: Partial<PRWorkflowRecord>): Promise<void>;
  /** Whether it is still this run's to carry out: a cancel or stop made meanwhile is never undone by a host call. */
  still(): Promise<boolean>;
  prepare?(): Promise<{ form: PRForm; branch: string }>;
  commit?(reason: string): Promise<void>;
}

/**
 * The step a run is at, carried out or looked at, as the pull request workflow always did it: the one implementation of
 * the request actions, for the built-in workflow (`PRActions`) and for a request action in any other (request-actions.ts).
 * A step done saves the next index; anything else saves how it stands.
 */
export async function advanceStep(deps: PRActionDeps, ctx: StepContext): Promise<void> {
  const { workspace } = deps;
  const { session, flow, step, list, save, still } = ctx;
  // The session's other workflows that still run: what they hold of the session, this one waits for.
  const siblings = list.filter((other) => other.id !== flow.id && !other.cancelled && workflowActive(other));
  const next = (change: Partial<PRWorkflowRecord> = {}) => save({ retry: undefined, ...change, index: flow.index + 1, status: 'working', line: ctx.followingLine });
  const needs = (line: string) => save({ status: 'needs your input', line });
  const blocked = (stop: { notify: boolean; why: string } | undefined) => (stop?.notify ? save({ status: 'failed', line: stop.why }) : needs(stop?.why ?? 'Autopilot was turned off.'));
  const pr = flow.number === undefined ? undefined : deps.pullRequest(session.id, flow.number);
  // An earlier workflow in the same pass may already have started or updated the session's Autopilot.
  const ap = await workspace.autopilot(session.id);
  const requestAutopilot = ap && ((ap.runId === flow.autopilotRun && flow.autopilotRun !== undefined) || ap.number === flow.number) ? ap : undefined;
  // The session's Autopilot, while a sibling's run (or a round repairing it) has it.
  const apHolder = isWanted(ap) ? siblings.find((other) => other.autopilotRun && (ap.runId === other.autopilotRun || ap.repairOf === other.autopilotRun)) : undefined;
  const startAutopilot = async (number: number, merge: boolean, watch: boolean) => {
    if (apHolder) return save({ status: 'working', line: waitAutopilot(apHolder.number) });
    const started = await deps.autopilot(session.id, merge, watch, number, flow.id);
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
      const prepared = flow.form ? { form: flow.form, branch: flow.branch } : await ctx.prepare?.();
      if (!prepared) throw new Error('The pull request form is missing.');
      if (!(await still())) return;
      const opened = await deps.publish(session, { ...prepared.form, draft: step === 'draft' }, prepared.branch);
      await next({ ...opened, branch: prepared.branch, title: prepared.form.title, form: undefined });
    } else if (step === 'review') {
      if (flow.number !== undefined && !pr) return;
      // One review of the session at a time: another workflow's review is waited for, never taken over.
      if ((!flow.reviewerId || flow.retry) && siblings.some((other) => other.reviewerId && workflowSteps(other.choices, other.existing)[other.index] === 'review')) {
        await save({ status: 'working', line: WAIT_REVIEW });
        return;
      }
      const { review, held, problem, savedFindings } = await deps.reviewState(session, flow.reviewerId);
      if (!(await still())) return;
      if (flow.retry && savedFindings && flow.reviewerId !== review?.reviewerId) {
        throw new Error('The workflow review is no longer available.');
      }
      if (flow.retry && review && review.reviewerId === flow.reviewerId && problem && (review.verification || review.lastCard)) {
        // Never dismiss an outstanding choice or start from round one after a submission.
        if (held) {
          await save({ status: 'needs your input', line: 'Resolve the review findings to continue.', retry: undefined });
          return;
        }
        if (session.state === 'running' || session.state === 'attention') return;
        if (!deps.resumeReview) throw new Error(problem);
        await deps.resumeReview(session, review, flow.number);
        await save({ status: 'working', line: PR_STEPS.review, retry: undefined });
      } else if (flow.retry && review && (review.status !== 'done' || (review.reviewerId === flow.reviewerId && !problem))) {
        await save({ reviewerId: review.reviewerId, retry: undefined });
      } else if (!flow.reviewerId || flow.retry) {
        if (flow.retry && review && review.reviewerId === flow.reviewerId && problem && held) await deps.closeFailedReview?.(session, review);
        if (!(await still()) || session.state === 'running' || session.state === 'attention') return;
        const started = await deps.review(session, flow.number !== undefined, flow);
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
      if (pr.state === 'draft') await deps.ready(session, pr.url, flow.host);
      await next();
    } else if (flow.retry && (step === 'ci' || step === 'merge' || step === 'pipeline') && flow.number !== undefined) {
      if (!pr) return;
      if (step !== 'pipeline' && pr.state === 'merged') {
        await next();
        return;
      }
      // A stopped watch can already be looking after the PR opened to repair its pipeline.
      const repair = step === 'pipeline' && flow.autopilotRun && ap?.number && (ap.runId === flow.autopilotRun || ap.repairOf === flow.autopilotRun) ? ap.number : undefined;
      await startAutopilot(repair ?? flow.number, flow.choices.merge, flow.choices.pipeline);
    } else if (step === 'ci' && flow.number !== undefined) {
      if (pr?.state === 'merged') {
        await next();
        return;
      }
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
      // An unattended run reaches its merge stage with Autopilot watching only: it may merge from here on.
      else if (flow.choices.unattended && flow.choices.merge && flow.number !== undefined && !requestAutopilot?.merge) await startAutopilot(flow.number, true, flow.choices.pipeline);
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
      await next({ completion: await deps.complete(session.id, flow.connectGuard === true) });
    }
  } catch (error) {
    if (error instanceof CommitRequired && ctx.commit) return ctx.commit(error.message);
    await save({ status: 'failed', terminal: true, line: error instanceof Error ? error.message : String(error) });
  }
}
