// Routing by remaining usage (Matt, 2026-12-09: "it picks which provider to use based on the remaining usage"; and
// for delegated work, "a switch for each role"). One rule, `smartRoute`, says which agent work goes to from what each
// agent last reported of its plan (plan-usage.ts): the New session box's Smart routing and a role's "Route by
// remaining usage" both call it, and neither keeps a rule of its own. It only reads the one copy the server already
// holds: nothing is asked of an agent to decide. Pure.
//
// The rule, in order:
// 1. An agent whose plan has room. How long the agent the work would otherwise go to (`current`) is kept is the
//    user's one choice (`UsageBalance`, a select in Who does what): `even`, never when another has more left; `near`,
//    until its tightest window is 80% used; `spent`, until it is used up. Then the one with the most left in its
//    tightest current window. On a tie `current` stays, so a draft does not flip as figures tick.
// 2. With none, an agent that reports no plan figures (OpenCode; an API key or a cloud provider, where no plan
//    limits apply; one that has not reported yet). It is not ranked above a plan with room, since it may bill by use.
// 3. With none, every plan is used up: `current` when it can run, else the first that can.
import { AGENT_LABEL, type Agent } from '@kestrel/agent-contract/model';
import { isPast, levelOf, REPORTS_LIMITS, tightestWindow, windowCountsFor, windowText, type LimitWindow, type PlanUsage, type PlanUsageView } from '@kestrel/agent-contract/shared/plan-usage';
import { choicesFor, type Remembered } from '@kestrel/agent-contract/shared/sticky-controls';
import type { Controls } from '@kestrel/agent-contract/shared/tabs';
import { DEFAULT_USAGE_BALANCE, NEARLY_USED_PERCENT, roleWord, presetSummary, runnable, runnersOf, usageBalanceOf, type ModelPreset, type Role, type RoleWord, type UsageBalance, type WhoDoesWhat } from '@kestrel/agent-contract/shared/who-does-what';

export const SMART_LABEL = 'Smart routing';
export const SMART_HELP = 'Picks the agent with the most of its plan left when the session starts';
export const USAGE_ROUTING_LABEL = 'Route by remaining usage';
export const USAGE_ROUTING_HELP = "Among this role's presets, the work may go to the agent with more of its plan left than the top choice's. How readily is chosen below.";

/** Where an agent's plan stands for routing. */
export type Standing =
  /** Its plan has room: `left` points of its tightest current window (100 when every window has reset since). */
  | { kind: 'room'; left: number; window: LimitWindow | null }
  /** No figures to go by; `why` in a few words. */
  | { kind: 'unknown'; why: string }
  /** A window is used up until it resets. */
  | { kind: 'spent'; window: LimitWindow };

/** `model`: the model the work would run on there, so a window of another model line does not count (`windowCountsFor`). */
export function standingOf(agent: Agent, usage: PlanUsage | null | undefined, now: number, model?: string): Standing {
  if (!REPORTS_LIMITS[agent]) return { kind: 'unknown', why: 'reports no plan limits' };
  if (usage?.noLimits) return { kind: 'unknown', why: 'no plan limits apply to this sign-in' };
  if (!usage || usage.windows.length === 0) return { kind: 'unknown', why: 'has not reported its plan usage yet' };
  // Every window reset since it was measured: as far as anyone knows, all of it is left.
  const counted = usage.windows.filter(windowCountsFor(model));
  // Only windows of other model lines were reported: nothing is known of this one, which is not the same as all of it left.
  if (counted.length === 0) return { kind: 'unknown', why: 'reported no window that counts for this model' };
  const counts = windowCountsFor(model);
  if (counted.every((w) => isPast(w, now))) return { kind: 'room', left: 100, window: null };
  const window = tightestWindow(usage, now, counts);
  if (!window) return { kind: 'unknown', why: 'reported its windows without figures' };
  if (levelOf(window) === 'full') return { kind: 'spent', window };
  return { kind: 'room', left: 100 - Math.min(100, Math.max(0, window.usedPercent ?? 0)), window };
}

export interface SmartRoute {
  agent: Agent;
  /** One sentence on why this agent. */
  why: string;
  /** Each agent that could run, as one line: "Claude: 5-hour · 12% used · resets in 3 h". */
  lines: string[];
}

export interface RouteOptions {
  /** How readily work moves off `current`; the default when left out. */
  balance?: UsageBalance;
  /** The model the work would run on with each agent, where known: a window of another model line then does not count. */
  models?: Partial<Record<Agent, string>>;
}

const standingText = (s: Standing, now: number): string =>
  s.kind === 'unknown' ? s.why : s.kind === 'room' && !s.window ? 'every window has reset since it was measured' : windowText(s.window!, now);

/**
 * The agent work goes to, of those that can run now (`available`, in the order to prefer them), by what each last
 * reported of its plan. `current`: the agent it would go to without routing. Null when none can run.
 */
