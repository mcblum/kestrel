// A schedule can create a lead solely to give commands a checkout. Its run and artifacts outlive that session.
import type { SessionRuntime } from '../runtime.ts';
import type { Workspace } from '../workspace.ts';
import { isSessionStage } from '@kestrel/agent-contract/shared/workflow';
import { endedFailed, type Run } from '@kestrel/agent-contract/shared/workflow-run';

/** An explicit failure is a finding. A nonzero probe routed to a normal end can just mean nothing was due.
 * Keep the investigation's report, never the raw shell output or gate answers. */
async function saveFindings(rt: SessionRuntime, run: Run): Promise<void> {
  if (!endedFailed(run) || !run.inFactory) return;
  const reports = run.history.flatMap(step => {
    const stage = run.def.stages[step.stage];
    const text = step.report || (stage && isSessionStage(stage) && (step.outcome === 'done' || step.outcome === 'failed') ? step.summary : '');
    return text.trim() ? [{ stage: step.stage, text: text.trim() }] : [];
  });
  const stage = reports.at(-1)?.stage ?? run.history.at(-1)?.stage;
  if (!stage) return;
  const title = run.workflow.name.replace(/[^\p{L}\p{N} _-]+/gu, ' ').trim().slice(0, 60);
  const name = `Findings/${title || 'Workflow'} - ${run.id}.md`;
  const scope = run.project && rt.connectKeptOff?.(run.project)
    ? { kind: 'project' as const, project: run.project }
    : { kind: 'factory' as const, factory: run.inFactory.id };
  const existing = await rt.artifacts.named(scope, name);
  if (existing?.versions.some(v => v.by.kind === 'run' && v.by.run === run.id)) return;
  if (existing) throw new Error('The findings artifact name is already in use.');
  const lines = [`# ${run.workflow.name} findings`, `Run ${run.id} · ${new Date(run.startedAt).toISOString()}`];
  for (const report of reports) lines.push(`## ${run.def.stages[report.stage]?.name ?? report.stage}`, report.text);
  if (!reports.length) lines.push(run.reason || 'The workflow ended as failed.');
  await rt.artifacts.save({ scope, name, bytes: Buffer.from(lines.join('\n\n') + '\n'),
    by: { kind: 'run', run: run.id, stage, session: null, title: run.workflow.name } });
}

export async function finishScheduledWorkspace(rt: SessionRuntime, ws: Workspace, lead: string, runs: Run[]): Promise<void> {
  const state = await ws.state();
  const session = state.sessions.find(s => s.id === lead);
  if (!session || session.runsOn || session.state !== 'done' || session.startedIn === null) return;
  const detail = await ws.storedDetail(lead);
  // Stored on this machine only by prepareOnly. A workflow name or a session title is never proof of ownership.
  if (!detail?.workflowLead) return;
  for (const run of runs) await saveFindings(rt, run);
  if (detail.agentSessionId || detail.queue?.items.length || detail.userSaid || session.turnByUser ||
      session.lastActivityAt !== session.createdAt || session.landedIn || session.tags.length || session.request ||
      state.pins.some(p => p.kind === 'session' && p.id === lead)) return;
  // An investigation can run as a guest. Its transcript survives the checkout, but never pull
  // a folder out from under an active guest, another session, or a follow-up by the user.
  const stages = new Set(runs.flatMap(run => Object.values(run.stages).map(s => s.session)));
  const guests = [];
  for (const s of [...state.sessions, ...state.archived.sessions]) {
    if (s.aside?.sessionId === lead) return;
    if (s.hostId !== lead) continue;
    if (!stages.has(s.id) || s.state !== 'done' || s.turnByUser || rt.isRunning(s.id) || rt.recordOf(s.id)?.queue.items.length) return;
    guests.push(s.id);
  }
  const live = rt.recordOf(lead);
  if (live && (!live.unstarted || live.agentSessionId || live.queue.items.length)) return;
  const messages = live?.messages ?? detail.messages;
  if (messages[0]?.author !== 'you' || messages.slice(1).some(m => m.author === 'you' || m.streaming || m.input || m.question)) return;
  await rt.deleteScheduledWorkspace(lead, guests);
}
