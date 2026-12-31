// The account's sessions as the plan of a followup's run reads them (@kestrel/factories followup-plan.ts).
import type { SessionView, WorkspaceState } from '@kestrel/agent-contract/core';
import { planSessionOf, type PlanSession, type PlanSessionOf } from '@kestrel/factories';
import type { Workspace } from '../workspace.ts';

/** Every session of one look at the account, archived ones too. */
export function planSessionsIn(view: Pick<WorkspaceState, 'sessions' | 'archived'>): PlanSessionOf {
  const seen = (sessions: readonly SessionView[], archived: boolean): [string, PlanSession][] => sessions.map((s) => [s.id, planSessionOf(s, archived)]);
  const known = new Map([...seen(view.archived.sessions, true), ...seen(view.sessions, false)]);
  return (id) => known.get(id) ?? null;
}

export async function planSessions(workspace: Pick<Workspace, 'view'>): Promise<PlanSessionOf> {
  return planSessionsIn(await workspace.view());
}
