// A workflow stage carried out (shared/workflow-chain.ts; Factories design, section 15, "A workflow stage"): the run of
// the other workflow is started once per try of the stage, or taken over from an earlier try of the same visit while it
// has not failed (`WorkflowRunner.startChained`, which checks the factory, the
// depth and the runs under way), kept under `data.chained`, and then either the stage passes at once (it hands over)
// or the run waits on the other one, its time not counted, and passes when that one ends or fails when it stops. Like
// every action, what came of it goes back to the engine as an event; nothing here chooses a stage.
import { attemptOf, chainedInVisit, endedFailed, type ActionResult, type Chained, type Run, type RunEvent } from '@kestrel/agent-contract/workflows';
import { stageKind, type FactoryCall, type WorkflowCall } from '@kestrel/agent-contract/workflows';
import { chainText, chainWaitLine } from '@kestrel/agent-contract/workflows';
import { requestHandedLine, requestWaitLine } from '@kestrel/agent-contract/factories';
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

export class ChainActions implements WorkflowActions {
  constructor(private readonly host: ChainHost) {}

  handles(run: Run): boolean {
    return live(run) && !run.closing && (callAt(run) !== null || requestAt(run) !== null);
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

  /**
   * The run a workflow stage is already on: the one it waits on, the one this try started, or the one an earlier try of
   * the same visit started, unless that failed, stopped or is gone (Retry stage takes over work still under way or done
   * instead of doing it twice). A new visit of the stage has none: it starts its own.
   */
  private async childOf(run: Run, stage: string): Promise<string | null> {
    const waitsOn = run.state === 'waiting' ? run.wait?.on?.run : undefined;
    if (waitsOn) return waitsOn;
    const started = chainedInVisit(run, stage);
    if (!started || started.own) return started?.id ?? null;
    const child = await this.host.runOf(started.id);
    return child && child.state !== 'stopped' && !endedFailed(child) ? child.id : null;
  }

  private async look(run: Run, send: (id: string, event: RunEvent) => Promise<Run | null>): Promise<void> {
    if (requestAt(run)) return this.request(run, send);
    const at = callAt(run);
    if (!at) return;
    const attempt = attemptOf(run, at.stage);
    const answer = (result: ActionResult) => send(run.id, { type: 'action', stage: at.stage, result, attempt });
    const failed = (reason: string) => answer({ outcome: 'failed', reason });
    const waiting = (child: Run, chained?: Chained) => answer({ outcome: 'waiting', wait: { line: chainWaitLine(child.workflow.name, child.id), tone: 'working', on: { run: child.id } }, ...(chained ? { chained } : {}) });
    const handedOver = (child: Run, chained?: Chained) => answer({ outcome: 'done', summary: `Handed over to the run "${child.workflow.name}" (${child.id}).`, ...(chained ? { chained } : {}) });
    const childId = await this.childOf(run, at.stage);
    if (!childId) {
      let child: Run;
      try {
        child = await this.host.startChained(run, at.stage);
      } catch (error) {
        await failed(error instanceof Error ? error.message : String(error));
        return;
      }
      // Kept whatever try the run is at by then: a Retry stage pressed while it was starting finds it and starts no other.
      const chained = { [attempt]: child.id };
      await (at.call.waits ? waiting(child, chained) : handedOver(child, chained));
      return;
    }
    const child = await this.host.runOf(childId);
    if (!child) await failed('The run this stage started is gone.');
    else if (!at.call.waits) await handedOver(child);
    else if (endedFailed(child)) await failed(`The run "${child.workflow.name}" (${child.id}) ended as failed.${child.reason ? ` ${child.reason}` : ''}`);
    else if (child.state === 'ended') await answer({ outcome: 'done', summary: `The run "${child.workflow.name}" (${child.id}) finished.${child.reason ? ` ${child.reason}` : ''}` });
    else if (child.state === 'stopped') await failed(`The run "${child.workflow.name}" (${child.id}) stopped: ${child.reason ?? 'no reason was given.'}`);
    else if (run.state === 'running') await waiting(child);
  }
}
