// A schedule can create a lead solely to give commands a checkout. Its run and artifacts outlive that session.
import type { SessionRuntime } from '../runtime.ts';
import type { Session, WorkspaceState } from '@kestrel/agent-contract/core';
import type { Workspace } from '../workspace.ts';
import { isSessionStage } from '@kestrel/agent-contract/workflows';
import { endedFailed, failedEndStage, type Run } from '@kestrel/agent-contract/workflows';

/** An explicit failure is a finding. A nonzero probe routed to a normal end can just mean nothing was due.
 * Keep the investigation's report, never the raw shell output or gate answers. Saved when the run ends (runner.ts), so a
 * workspace kept for Retry stage does not hold it back, and again on release, which finds it saved. */
export async function saveFindings(rt: SessionRuntime, run: Run): Promise<void> {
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

/**
 * Releases a scheduled run's idle workspace. `kept` when something that passes stops it for now (a guest or the lead
 * still working, or work queued), so the caller tries again later; `done` when it was released, is gone, or is never
 * this cleanup's to release (another computer's, or a person took it up).
 */
export async function finishScheduledWorkspace(rt: SessionRuntime, ws: Workspace, lead: string, runs: Run[]): Promise<'done' | 'kept'> {
  const state = await ws.state();
  const session = state.sessions.find(s => s.id === lead);
  if (!session || session.runsOn || session.startedIn === null) return 'done';
  if (session.state !== 'done') return 'kept';
  const detail = await ws.storedDetail(lead);
  // Stored on this machine only by prepareOnly. A workflow name or a session title is never proof of ownership.
  if (!detail?.workflowLead) return releaseStageLead(rt, state, session, runs, Boolean(detail?.queue?.items.length));
  for (const run of runs) await saveFindings(rt, run);
  if (detail.queue?.items.length) return 'kept';
  if (detail.agentSessionId || detail.userSaid || session.turnByUser ||
      session.lastActivityAt !== session.createdAt || session.landedIn || session.tags.length || session.request ||
      state.pins.some(p => p.kind === 'session' && p.id === lead)) return 'done';
  // An investigation can run as a guest. Its transcript survives the checkout, but never pull
  // a folder out from under an active guest, another session, or a follow-up by the user.
  const stages = new Set(runs.flatMap(run => Object.values(run.stages).map(s => s.session)));
  const guests = [];
  for (const s of [...state.sessions, ...state.archived.sessions]) {
    if (s.aside?.sessionId === lead) return 'done';
    if (s.hostId !== lead) continue;
    if (!stages.has(s.id) || s.turnByUser) return 'done';
    if (s.state !== 'done' || rt.isRunning(s.id) || rt.recordOf(s.id)?.queue.items.length) return 'kept';
    guests.push(s.id);
  }
  const live = rt.recordOf(lead);
  if (live?.queue.items.length) return 'kept';
  if (live && (!live.unstarted || live.agentSessionId)) return 'done';
  const messages = live?.messages ?? detail.messages;
  if (messages.slice(1).some(m => m.streaming)) return 'kept';
  if (messages[0]?.author !== 'you' || messages.slice(1).some(m => m.author === 'you' || m.input || m.question)) return 'done';
  // A reply being admitted to the lead or a guest (or work queued meanwhile) holds it back for now, not for good.
  return (await rt.deleteScheduledWorkspace(lead, guests)) === 'busy' ? 'kept' : 'done';
}

/**
 * A scheduled workflow that starts with a session stage is led by that session, which holds the run's conversation. When
 * the run failed and its keep time is up, only its clean worktree goes: the session, its branch and what was said stay.
 * Only a session the run started itself, that no person has taken up and nobody outside the run works in.
 */
async function releaseStageLead(rt: SessionRuntime, state: WorkspaceState, session: Session, runs: Run[], queued: boolean): Promise<'done' | 'kept'> {
  // The run this session is a stage of decides; a child workflow it called shares the lead and may have succeeded.
  const own = runs.filter((run) => Object.values(run.stages).some((s) => s.session === session.id));
  if (own.length === 0 || own.some((run) => failedEndStage(run) === null)) return 'done';
  const stages = new Set(runs.flatMap((run) => Object.values(run.stages).map((s) => s.session)));
  if (session.purpose === 'foreman' || session.hostId || session.turnByUser || !session.worktreePath || session.worktreeDiscarded) return 'done';
  const guests = [...state.sessions, ...state.archived.sessions].filter((s) => s.hostId === session.id);
  if (guests.some((s) => !stages.has(s.id) || s.turnByUser)) return 'done';
  for (const run of runs) await saveFindings(rt, run);
  if (queued || rt.recordOf(session.id)?.queue.items.length) return 'kept';
  return (await rt.releaseRunWorktree(session.id)) ? 'done' : 'kept';
}
