// Every session's pull request workflows, run on the workflow engine (Factories design, section 6: "The pull request
// workflow is the first workflow"). A workflow is a workflow of the built-in pull request workflow (shared/pr-workflow.ts),
// moved only by `workflowStep` through the one workflow runner (workflows/runner.ts); what each of its steps does is the
// pull request actions module's (pr-actions.ts), by the functions Kestrel always called for them. This class is what the
// runtime and the routes hold: it gives that module to the runner, nudges it when the session's world changes, and
// carries out the card's two controls, resume and cancel, as the engine's retry and stop.
//
// A session may have several workflows, one per request (design/workflow-dock/): each advances on its own, and is
// cancelled, resumed and started by its own id, never touching its siblings.
import { Refused } from '@kestrel/agent-contract/core';
import type { Workspace } from '../workspace.ts';
import { WorkflowsService } from '../workflows/service.ts';
import { WorkflowRunner } from '../workflows/runner.ts';
import { actionsOnlyHost } from '../workflows/actions-host.ts';
import { resumableStep, workflowFinished, workflowSteps } from '@kestrel/agent-contract/reviews';
import { findWorkflow, workflowLive } from './workflow-records.ts';
import { PRActions, type PRActionDeps } from './pr-actions.ts';
import { RequestActions, type RequestActionDeps } from './request-actions.ts';
import type { PRWorkflowRecord } from './pr-runs.ts';
import type { Run, RunData } from '@kestrel/agent-contract/workflows';
import { asked, startedOver, type PRRepair } from './repair.ts';
import { CancelCleanup } from './cancel-cleanup.ts';
import { prRecordOf } from './pr-runs.ts';
import type { Timers } from '../background/runner.ts';

export type { PRWorkflowRecord } from './pr-runs.ts';

interface Deps extends PRActionDeps, Partial<Pick<RequestActionDeps, 'prepare' | 'openRequest' | 'askToCommit' | 'branchWorking' | 'reviewReport' | 'publications'>> {
  /** The workflow runner to carry the workflows: the server's one. A test leaves it out and gets one of its own. */
  runner?: WorkflowRunner;
  /** What a cancelled workflow had under way could not be stopped, after several tries: the session is told. */
  cleanupFailed?(sessionId: string, reason: string): void;
  /** When a failed clean-up is tried again (tests). */
  cleanupTimers?: Timers;
}

/** Said when the user took the session over during a repair. */
export const TOOK_OVER = 'You took this session over while its agent was fixing the step. Try again when the workflow should go on.';

/** One workflow among a session's, for the controls' own bookkeeping. */
const keyOf = (sessionId: string, workflowId: string | undefined): string => JSON.stringify([sessionId, workflowId ?? null]);

export class PRWorkflow {
  private readonly runner: WorkflowRunner;
  private readonly ownRunner: boolean;
  /** Cancels being saved now: a second press waits for the same one. */
  private readonly cancelling = new Map<string, Promise<void>>();
  private readonly cleanup: CancelCleanup;
  private readonly offs: (() => void)[];

  private readonly deps: Deps;

  constructor(given: Deps) {
    // A repair's wait or round wakes the runner at its time (repair.ts).
    const deps: Deps = { ...given, wakeAt: (at) => this.runner.nudgeActionsIn(at - (given.now?.() ?? Date.now())) };
    this.deps = deps;
    this.ownRunner = !deps.runner;
    this.runner = deps.runner ?? new WorkflowRunner(new WorkflowsService(deps.workspace.workflows, deps.workspace.runs, async () => ({ roles: [], agents: [] })), actionsOnlyHost(), deps.workspace.background);
    const actions: PRActions = new PRActions({ ...deps, stopRun: (run, reason) => this.stopRun(run, reason), cleanUp: (id) => this.cleanup.owe(id) });
    this.cleanup = new CancelCleanup({
      registry: deps.workspace.background,
      ...(deps.cleanupTimers ? { timers: deps.cleanupTimers } : {}),
      stepUnderWay: (id) => actions.stepUnderWay(id),
      handBack: async (id) => {
        const run = await deps.workspace.runs.get(id);
        if (run?.lead) await deps.cancelOwned?.(run.lead, prRecordOf(run));
      },
      settled: async (id) => {
        await this.runner.actAtOnce(id, { type: 'note', data: { reviewerId: undefined, autopilotRun: undefined, cancellationPending: undefined, repair: undefined } });
      },
      failed: async (id, reason) => {
        const lead = (await deps.workspace.runs.get(id))?.lead;
        if (lead) deps.cleanupFailed?.(lead, reason);
      },
    });
    this.offs = [this.runner.useActions(actions), deps.workspace.onChange(() => this.nudge())];
    // The same steps as stages of any workflow of the account's (request-actions.ts), where the server can prepare a form.
    const { prepare, openRequest } = deps;
    if (prepare && openRequest) this.offs.push(this.runner.useActions(new RequestActions({ ...deps, prepare, openRequest })));
  }

  /** Something a workflow waits on may have changed (the session, its request, its review, its Autopilot). */
  nudge(): void {
    this.runner.nudgeActions();
  }

  async stop(): Promise<void> {
    for (const off of this.offs) off();
    await this.cleanup.close();
    if (this.ownRunner) await this.runner.close();
  }

  private async flowOf(id: string, workflowId: unknown, number?: unknown): Promise<PRWorkflowRecord | undefined> {
    return findWorkflow((await this.deps.workspace.prWorkflowLists())[id], workflowId, number);
  }

