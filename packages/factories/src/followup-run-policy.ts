// What a run's orchestrator may do (agent-contract core/followup-plan.ts `RunPolicy`): the narrow default, and the grant
// Start makes of it. Pure.
import type { FollowupRow } from './followups.ts';
import { Refused, RUN_AUTHORITIES, type FollowupPlan, type RunPolicy, type RunSettings } from '@kestrel/agent-contract/core';

/** Combine each repository's finished work once, reviewed, and show the user the card that opens the pull request. */
export const DEFAULT_POLICY: RunPolicy = { orchestrators: 'run', combine: 'repository', review: true, open: false, autopilot: false, merge: false };

/** The same record with nothing that reaches outside the user's computers. */
export const withoutAuthority = ({ because: _because, ...policy }: RunPolicy): RunPolicy => ({ ...policy, open: false, autopilot: false, merge: false });

/** The policy a plan goes by: only what Start granted counts; a run from before policies, or one not confirmed, has the narrow default. */
export const policyInForce = (plan: Pick<FollowupPlan, 'policy'> | null | undefined): RunPolicy =>
  plan?.policy ? (plan.policy.granted === undefined ? withoutAuthority(plan.policy) : plan.policy) : DEFAULT_POLICY;

/** Whether two records let the orchestrator do the same: their words and when they were granted say nothing of that. */
export const samePolicy = (a: RunSettings, b: RunSettings): boolean =>
  a.orchestrators === b.orchestrators && a.combine === b.combine && a.review === b.review && RUN_AUTHORITIES.every((x) => a[x] === b[x]);

/** Its choices alone. */
export const settingsOf = ({ orchestrators, combine, review, open, autopilot, merge }: RunSettings): RunSettings => ({ orchestrators, combine, review, open, autopilot, merge });

/**
 * The policy a reviewed plan has. Settings are configuration and instructions are free words, each on its own: `set`,
 * what the user configured, is the policy whatever the instructions say. Without it, it is what the review read. What was
 * read is kept beside it, only to be shown.
 */
export function proposedPolicy(read: RunPolicy, set: RunSettings | null): RunPolicy {
  if (!set) return { ...read, read: settingsOf(read) };
  if (samePolicy(read, set)) return { ...read, read: settingsOf(read), configured: true };
  const because = Object.fromEntries(RUN_AUTHORITIES.flatMap((a) => (set[a] && read[a] && read.because?.[a] ? [[a, read.because[a]]] : [])));
  return { ...settingsOf(set), ...(Object.keys(because).length ? { because } : {}), read: settingsOf(read), configured: true };
}

/** What a plan keeps when its list is reviewed again: settings the user set, never granted. */
export const keptSettings = (plan: Pick<FollowupPlan, 'policy'> | null | undefined): Pick<FollowupPlan, 'policy'> =>
  plan?.policy?.configured ? { policy: { ...settingsOf(plan.policy), configured: true } } : {};

export const NOT_SHOWN = 'The run was started from a window that did not show what the orchestrator may do, so it may not open or merge anything by itself.';

/** Why a policy does not hold together; null when it does. */
export const policyProblem = (p: Pick<RunPolicy, 'open' | 'autopilot' | 'merge'>): string | null =>
  p.autopilot && !p.open ? 'Autopilot looks after a pull request Kestrel opens itself. Allow opening it too.' : p.merge && !p.autopilot ? 'Only Autopilot merges by itself. Allow Autopilot too.' : null;

/** The policy after the user changed some of it. What an authority rests on goes with it: without opening there is no Autopilot, and without that no merge. */
export function changedPolicy(plan: Pick<FollowupPlan, 'policy' | 'picks'>, set: Partial<RunPolicy>, now: number): RunPolicy {
  const { because, notes: _notes, granted, ...before } = plan.policy ?? DEFAULT_POLICY;
  const asked = { ...before, ...set };
  const open = asked.open;
  const autopilot = asked.autopilot && (open || set.autopilot === true);
  const next: RunPolicy = { ...asked, open, autopilot, merge: asked.merge && (autopilot || set.merge === true) };
  const problem = policyProblem(next);
  if (problem) throw new Refused(problem);
  // Words of the instructions stand behind an authority only as long as nobody changed it by hand.
  const kept = Object.fromEntries(RUN_AUTHORITIES.flatMap((a) => (next[a] && before[a] && because?.[a] ? [[a, because[a]]] : [])));
  const isUnderWay = granted !== undefined || Object.values(plan.picks).includes('go');
  return { ...next, configured: true, ...(Object.keys(kept).length ? { because: kept } : {}), ...(isUnderWay ? { granted: now } : {}) };
}

type Led = Pick<FollowupRow, 'plan' | 'runSessionId' | 'followupArchived'>;
/** The one track a session orchestrates; null for the run's own session. */
export const trackOf = (row: Led, session: string): string | null => Object.entries(row.plan?.orchestrators ?? {}).find(([, o]) => o.id === session && o.state !== 'refused')?.[0] ?? null;
/** Whether a session orchestrates a followup's run, or one track of it. */
export const orchestrates = (row: Led, session: string): boolean => Boolean(row.plan) && !row.followupArchived && (row.runSessionId === session || trackOf(row, session) !== null);
