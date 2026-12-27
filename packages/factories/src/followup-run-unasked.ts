// The finished work of a run that nobody brought together (docs/designs/kestrel.md, "Finished work, combined"): what
// Kestrel combines itself once the orchestrator had its chance (server followups/unasked.ts). Pure.
import type { Followup, FollowupPlan } from '@kestrel/agent-contract/core';
import { boxesOf, itemsToStart, layoutOf, type PlanFacts } from './followup-plan.ts';
import { combiningNow, workToCombine, type CombineScope } from './followup-run-combine.ts';
import { completeEvent, isComplete, scopesOf } from './followup-run-events.ts';

export interface UnaskedWork {
  /** The event its orchestrator is told of it by (`runEvents`). */
  event: string;
  scope: CombineScope;
  /** The sessions that did it, with their items. */
  sessions: { session: string; items: string[] }[];
}

/**
 * The parts of a run, by the granted policy, whose confirmed work is all done and was never in a combination, whatever
 * came of that one: work that was blocked, stopped, offered or came to nothing is never taken up again here.
 */
export function unaskedWork(plan: FollowupPlan, list: Followup, facts: PlanFacts): UnaskedWork[] {
  if (plan.state !== 'ready' || plan.policy?.granted === undefined) return [];
  const combines = Object.values(plan.combines ?? {});
  const known = new Set(combines.flatMap((c) => [...c.parts, ...(c.blocked ?? []), ...c.left.filter((l) => l.settled)]).map((p) => p.session));
  return scopesOf(layoutOf(plan, list, facts), plan.policy.combine).flatMap(({ project, track, boxes }): UnaskedWork[] => {
    if (!isComplete(boxes, facts) || combiningNow(plan, facts, project)) return [];
    // One that never began names only what was in its way: the rest of that work waits with it.
    if (combines.some((c) => c.state === 'blocked' && !c.parts.length && c.project === project && (c.track === null || track === null || c.track === track))) return [];
    const { done, unfinished } = workToCombine(plan, list, facts, { project, track });
    const sessions = done.filter((d) => !known.has(d.session));
    if (unfinished.length || !sessions.length) return [];
    return [{ event: completeEvent(project, track), sessions, scope: { project, track, ...(sessions.length < done.length ? { items: sessions.flatMap((d) => d.items) } : {}) } }];
  });
}

/** Whether two looks at a scope found the very same sessions and items. */
export const isSameWork = (a: UnaskedWork | undefined, b: UnaskedWork | undefined): boolean => {
  const said = (w: UnaskedWork): string => JSON.stringify(w.sessions.map((s) => JSON.stringify([s.session, [...s.items].sort()])).sort());
  return a !== undefined && b !== undefined && a.scope.project === b.scope.project && a.scope.track === b.scope.track && said(a) === said(b);
};

/** Whether confirmed steps have not started yet, or were being started when that was cut off. They start only while the run's own session is in sight. */
export const hasStepsToStart = (plan: FollowupPlan, list: Followup, facts: PlanFacts): boolean =>
  plan.state === 'ready' && boxesOf(layoutOf(plan, list, facts)).some((b) => b.by !== 'you' && (itemsToStart(b).length > 0 || b.work.some((w) => !w.over && w.state === 'starting')));