  /**
   * A person's Stop from Factories (a row, the selection bar, the run's page): the card's cancel when the session still
   * has the workflow, so what it owned is handed back; else, or when the record says it is finished while its run still
   * waits (stuck), the run is stopped on the engine directly, so nothing is left waiting for ever.
   */
  async stopRun(run: Run, reason: string): Promise<void> {
    const flow = run.lead ? await this.flowOf(run.lead, run.id) : undefined;
    if (run.lead && flow?.id && !flow.cancelled && !workflowFinished(flow)) return this.cancel(run.lead, run.id);
    const done = await this.runner.actAtOnce(run.id, { type: 'stop', reason, data: { cancelled: true, cancellationPending: true, awaitingStart: false, retry: undefined } });
    if (!done) throw new Refused('This workflow has changed.');
    this.cleanup.owe(run.id);
  }

  /** `workflowId` names the workflow; a caller from before several gives only the step and request number. */
  async resume(id: string, index: unknown, number: unknown, workflowId?: unknown, viaConnect = false): Promise<void> {
    const flow = await this.flowOf(id, workflowId, number);
    const step = resumableStep(flow);
    if (!flow?.id || flow.cancelled || !step || flow.index !== index || flow.number !== number) throw new Refused('This workflow step has changed.');
    // Who resumes decides the guard from here on: over Kestrel Connect it is set, and at this computer it is cleared, so
    // the step a device was refused ("Mark it complete at a computer") goes through when resumed here.
    await this.runner.act(flow.id, { type: 'retry', data: { retry: true, connectGuard: viaConnect ? true : undefined, ...(flow.repair ? { repair: startedOver(flow.repair) as unknown as RunData[string] } : {}) } }).catch(() => {
      throw new Refused('This workflow step has changed.');
    });
  }

  /**
   * The user's one-time choice to let one commit past the pre-push hook that refused it. It answers the question on the
   * card: the check it names and the commit have to be the ones asked about, and the hook the choice is bound to is the
   * one on the record, never one the caller names. Only the user's own request reaches this; no agent tool does. It sets
   * the workflow going again, so where it was answered decides the guard of Mark complete, as for `resume`.
   */
  async skipCheck(id: string, workflowId: unknown, checkId: unknown, commit: unknown, viaConnect = false): Promise<void> {
    const flow = typeof workflowId === 'string' ? await this.flowOf(id, workflowId) : undefined;
    const repair = flow?.repair;
    const asked = repair?.question?.check;
    const hook = repair?.check?.hook;
    if (!flow?.id || flow.cancelled || flow.terminal || !repair || !asked || !hook || asked.id !== checkId || asked.commit !== commit) throw new Refused('This question has changed. Look at the card again.');
    const { question: _question, ...rest } = repair;
    const next: PRRepair = { ...rest, skip: { id: asked.id, commit: asked.commit, hook } };
    await this.runner.act(flow.id, { type: 'retry', data: { retry: true, connectGuard: viaConnect ? true : undefined, repair: next as unknown as RunData[string] } }).catch(() => {
      throw new Refused('This question has changed. Look at the card again.');
    });
  }

  /** The user wrote to the session, or stopped it, while its agent repaired a step: the repair is theirs until they say. */
  async tookOver(sessionId: string): Promise<void> {
    for (const flow of (await this.deps.workspace.prWorkflowLists())[sessionId] ?? []) {
      if (!flow.id || flow.cancelled || flow.terminal || !flow.repair?.round) continue;
      const step = workflowSteps(flow.choices, flow.existing)[flow.index];
      if (!step) continue;
      const { line, repair } = asked(flow.repair, TOOK_OVER, { now: this.deps.now?.() ?? Date.now() }, { takenOver: true });
      await this.runner.act(flow.id, { type: 'action', stage: step, result: { outcome: 'waiting', wait: { line, tone: 'needs-you' }, data: { repair: repair as unknown as RunData[string] } } }).catch(() => null);
    }
  }

  /**
   * The card's red control: the remaining steps stop at once (a host call already under way may still finish; what it
   * did is kept without re-opening the workflow). Answered once that is stored: no later step starts after it. What the
   * workflow owns of the session (its review rounds, its Autopilot, its agent's turn) is handed back right after, with
   * nobody waiting (cancel-cleanup.ts). Asked again, by a second press or by a computer that never heard the answer, it
   * answers the same.
   */
  cancel(id: string, expectedId: unknown): Promise<void> {
    if (typeof expectedId !== 'string') return Promise.reject(new Refused('This workflow has changed.'));
    const key = keyOf(id, expectedId);
    const under = this.cancelling.get(key);
    if (under) return under;
    const cancelled = this.cancelNow(id, expectedId).finally(() => this.cancelling.delete(key));
    this.cancelling.set(key, cancelled);
    return cancelled;
  }

  private async cancelNow(id: string, expectedId: string): Promise<void> {
    const flow = await this.flowOf(id, expectedId);
    if (!flow?.id || flow.skipped) throw new Refused('This workflow has changed.');
    if (!flow.cancelled) {
      if (workflowFinished(flow)) throw new Refused('This workflow has already finished.');
      const data = { cancelled: true, cancellationPending: true, awaitingStart: false, retry: undefined, endedByUserAt: this.deps.now?.() ?? Date.now() };
      // A workflow that stopped on a failure is stopped already: it is marked cancelled, keeping its line.
      const event = flow.terminal ? ({ type: 'note', data } as const) : ({ type: 'stop', reason: 'Workflow cancelled', data } as const);
      const done = await this.runner.actAtOnce(flow.id, event).catch((error: unknown) => {
        throw error instanceof Refused ? new Refused('This workflow has changed.') : error;
      });
      if (!done) throw new Refused('This workflow has changed.');
    } else if (!workflowLive(flow)) return;
    this.cleanup.owe(flow.id, true);
  }
}
