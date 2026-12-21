// A workflow stage carried out (shared/workflow-chain.ts; Factories design, section 15, "A workflow stage"): the run of
// the other workflow is started once per try of the stage (`WorkflowRunner.startChained`, which checks the factory, the
// depth and the runs under way), kept under `data.chained`, and then either the stage passes at once (it hands over)
// or the run waits on the other one, its time not counted, and passes when that one ends or fails when it stops. Like
// every action, what came of it goes back to the engine as an event; nothing here chooses a stage.
import { attemptOf, endedFailed, type Run, type RunEvent } from '@kestrel/agent-contract/shared/workflow-run';
import { stageKind, type FactoryCall, type WorkflowCall } from '@kestrel/agent-contract/shared/workflow';
import { chainText, chainWaitLine } from '@kestrel/agent-contract/shared/workflow-chain';
import { requestHandedLine, requestWaitLine } from '@kestrel/agent-contract/shared/factory-requests';
import type { WorkflowActions } from './runner.ts';

interface ChainHost {
  startChained(parent: Run, stage: string): Promise<Run>;
  runOf(id: string): Promise<Run | null>;
  /** A request stage's request to another factory (factories/requests.ts `send`): the arrival it became. */
  sendRequest(run: Run, stage: string, words: string): Promise<{ arrival: string; factoryName: string }>;
}

const live = (run: Pick<Run, 'state'>): boolean => run.state === 'running' || run.state === 'waiting';

/** The workflow stage a run is at, with its call. */
function callAt(run: Run): { stage: string; name: string; call: WorkflowCall } | null {
  const stage = run.at ? run.def.stages[run.at] : undefined;
  if (!run.at || !stage || stageKind(stage.does) !== 'workflow') return null;
  return { stage: run.at, name: stage.name, call: stage.does as WorkflowCall };
}

/** The request stage a run is at, with its call. */
function requestAt(run: Run): { stage: string; name: string; prompt: string; call: FactoryCall } | null {
  const stage = run.at ? run.def.stages[run.at] : undefined;
  if (!run.at || !stage || stageKind(stage.does) !== 'request') return null;
  return { stage: run.at, name: stage.name, prompt: stage.prompt, call: stage.does as FactoryCall };
}

/** The requests a run's request stages sent, by the stage's try (`attemptOf`): their arrivals. */
const requestsOf = (run: Run): Record<string, string> => (run.data.requests ?? {}) as Record<string, string>;

/** The runs a run's workflow stages started, by stage and try. */
const chainedOf = (run: Run): Record<string, string> => (run.data.chained ?? {}) as Record<string, string>;

export class ChainActions implements WorkflowActions {
  constructor(private readonly host: ChainHost) {}

  handles(run: Run): boolean {
    return live(run) && (callAt(run) !== null || requestAt(run) !== null);
  }

  async pass(runs: readonly Run[], send: (id: string, event: RunEvent) => Promise<Run | null>): Promise<void> {
    for (const run of runs) await this.look(run, send).catch(() => undefined);
  }

  /**
   * A request stage: sent once per try (what the stage's prompt asks, with what came into the run and where it got to);
   * then it waits, its time not counted, until the other factory's outcome is pushed back (factories/requests.ts
   * `received`), or it hands over and goes on. Nothing here looks again: the outcome comes to the run.
   */
  private async request(run: Run, send: (id: string, event: RunEvent) => Promise<Run | null>): Promise<void> {
    const at = requestAt(run);
    if (!at || run.state !== 'running') return;
    // Keyed by the stage's try as Retry stage and a new visit tell it apart (`attemptOf`): its try count alone starts again.
    const attempt = attemptOf(run, at.stage);
    const key = attempt;
    const requests = requestsOf(run);
    if (requests[key]) return;
    let sent: { arrival: string; factoryName: string };
    try {
      sent = await this.host.sendRequest(run, at.stage, chainText(run, at.prompt));
    } catch (error) {
      await send(run.id, { type: 'action', stage: at.stage, result: { outcome: 'failed', reason: error instanceof Error ? error.message : String(error) }, attempt });
      return;
    }
    const data = { requests: { ...requests, [key]: sent.arrival } };
    const result = at.call.waits
      ? { outcome: 'waiting' as const, wait: { line: requestWaitLine(sent.factoryName, null), tone: 'working' as const, on: { arrival: sent.arrival } }, data }
      : { outcome: 'done' as const, summary: requestHandedLine(sent.factoryName), data };
    await send(run.id, { type: 'action', stage: at.stage, result, attempt });
  }

  private async look(run: Run, send: (id: string, event: RunEvent) => Promise<Run | null>): Promise<void> {
    if (requestAt(run)) return this.request(run, send);
    const at = callAt(run);
    if (!at) return;
    const key = `${at.stage}:${run.stages[at.stage]?.tries ?? 1}`;
    const chained = chainedOf(run);
    const childId = chained[key];
    if (!childId) {
      let child: Run;
      try {
        child = await this.host.startChained(run, at.stage);
      } catch (error) {
        await send(run.id, { type: 'action', stage: at.stage, result: { outcome: 'failed', reason: error instanceof Error ? error.message : String(error) } });
        return;
      }
      const data = { chained: { ...chained, [key]: child.id } };
      const result = at.call.waits
        ? { outcome: 'waiting' as const, wait: { line: chainWaitLine(child.workflow.name, child.id), tone: 'working' as const, on: { run: child.id } }, data }
        : { outcome: 'done' as const, summary: `Handed over to the run "${child.workflow.name}" (${child.id}).`, data };
      await send(run.id, { type: 'action', stage: at.stage, result });
      return;
    }
    if (!at.call.waits) return;
    const child = await this.host.runOf(childId);
    if (!child) {
      await send(run.id, { type: 'action', stage: at.stage, result: { outcome: 'failed', reason: 'The run this stage started is gone.' } });
    } else if (endedFailed(child)) {
      await send(run.id, { type: 'action', stage: at.stage, result: { outcome: 'failed', reason: `The run "${child.workflow.name}" (${child.id}) ended as failed.${child.reason ? ` ${child.reason}` : ''}` } });
    } else if (child.state === 'ended') {
      await send(run.id, { type: 'action', stage: at.stage, result: { outcome: 'done', summary: `The run "${child.workflow.name}" (${child.id}) finished.${child.reason ? ` ${child.reason}` : ''}` } });
    } else if (child.state === 'stopped') {
      await send(run.id, { type: 'action', stage: at.stage, result: { outcome: 'failed', reason: `The run "${child.workflow.name}" (${child.id}) stopped: ${child.reason ?? 'no reason was given.'}` } });
    } else if (run.state === 'running') {
      await send(run.id, { type: 'action', stage: at.stage, result: { outcome: 'waiting', wait: { line: chainWaitLine(child.workflow.name, child.id), tone: 'working', on: { run: child.id } } } });
    }
  }
}
