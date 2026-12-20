// The workflows and the runs over HTTP (workflows/service.ts, workflows/runner.ts), in the style of the agents'
// book's routes, and their push: every window holds the view once, in the store's `workflows` slice, filled from
// `{ type: 'workflows', view }`.
//
//   GET    /api/workflows                       the view: workflows and runs
//   POST   /api/workflows                       { def, factory? } → { id, version }: a new workflow, in that factory
//                                                (else the only factory of the user's)
//   GET    /api/workflows/:id                   one workflow, whole, its kept versions included
//   PUT    /api/workflows/:id                   { def, factory? } → { id, version }: its next version, or moved to that factory
//   DELETE /api/workflows/:id
//   GET    /api/workflows/:id/diff/:from/:to    { diff }: what changed between two kept versions
//   POST   /api/workflows/:id/start             { session, text, options? } → the run: started from that session, with
//                                                answers to its options (a required one left out is asked for on a card)
//   PUT    /api/workflow-inputs/:kind            { on }: an input kind switched on or off (Settings → Factories → Inputs)
//   POST   /api/runs/:id/retry             try the stage it is at again
//   POST   /api/runs/:id/skip              { to? }: go on past the stage it is at
//   POST   /api/runs/:id/pause | resume
//   POST   /api/runs/:id/stop              { reason? }: carried to the computer that runs it
//   POST   /api/runs/:id/answer            { stage, to?, answers?, revision?, note? }: a gate's answer, with its form's answers
//                                                (a card gate's also names the card revision and the decision's note)
//   POST   /api/runs/:id/options           { answers }: the options a run waits for before its first stage
//
// Every control works from any computer of the account: a run another computer runs is controlled there, asked of it
// through `run.stop` or `run.control` (runtime.controlRun; Matt, 2026-12-20).
import type { WebSocketServer } from 'ws';
import { attachView } from '../agent-book/routes.ts';
import { Refused } from '@kestrel/agent-contract/refused';
import type { RunEvent } from '@kestrel/agent-contract/shared/workflow-run';
import type { WorkflowRunner } from './runner.ts';
import { controlOf } from './run-controls.ts';
import type { WorkflowsService } from './service.ts';

type Answer = { status: number; body: unknown } | null;
const text = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** Whether a request is a run's gate answer (`POST /api/runs/:id/answer`), which may carry a whole form. */
export const isRunAnswer = (parts: readonly string[], method: string): boolean => method === 'POST' && parts.length === 4 && parts[1] === 'runs' && parts[3] === 'answer';

/** A person's control of a run, carried to the computer that runs it (runtime.controlRun); without it, this computer's runner. */
type ControlRun = (id: string, event: RunEvent) => Promise<unknown>;

export async function workflowsRoute(parts: readonly string[], method: string, body: () => Promise<Record<string, unknown>>, service: WorkflowsService, runner: WorkflowRunner, controlRun?: ControlRun): Promise<Answer> {
  if (parts[1] === 'workflow-inputs' && parts.length === 3 && method === 'PUT') {
    await service.setSwitch(parts[2], (await body()).on);
    return { status: 200, body: (await service.view()).inputs };
  }
  if (parts[1] === 'runs') {
    const id = parts[2];
    if (parts.length === 2 && method === 'GET') return { status: 200, body: (await service.view()).runs };
    if (!id) return null;
    if (parts.length === 3 && method === 'GET') return { status: 200, body: await service.run(id) };
    if (parts.length !== 4 || method !== 'POST') return null;
    const event = controlOf(parts[3], await body());
    if (!event) return null;
    return { status: 200, body: await (controlRun ? controlRun(id, event) : runner.control(id, event)) };
  }
  if (parts[1] !== 'workflows') return null;
  const id = parts[2];
  if (parts.length === 2 && method === 'GET') return { status: 200, body: await service.view() };
  if (parts.length === 2 && method === 'POST') {
    const b = await body();
    return { status: 201, body: await service.save(null, b.def, text(b.factory)) };
  }
  if (!id) return null;
  if (parts.length === 3 && method === 'GET') return { status: 200, body: await service.workflow(id) };
  if (parts.length === 3 && method === 'PUT') {
    const b = await body();
    return { status: 200, body: await service.save(id, b.def, text(b.factory)) };
  }
  if (parts.length === 3 && method === 'DELETE') return { status: 200, body: await service.delete(id) };
  if (parts.length === 6 && parts[3] === 'diff' && method === 'GET') return { status: 200, body: await service.diff(id, Number(parts[4]), Number(parts[5])) };
  if (parts.length === 4 && parts[3] === 'start' && method === 'POST') {
    const b = await body();
    const session = text(b.session);
    if (!session) throw new Refused('Say which session the run starts from.');
    return { status: 201, body: await runner.start(id, session, text(b.text) ?? '', b.options) };
  }
  return null;
}

/** The view pushed whole to every window when it changes, and to each window as it connects. */
export function attachWorkflows(sockets: WebSocketServer, service: WorkflowsService): () => void {
  return attachView(sockets, { type: 'workflows', what: 'the workflows', view: () => service.view(), onChange: (listener) => service.onChange(listener) });
}
