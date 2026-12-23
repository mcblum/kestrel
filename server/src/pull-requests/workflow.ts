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
import { resumableStep, workflowFinished } from '@kestrel/agent-contract/reviews';
import { findWorkflow } from './workflow-records.ts';
import { PRActions, type PRActionDeps } from './pr-actions.ts';
import { RequestActions, type RequestActionDeps } from './request-actions.ts';
import type { PRWorkflowRecord } from './pr-runs.ts';
import type { Run } from '@kestrel/agent-contract/workflows';

export type { PRWorkflowRecord } from './pr-runs.ts';

interface Deps extends PRActionDeps, Partial<Pick<RequestActionDeps, 'prepare' | 'openRequest' | 'askToCommit' | 'branchWorking' | 'reviewReport' | 'publications'>> {
  /** The clock a cancellation is stamped with (`endedByUserAt`); a test gives its own. */
  now?: () => number;
  /** The workflow runner to carry the workflows: the server's one. A test leaves it out and gets one of its own. */
  runner?: WorkflowRunner;
}

/** One workflow among a session's, for the controls' own bookkeeping. */
const keyOf = (sessionId: string, workflowId: string | undefined): string => JSON.stringify([sessionId, workflowId ?? null]);

export class PRWorkflow {
  private readonly runner: WorkflowRunner;
  private readonly ownRunner: boolean;
  private readonly cancelling = new Set<string>();
  private readonly offs: (() => void)[];

  constructor(private readonly deps: Deps) {
    this.ownRunner = !deps.runner;
    this.runner = deps.runner ?? new WorkflowRunner(new WorkflowsService(deps.workspace.workflows, deps.workspace.runs, async () => ({ roles: [], agents: [] })), actionsOnlyHost(), deps.workspace.background);
    this.offs = [this.runner.useActions(new PRActions({ ...deps, stopRun: (run, reason) => this.stopRun(run, reason) })), deps.workspace.onChange(() => this.nudge())];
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
    const done = await this.runner.act(run.id, { type: 'stop', reason, data: { cancelled: true, cancellationPending: true, awaitingStart: false, retry: undefined } });
    if (!done) throw new Refused('This workflow has changed.');
    await this.runner.actionsNow();
  }

  /** `workflowId` names the workflow; a caller from before several gives only the step and request number. */
  async resume(id: string, index: unknown, number: unknown, workflowId?: unknown, viaConnect = false): Promise<void> {
    const flow = await this.flowOf(id, workflowId, number);
    const step = resumableStep(flow);
    if (!flow?.id || flow.cancelled || !step || flow.index !== index || flow.number !== number) throw new Refused('This workflow step has changed.');
    // Who resumes decides the guard from here on: over Kestrel Connect it is set, and at this computer it is cleared, so
    // the step a device was refused ("Mark it complete at a computer") goes through when resumed here.
    await this.runner.act(flow.id, { type: 'retry', data: { retry: true, connectGuard: viaConnect ? true : undefined } }).catch(() => {
      throw new Refused('This workflow step has changed.');
    });
  }

  /**
   * The card's red control: the remaining steps stop at once (a host call already under way may still finish; what it
   * did is kept without re-opening the workflow), then what the workflow owns of the session (its review rounds, its
   * Autopilot) is handed back, by the actions module's next pass, which this waits for.
   */
  async cancel(id: string, expectedId: unknown): Promise<void> {
    if (typeof expectedId !== 'string') throw new Refused('This workflow has changed or is being cancelled.');
    const key = keyOf(id, expectedId);
    if (this.cancelling.has(key)) throw new Refused('This workflow has changed or is being cancelled.');
    this.cancelling.add(key);
    try {
      const flow = await this.flowOf(id, expectedId);
      if (!flow?.id || flow.skipped) throw new Refused('This workflow has changed.');
      if (!flow.cancelled) {
        if (workflowFinished(flow)) throw new Refused('This workflow has already finished.');
        const data = { cancelled: true, cancellationPending: true, awaitingStart: false, retry: undefined, endedByUserAt: this.deps.now?.() ?? Date.now() };
        // A workflow that stopped on a failure is stopped already: it is marked cancelled, keeping its line.
        const event = flow.terminal ? ({ type: 'note', data } as const) : ({ type: 'stop', reason: 'Workflow cancelled', data } as const);
        const done = await this.runner.act(flow.id, event).catch((error: unknown) => {
          throw error instanceof Refused ? new Refused('This workflow has changed.') : error;
        });
        if (!done) throw new Refused('This workflow has changed.');
      }
      // The pass under way (a host call in flight) ends first; the next hands back what the workflow owned.
      await this.runner.actionsNow();
    } finally {
      this.cancelling.delete(key);
    }
  }
}
