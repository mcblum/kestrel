// The orchestrator's check-ins (docs/designs/kestrel.md, "Checking in before the user is asked"): a session of a run that
// ended its turn with its work open is the orchestrator's to look at first. Only what it could not get going again needs
// the user. The computer that runs the list keeps the record (server followups/orchestrator.ts); everything that says what
// a run needs reads it here. A run whose computer keeps none (an older Kestrel) asks the user at once, as before. Pure.
import type { Followup, FollowupPlan, PlanCheck } from '@kestrel/agent-contract/core';
import type { PlanFacts } from './followup-plan.ts';

/** How often a try is checked on with none of its items done in between, before the user is asked whatever comes of it. */
export const CHECK_INS_MAX = 3;

/** Whether a session can be woken and do something about it: not one that is put away, broke or was stopped. */
const isAble = (id: string | undefined, facts: PlanFacts): boolean => {
  const session = id === undefined ? null : facts.sessionOf(id);
  return session !== null && !session.archived && !['failed', 'stopped', 'interrupted'].includes(session.status);
};

/** Whether the orchestrator still has its chance at a session whose turn ended, by the session's id, so the user is not asked yet. */
export function isCheckingIn(plan: Pick<FollowupPlan, 'checks' | 'orchestrators' | 'tracks'>, list: Pick<Followup, 'runSessionId'>, facts: PlanFacts, id: string, track: string | null): boolean {
  const check = plan.checks?.[id];
  if (!check || check.state === 'over') return false;
  const own = track !== null && plan.tracks[track] !== undefined ? plan.orchestrators?.[track] : undefined;
  // One that is gone leaves its track to the run's own session.
  return isAble(own?.state === 'started' && facts.sessionOf(own.id) ? own.id : list.runSessionId, facts);
}

/** A try the orchestrator looks after. */
export interface Watched {
  id: string;
  track: string | null;
  /** What it is told of its ended turn by (`runEvents`). */
  event: string;
  /** Items not done yet. */
  left: number;
  /** Its turn is over with those open. */
  idle: boolean;
}

/** The record of one try as it is now. `isOver`: the orchestrator was told, and its turn ended with the try no further. */
export function nextCheck(was: PlanCheck | undefined, { left, idle }: Watched, isOver: boolean): PlanCheck {
  // Something was done since, or somebody got it going after the user was asked: it has all its check-ins again.
  const isFresh = !was || left < was.left || (was.state === 'over' && !idle);
  const n = isFresh ? 0 : was.n;
  if (!idle) return { n, left, state: 'watched' };
  if (was?.state === 'over' && !isFresh) return was;
  if (was?.state === 'asked' && !isFresh) return isOver ? { ...was, state: 'over' } : was;
  return n >= CHECK_INS_MAX ? { n, left, state: 'over' } : { n: n + 1, left, state: 'asked' };
}
