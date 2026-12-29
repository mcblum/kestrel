// Where the finished work of a followup's run is (docs/designs/kestrel.md, "Finished work, combined"): for each project
// and scope, whether it is in no pull request yet, being brought together, blocked, waiting on its card, open or merged;
// and for each item its result, the session and branch that has it, and its pull request. Worked out, never stored. Pure.
import type { CombineAside, Followup, FollowupPlan, PlanCombine } from '@kestrel/agent-contract/core';
import type { SessionRequest } from './followup-plan-needs.ts';
import { boxesOf, layoutOf, type PlanFacts } from './followup-plan.ts';
import { combineStand, doerOf, isCombineChecked, standingCombines, workToCombine, type CombineStand } from './followup-run-combine.ts';
import { isComplete, scopesOf } from './followup-run-events.ts';
import { policyInForce } from './followup-run-policy.ts';

/** `loose`: finished, and in no pull request nor on its way into one. */
export type WorkStage = 'loose' | Exclude<CombineStand, 'gone' | 'nothing'>;

export interface RunWork {
  project: string;
  /** The track it is for; null: the run's work in the project. */
  track: string | null;
  stage: WorkStage;
  items: string[];
  /** The sessions that did it. */
  sessions: string[];
  /** The session that brings it together, or did; null when nothing did. */
  combine: string | null;
  request: SessionRequest | null;
  /** Who had it brought together, and whether Kestrel then opened its pull request by the user's grant rather than their click. */
  by: PlanCombine['by'] | null;
  opened: boolean;
  /** When that was asked for; null for work nobody brought together. */
  at: number | null;
  /** For `loose`: nothing confirmed there is left to do, so it can go into one pull request. */
  complete: boolean;
  /** What is in the way. */
  why?: string;
  blocked?: CombineAside[];
  /** What it leaves out. */
  left?: CombineAside[];
}

export interface ItemWork {
  /** What was done: the session's own words, or its commits where they can be of no other item. */
  result: string | null;
  session: string | null;
  branch: string | null;
  /** The session that brought it together with other work. */
  combine: string | null;
  /** Its pull request, or the workflow that will open it; null: it is in none. */
  request: SessionRequest | null;
}

const ownRequest = (session: string, facts: PlanFacts): SessionRequest | null => facts.sessionOf(session)?.has?.requests.findLast((r) => r.stage !== 'closed') ?? null;
const keysOf = (parts: readonly { items: readonly string[] }[]): string[] => [...new Set(parts.flatMap((p) => p.items))];
const sessionsOf = (parts: readonly { session: string }[]): string[] => [...new Set(parts.map((p) => p.session))];

function combined(plan: FollowupPlan, list: Followup, combine: PlanCombine, facts: PlanFacts): RunWork[] {
  const { stand: at, request } = combineStand(combine, facts);
  const stand = isCombineChecked(plan, list, combine, facts) ? 'combining' : at;
  if (stand === 'gone' || stand === 'nothing') return [];
  const about = combine.parts.length ? combine.parts : combine.blocked ?? [];
  return [{
    project: combine.project, track: combine.track, stage: stand, items: keysOf(about), sessions: sessionsOf(about), combine: combine.id, request, by: combine.by, opened: combine.opened === true, at: combine.at, complete: true,
    ...(stand === 'blocked' && combine.why ? { why: combine.why } : {}), ...(stand === 'blocked' && combine.blocked ? { blocked: combine.blocked } : {}), ...(combine.left.length ? { left: combine.left } : {}),
  }];
}

/** The items of a session that need no pull request any more, or have one: brought together already, or there was nothing to bring. */
function settledItems(plan: FollowupPlan, facts: PlanFacts): Set<string> {
  const standing = standingCombines(plan, facts).flatMap((c) => c.parts);
  const nothing = Object.values(plan.combines ?? {}).flatMap((c) => c.left).filter((l) => l.settled);
  return new Set([...standing, ...nothing].flatMap((p) => p.items.map((key) => JSON.stringify([p.session, key]))));
}

/** The run's work by project and scope: first what was brought together, oldest first, then requests of a session's own, then what is loose. */
export function runWork(plan: FollowupPlan, list: Followup, facts: PlanFacts): RunWork[] {
  const layout = layoutOf(plan, list, facts);
  const settled = settledItems(plan, facts);
  const none = { combine: null, by: null, opened: false, at: null };
  const scopes = scopesOf(layout, policyInForce(plan).combine);
  const own = scopes.flatMap(({ project, track }): RunWork[] => workToCombine(plan, list, facts, { project, track }).left.flatMap((l) => {
    const request = ownRequest(l.session, facts);
    return request ? [{ ...none, project, track, stage: request.stage, items: l.items, sessions: [l.session], request, complete: true }] : [];
  }));
  const loose = scopes.flatMap(({ project, track, boxes }): RunWork[] => {
    const parts = workToCombine(plan, list, facts, { project, track }).done
      .map((d) => ({ ...d, items: d.items.filter((key) => !settled.has(JSON.stringify([d.session, key]))) })).filter((d) => d.items.length);
    return parts.length ? [{ ...none, project, track, stage: 'loose', items: keysOf(parts), sessions: sessionsOf(parts), request: null, complete: isComplete(boxes, facts) }] : [];
  });
  return [...Object.values(plan.combines ?? {}).sort((a, b) => a.at - b.at).flatMap((c) => combined(plan, list, c, facts)), ...own, ...loose];
}

/** What became of each item of the list, by key. */
export function itemsWork(plan: FollowupPlan, list: Followup, facts: PlanFacts): Record<string, ItemWork> {
  const layout = layoutOf(plan, list, facts);
  const boxes = boxesOf(layout);
  const standing = standingCombines(plan, facts);
  return Object.fromEntries(list.items.flatMap((item): [string, ItemWork][] => {
    if (!item.key) return [];
    const box = boxes.find((b) => b.items.some((i) => i.key === item.key));
    const session = item.launchedSessionId ?? (box ? doerOf(list, box, box.items.find((i) => i.key === item.key)!) : null);
    const combine = standing.findLast((c) => c.parts.some((p) => p.session === session && p.items.includes(item.key!)));
    const part = combine?.parts.find((p) => p.session === session);
    const known = session ? facts.sessionOf(session)?.has : null;
    const said = item.agentCompletion && !item.agentCompletion.undone ? item.agentCompletion.result : undefined;
    return [[item.key, {
      result: said ?? (part?.items.length === 1 && part.did?.length ? part.did.join('; ') : null), session: session ?? null,
      branch: known?.branch ?? part?.branch ?? null, combine: combine?.id ?? null,
      request: (combine ? combineStand(combine, facts).request : null) ?? (session ? ownRequest(session, facts) : null),
    }]];
  }));
}