export function smartRoute(available: readonly Agent[], usage: PlanUsageView, now: number, current: Agent, opts: RouteOptions = {}): SmartRoute | null {
  const balance = opts.balance ?? DEFAULT_USAGE_BALANCE;
  const agents = [...new Set(available)];
  if (agents.length === 0) return null;
  const standings = new Map(agents.map((a) => [a, standingOf(a, usage[a], now, opts.models?.[a])]));
  const lines = agents.map((a) => `${AGENT_LABEL[a]}: ${standingText(standings.get(a)!, now)}`);
  const of = (kind: Standing['kind']) => agents.filter((a) => standings.get(a)!.kind === kind);
  const kept = (among: readonly Agent[]) => (among.includes(current) ? current : among[0]!);
  const left = (a: Agent) => (standings.get(a) as Extract<Standing, { kind: 'room' }>).left;

  const room = of('room');
  if (room.length > 0) {
    const most = room.reduce((best, a) => (left(a) > left(best) ? a : best));
    if (room.includes(current)) {
      const name = AGENT_LABEL[current];
      if (left(most) <= left(current)) return { agent: current, why: `${name} has the most of its plan left.`, lines };
      if (balance === 'spent') return { agent: current, why: `${name} still has some of its plan left, so it stays until that is used up.`, lines };
      if (balance === 'near' && 100 - left(current) < NEARLY_USED_PERCENT) return { agent: current, why: `${name} is under ${NEARLY_USED_PERCENT}% used, so it stays.`, lines };
    }
    return { agent: most, why: `${AGENT_LABEL[most]} has the most of its plan left.`, lines };
  }
  const unknown = of('unknown');
  if (unknown.length > 0) {
    const agent = kept(unknown);
    const spent = of('spent').length > 0;
    return { agent, why: spent ? `Every plan that reports its usage is used up, so it goes to ${AGENT_LABEL[agent]}.` : `No agent has plan figures to go by, so it stays on ${AGENT_LABEL[agent]}.`, lines };
  }
  const agent = kept(agents);
  return { agent, why: `Every agent's plan is used up. ${AGENT_LABEL[agent]} is tried anyway.`, lines };
}

/**
 * The route of a new-session draft: `smartRoute` with the user's balance, each agent judged on the model the draft
 * would run on there (its own on the agent it is on, the one remembered for another: where `switchAgent` lands).
 * One function for the control that shows it and the start that sends it, so they cannot disagree.
 */
export function draftRoute(draft: Pick<Controls, 'agent' | 'model'>, available: readonly Agent[], usage: PlanUsageView, now: number, who: Pick<WhoDoesWhat, 'usageBalance'>, remembered: Remembered): SmartRoute | null {
  const models = Object.fromEntries(available.map((a) => [a, a === draft.agent ? draft.model : choicesFor(remembered, a).model]));
  return smartRoute(available, usage, now, draft.agent, { balance: usageBalanceOf(who), models });
}

/** A route as a control's tooltip: why, then each agent on its own line. */
export const routeText = (route: SmartRoute): string => [`${SMART_LABEL}: ${route.why}`, ...route.lines].join('\n');

// ---- a role's presets, by remaining usage ------------------------------------------------------

/** Whether a role's work is routed by remaining usage (Settings → Models & roles → Who does what; off unless switched on). */
export const routesByUsage = (who: Pick<WhoDoesWhat, 'usageRouting'>, role: Role): boolean => who.usageRouting?.[role] === true;

/** The record with a role's switch set. Stored only while on. */
export function withUsageRouting(who: WhoDoesWhat, role: Role, on: boolean): WhoDoesWhat {
  const { [role]: _was, ...rest } = who.usageRouting ?? {};
  return { ...who, usageRouting: on ? { ...rest, [role]: true } : rest };
}

export interface RoutedRunners {
  /** Everyone the role's work may go to, in the order to try them. */
  runners: ModelPreset[];
  /** The user's own top choice, whatever the order to try them in; undefined when the role has nobody. */
  top?: ModelPreset;
  /** The first choice that can run, when routing put another before it; with why. */
  moved?: { from: ModelPreset; why: string };
}

/**
 * A role's presets in the order to try them now. With the role's switch on, the presets of the agent `smartRoute`
 * picks (among the agents of the presets that can run, each judged on the model of its first preset) come first, each
 * group in the user's own order; otherwise, and when nothing moves, the user's order as it is. `among`: the presets
 * to order when not all of the role's (the reviewers independent of who wrote the work).
 */
export function routedRunners(who: WhoDoesWhat, role: Role, usage: PlanUsageView, available: readonly Agent[], now: number, among: readonly ModelPreset[] = runnersOf(who, role)): RoutedRunners {
  const runners = [...among];
  const top = runners[0];
  if (!routesByUsage(who, role)) return { runners, top };
  const able = runnable(runners, available);
  const agents = [...new Set(able.map((p) => p.agent))];
  const models = Object.fromEntries(agents.map((a) => [a, able.find((p) => p.agent === a)!.model]));
  const route = agents.length > 1 ? smartRoute(agents, usage, now, agents[0]!, { balance: usageBalanceOf(who), models }) : null;
  if (!route || route.agent === agents[0]) return { runners, top };
  const routed = [...runners.filter((p) => p.agent === route.agent), ...runners.filter((p) => p.agent !== route.agent)];
  return { runners: routed, top, moved: { from: able[0]!, why: `${route.why} ${route.lines.join('. ')}.` } };
}

/**
 * A workflow stage's "Runs on" preset (shared/workflow.ts `WorkflowStage.preset`) when it can run now: it is still one of
 * Who does what's presets, its agent is connected, and its plan is not used up for that model. Null otherwise, and the
 * stage runs as it would without it (the agent's own runner and fallbacks, or the role's presets).
 */
export function stagePresetFor(who: Pick<WhoDoesWhat, 'presets'> | null, id: string | undefined, available: readonly Agent[], usage: PlanUsageView, now: number): ModelPreset | null {
  if (!id || !who) return null;
  const preset = who.presets.find((p) => p.id === id);
  if (!preset || !available.includes(preset.agent)) return null;
  return standingOf(preset.agent, usage[preset.agent], now, preset.model || undefined).kind === 'spent' ? null : preset;
}

/** What the session that handed the work out is told when routing moved it. */
export const routedNotice = (role: RoleWord, to: ModelPreset, moved: NonNullable<RoutedRunners['moved']>): string =>
  `${roleWord(role)} work went to "${to.name}" (${presetSummary(to)}) rather than "${moved.from.name}", by remaining usage. ${moved.why} Change it in Settings → Models & roles → Who does what.`;
