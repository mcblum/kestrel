// What a try of a followup's plan started, for the run's page to name and open: its session, the workstream that session
// leads, the workflow runs that came of it, or the request while no run has. Worked out from what the account holds,
// never stored, so it is the same whichever computer any of it is on. Pure.
import type { PlanWork, Workstream } from '@kestrel/agent-contract/core';
import type { Run } from '@kestrel/agent-contract/workflows';
import { heldBy, type LaidBox, type LaidItem } from './followup-plan.ts';

export type StartedWork =
  | { kind: 'workflow'; run: string; workflow: string; name: string; isOver: boolean }
  | { kind: 'workstream'; id: string; name: string }
  | { kind: 'session'; id: string }
  /** Asked of a factory, and no workflow run came of it yet. `arrival`: its page there, once it is known. */
  | { kind: 'request'; factory: string; arrival: string | null };

export type StartedRun = Pick<Run, 'id' | 'workflow' | 'lead' | 'state' | 'startedAt' | 'quiet'> & { input: Pick<Run['input'], 'session' | 'arrival' | 'movedFrom'> };

/** What there is on the account to be started. */
export interface StartedFrom {
  runs: readonly StartedRun[];
  workstreams: readonly Pick<Workstream, 'id' | 'name' | 'sessionIds'>[];
}

/** The newest first. One the user moved to another workflow is the run that took its place; a pull request's says so itself, with the finished work. */
function runsWhere(runs: readonly StartedRun[], isMine: (run: StartedRun) => boolean): StartedWork[] {
  const mine = runs.filter((r) => !r.quiet && isMine(r));
  const moved = new Set(mine.flatMap((r) => r.input.movedFrom ?? []));
  return mine.filter((r) => !moved.has(r.id)).sort((a, b) => b.startedAt - a.startedAt)
    .map((r) => ({ kind: 'workflow', run: r.id, workflow: r.workflow.id, name: r.workflow.name, isOver: r.state === 'ended' || r.state === 'stopped' }));
}

/** What a session is and started: itself first, then the workstream it leads, then its workflow runs. */
export function startedBySession(session: string, from: StartedFrom): StartedWork[] {
  return [
    { kind: 'session', id: session },
    ...from.workstreams.filter((w) => w.sessionIds[0] === session).map((w): StartedWork => ({ kind: 'workstream', id: w.id, name: w.name })),
    ...runsWhere(from.runs, (r) => r.lead === session || r.input.session === session),
  ];
}

/** What one try of a step started. */
export function startedByWork(work: Pick<PlanWork, 'id' | 'kind' | 'state' | 'arrival'>, factory: string | undefined, from: StartedFrom): StartedWork[] {
  if (work.state === 'refused') return [];
  if (work.kind === 'session') return startedBySession(work.id, from);
  const runs = work.arrival ? runsWhere(from.runs, (r) => r.input.arrival === work.arrival) : [];
  return runs.length || !factory ? runs : [{ kind: 'request', factory, arrival: work.arrival ?? null }];
}

/** What an item's work started. `done`: the session known to have done it, where no try of the step holds it. */
export function startedByItem(box: Pick<LaidBox, 'work' | 'factory'>, item: Pick<LaidItem, 'key' | 'own'>, done: string | null, from: StartedFrom): StartedWork[] {
  if (item.own) return item.own.session === null ? [] : startedBySession(item.own.session, from);
  const work = heldBy(box.work, item.key);
  return work ? startedByWork(work, box.factory, from) : done === null ? [] : startedBySession(done, from);
}

/** The one to open where there is room for one: a workflow that goes on, a workstream, then what was started itself. */
export const mainStarted = (started: readonly StartedWork[]): StartedWork | null =>
  started.find((s) => s.kind === 'workflow' && !s.isOver) ?? started.find((s) => s.kind === 'workstream') ?? started[0] ?? null;
