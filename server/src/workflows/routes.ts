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
// A run another computer runs is changed only there; here it is refused with the reason, except a Stop, which is asked of
// that computer (`run.stop`).
import type { WebSocketServer } from 'ws';
import { attachView } from '../agent-book/routes.ts';
import { Refused } from '@kestrel/agent-contract/refused';
import type { RunEvent } from '@kestrel/agent-contract/shared/workflow-run';
import type { WorkflowRunner } from './runner.ts';
import type { WorkflowsService } from './service.ts';

type Answer = { status: number; body: unknown } | null;
const text = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** The control a route names, as the run's event; null for none. */
function controlOf(name: string | undefined, body: Record<string, unknown>): RunEvent | null {
  switch (name) {
    case 'retry':
      return { type: 'retry' };
    case 'skip':
      return { type: 'skip', ...(text(body.to) ? { to: text(body.to) } : {}) };
    case 'pause':
      return { type: 'pause' };
    case 'resume':
      return { type: 'resume' };
    case 'stop':
      return { type: 'stop', reason: text(body.reason)?.slice(0, 500) || 'Stopped by you.' };
    case 'answer': {
      const stage = text(body.stage);
      const to = text(body.to);
      if (!stage) throw new Refused('Say the gate\'s stage, and the choice unless the gate picks it.');
      const answers = typeof body.answers === 'object' && body.answers !== null && !Array.isArray(body.answers) ? (body.answers as Record<string, unknown>) : undefined;
      // A card gate's answer names the card revision it was made on, and its note (docs/designs/factory-cards.md).
      const revision = text(body.revision)?.slice(0, 100);
      const note = text(body.note)?.slice(0, 4_000);
      const card = revision || note ? { card: { ...(revision ? { revision } : {}), ...(note ? { note } : {}) } } : {};
      return { type: 'answer', stage, ...(to ? { to } : {}), ...(answers ? { answers } : {}), ...card };
    }
    case 'options': {
      const answers = body.answers;
      if (typeof answers !== 'object' || answers === null || Array.isArray(answers)) throw new Refused('Give the answers as an object, each option\'s id with its answer.');
      return { type: 'options', answers: answers as Record<string, unknown> };
    }
    default:
      return null;
  }
}

/** Whether a request is a run's gate answer (`POST /api/runs/:id/answer`), which may carry a whole form. */
export const isRunAnswer = (parts: readonly string[], method: string): boolean => method === 'POST' && parts.length === 4 && parts[1] === 'runs' && parts[3] === 'answer';

/** A person's Stop, carried to the computer that runs the run (runtime.stopRun); without it, this computer's runner. */
type StopRun = (id: string, reason?: string) => Promise<unknown>;

export async function workflowsRoute(parts: readonly string[], method: string, body: () => Promise<Record<string, unknown>>, service: WorkflowsService, runner: WorkflowRunner, stopRun?: StopRun): Promise<Answer> {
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
    if (event?.type === 'stop' && stopRun) return { status: 200, body: await stopRun(id, event.reason) };
    return event ? { status: 200, body: await runner.control(id, event) } : null;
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
