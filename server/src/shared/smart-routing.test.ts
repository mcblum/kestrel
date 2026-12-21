import { describe, expect, it } from 'vitest';
import type { Agent } from '@kestrel/agent-contract/model';
import type { LimitWindow, PlanUsage, PlanUsageView } from '@kestrel/agent-contract/shared/plan-usage';
import { DEFAULT_REMEMBERED } from '@kestrel/agent-contract/shared/sticky-controls';
import { draftRoute, routedNotice, routedRunners, routesByUsage, routeText, smartRoute, stagePresetFor, standingOf, withUsageRouting } from './smart-routing.ts';
import { cleanWhoDoesWhat, independentReviewers, pickReviewer, NOBODY, type ModelPreset, type WhoDoesWhat } from '@kestrel/agent-contract/shared/who-does-what';

const NOW = Date.UTC(2026, 11, 9, 12, 0);
const win = (id: string, usedPercent: number | null, resetsInMin: number | null, extra: Partial<LimitWindow> = {}): LimitWindow => ({ id, label: id === 'five_hour' ? '5-hour' : 'Weekly', usedPercent, resetsAt: resetsInMin === null ? null : NOW + resetsInMin * 60_000, order: id === 'five_hour' ? 0 : 1, ...extra });
const used = (...windows: LimitWindow[]): PlanUsage => ({ windows, at: NOW });
const ALL: Agent[] = ['claude', 'codex', 'opencode'];

describe('where an agent stands', () => {
  it('has room by its tightest current window', () => {
    expect(standingOf('claude', used(win('five_hour', 20, 60), win('seven_day', 65, 6000)), NOW)).toMatchObject({ kind: 'room', left: 35 });
  });

  it('is spent when a window is used up, by figure or by the agent saying so', () => {
    expect(standingOf('codex', used(win('five_hour', 100, 60)), NOW).kind).toBe('spent');
    expect(standingOf('codex', used(win('five_hour', 40, 60, { reached: true })), NOW).kind).toBe('spent');
  });

  it('has all of it left when every window reset since it was measured', () => {
    expect(standingOf('codex', used(win('five_hour', 100, -5)), NOW)).toEqual({ kind: 'room', left: 100, window: null });
  });

  it('is unknown for an agent with no plan limits, no report, or no limits on this sign-in', () => {
    expect(standingOf('opencode', used(win('five_hour', 5, 60)), NOW).kind).toBe('unknown');
    expect(standingOf('claude', undefined, NOW).kind).toBe('unknown');
    expect(standingOf('claude', { windows: [], at: NOW, noLimits: true }, NOW).kind).toBe('unknown');
  });
});

describe('a window of one model line', () => {
  const opusSpent = used(win('five_hour', 20, 60), { ...win('seven_day_opus', 100, 6000), label: 'Weekly (Opus)' }, { ...win('seven_day_sonnet', 30, 6000), label: 'Weekly (Sonnet)' });

  it('counts only for a model of that line', () => {
    expect(standingOf('claude', opusSpent, NOW, 'sonnet')).toMatchObject({ kind: 'room', left: 70 });
    expect(standingOf('claude', opusSpent, NOW, 'fable')).toMatchObject({ kind: 'room', left: 80 });
    expect(standingOf('claude', opusSpent, NOW, 'claude-opus-5-5').kind).toBe('spent');
  });

  it("counts by the scope the agent's report gave it, whatever the line is called", () => {
    const fableSpent = used(win('five_hour', 20, 60), { ...win('seven_day_fable', 100, 6000), label: 'Weekly (Fable)', model: 'fable' });
    expect(standingOf('claude', fableSpent, NOW, 'sonnet')).toMatchObject({ kind: 'room', left: 80 });
    expect(standingOf('claude', fableSpent, NOW, 'claude-fable-5-2').kind).toBe('spent');
    expect(standingOf('claude', fableSpent, NOW).kind).toBe('spent');
  });

  it('is unknown, not all left, when only windows of other lines were reported', () => {
    const onlyOpus = used({ ...win('seven_day_opus', 100, 6000), model: 'opus' });
    expect(standingOf('claude', onlyOpus, NOW, 'sonnet')).toEqual({ kind: 'unknown', why: 'reported no window that counts for this model' });
    expect(standingOf('claude', used({ ...win('seven_day_opus', 100, -5), model: 'opus' }), NOW, 'sonnet').kind).toBe('unknown');
    // So it does not beat an agent with confirmed room.
    expect(smartRoute(['codex', 'claude'], { claude: onlyOpus, codex: used(win('five_hour', 85, 60)) }, NOW, 'codex', { models: { claude: 'sonnet' } })!.agent).toBe('codex');
  });

  it('counts when the model is not known (the default may be that line)', () => {
    expect(standingOf('claude', opusSpent, NOW).kind).toBe('spent');
    expect(standingOf('claude', opusSpent, NOW, '').kind).toBe('spent');
  });

  it('does not steer a draft or a role on another line away', () => {
    const usage: PlanUsageView = { claude: opusSpent, codex: used(win('five_hour', 60, 60)) };
    expect(draftRoute({ agent: 'claude', model: 'sonnet' }, ALL, usage, NOW, { usageBalance: 'spent' }, DEFAULT_REMEMBERED)!.agent).toBe('claude');
    expect(draftRoute({ agent: 'claude', model: 'opus' }, ALL, usage, NOW, { usageBalance: 'spent' }, DEFAULT_REMEMBERED)!.agent).toBe('codex');
    // Routed from Codex, Claude is judged on the model remembered for it.
    const remembered = { ...DEFAULT_REMEMBERED, byAgent: { claude: { model: 'opus', effort: '', fast: false, permission: 'ask' as const } } };
    expect(draftRoute({ agent: 'codex', model: '' }, ALL, { ...usage, codex: used(win('five_hour', 100, 60)) }, NOW, {}, remembered)!.agent).toBe('opencode');
  });
});

describe('smartRoute', () => {
  const usage: PlanUsageView = { claude: used(win('five_hour', 12, 180)), codex: used(win('seven_day', 97, 2880)) };

  it('goes to the agent with the most of its plan left', () => {
    const route = smartRoute(ALL, usage, NOW, 'codex')!;
    expect(route.agent).toBe('claude');
    expect(route.why).toBe('Claude has the most of its plan left.');
    expect(route.lines).toEqual(['Claude: 5-hour · 12% used · resets in 3 h', 'Codex: Weekly · 97% used · resets in 2 d', 'OpenCode: reports no plan limits']);
    expect(routeText(route).split('\n')[0]).toBe('Smart routing: Claude has the most of its plan left.');
  });

  it('even: goes to whoever has the most left, and a tie stays where it is', () => {
    const view: PlanUsageView = { claude: used(win('five_hour', 40, 60)), codex: used(win('five_hour', 41, 60)) };
    expect(smartRoute(ALL, view, NOW, 'codex', { balance: 'even' })!.agent).toBe('claude');
    expect(smartRoute(ALL, { ...view, codex: used(win('five_hour', 40, 60)) }, NOW, 'codex', { balance: 'even' })!.agent).toBe('codex');
  });

  it('near (the default): stays until 80% of its plan is used, then goes to the most left', () => {
    const under: PlanUsageView = { claude: used(win('five_hour', 5, 60)), codex: used(win('five_hour', 79, 60)) };
    expect(smartRoute(ALL, under, NOW, 'codex')).toMatchObject({ agent: 'codex', why: 'Codex is under 80% used, so it stays.' });
    const over: PlanUsageView = { claude: used(win('five_hour', 5, 60)), codex: used(win('five_hour', 80, 60)) };
    expect(smartRoute(ALL, over, NOW, 'codex')!.agent).toBe('claude');
    // Nearly used, but nobody has more left: it stays.
    expect(smartRoute(ALL, { claude: used(win('five_hour', 95, 60)), codex: used(win('five_hour', 85, 60)) }, NOW, 'codex')!.agent).toBe('codex');
  });

  it('spent: stays until its plan is used up', () => {
    const nearly: PlanUsageView = { claude: used(win('five_hour', 5, 60)), codex: used(win('five_hour', 99, 60)) };
    expect(smartRoute(ALL, nearly, NOW, 'codex', { balance: 'spent' })).toMatchObject({ agent: 'codex', why: 'Codex still has some of its plan left, so it stays until that is used up.' });
    expect(smartRoute(ALL, { ...nearly, codex: used(win('five_hour', 100, 60)) }, NOW, 'codex', { balance: 'spent' })!.agent).toBe('claude');
  });

  it('never picks an agent that cannot run', () => {
    expect(smartRoute(['codex', 'opencode'], usage, NOW, 'claude')!.agent).toBe('codex');
    expect(smartRoute([], usage, NOW, 'claude')).toBeNull();
  });

  it('prefers a plan with room to an agent with no figures, and that to a plan used up', () => {
    expect(smartRoute(ALL, { codex: used(win('five_hour', 90, 60)) }, NOW, 'opencode')!.agent).toBe('codex');
    const spent: PlanUsageView = { claude: used(win('five_hour', 100, 60)), codex: used(win('five_hour', 100, 60)) };
    expect(smartRoute(ALL, spent, NOW, 'claude')).toMatchObject({ agent: 'opencode', why: 'Every plan that reports its usage is used up, so it goes to OpenCode.' });
  });

  it('stays where it is when nothing has figures, or everything is used up', () => {
    expect(smartRoute(ALL, {}, NOW, 'codex')).toMatchObject({ agent: 'codex', why: 'No agent has plan figures to go by, so it stays on Codex.' });
    const spent: PlanUsageView = { claude: used(win('five_hour', 100, 60)), codex: used(win('five_hour', 100, 60)) };
    expect(smartRoute(['claude', 'codex'], spent, NOW, 'codex')!.agent).toBe('codex');
  });

  it('a window that has reset no longer counts against its agent', () => {
    expect(smartRoute(ALL, { claude: used(win('five_hour', 50, 60)), codex: used(win('five_hour', 100, -1)) }, NOW, 'claude', { balance: 'even' })!.agent).toBe('codex');
  });
});

describe('a role routed by remaining usage', () => {
  const preset = (id: string, agent: Agent): ModelPreset => ({ id, name: id, agent, model: '', effort: '', fast: false });
  const presets = [preset('codex-build', 'codex'), preset('claude-build', 'claude'), preset('codex-second', 'codex')];
  const who: WhoDoesWhat = { ...NOBODY, presets, roles: { design: null, build: 'codex-build', review: 'codex-build' }, reviewers: ['codex-build', 'claude-build'], fallbacks: { build: ['claude-build', 'codex-second'] } };
  const usage: PlanUsageView = { claude: used(win('five_hour', 12, 180)), codex: used(win('seven_day', 97, 2880)) };
  const ids = (list: readonly ModelPreset[]) => list.map((p) => p.id);

  it("is the user's order while the switch is off", () => {
    expect(routedRunners(who, 'build', usage, ALL, NOW)).toEqual({ runners: [presets[0], presets[1], presets[2]], top: presets[0] });
  });

  it("puts the routed agent's presets first, each group in the user's order, and says what moved", () => {
    const routed = routedRunners(withUsageRouting(who, 'build', true), 'build', usage, ALL, NOW);
    expect(ids(routed.runners)).toEqual(['claude-build', 'codex-build', 'codex-second']);
    expect(routed.moved!.from.id).toBe('codex-build');
    expect(routedNotice('build', routed.runners[0]!, routed.moved!)).toBe('Build work went to "claude-build" (Claude · Default model) rather than "codex-build", by remaining usage. Claude has the most of its plan left. Codex: Weekly · 97% used · resets in 2 d. Claude: 5-hour · 12% used · resets in 3 h. Change it in Settings → Models & roles → Who does what.');
  });

  it('applies to Review by its own switch only', () => {
    const on = withUsageRouting(who, 'review', true);
    expect(ids(routedRunners(on, 'review', usage, ALL, NOW).runners)).toEqual(['claude-build', 'codex-build']);
    expect(ids(routedRunners(on, 'build', usage, ALL, NOW).runners)).toEqual(['codex-build', 'claude-build', 'codex-second']);
  });

  it('moves nothing while the top choice is kept by the balance chosen, or the other agent cannot run', () => {
    const on = withUsageRouting(who, 'build', true);
    const view: PlanUsageView = { claude: used(win('five_hour', 50, 60)), codex: used(win('five_hour', 55, 60)) };
    expect(routedRunners(on, 'build', view, ALL, NOW).moved).toBeUndefined();
    expect(ids(routedRunners({ ...on, usageBalance: 'even' }, 'build', view, ALL, NOW).runners)[0]).toBe('claude-build');
    expect(routedRunners({ ...on, usageBalance: 'spent' }, 'build', usage, ALL, NOW).moved).toBeUndefined();
    expect(cleanWhoDoesWhat({ ...on, usageBalance: 'spent' }, () => 'new').usageBalance).toBe('spent');
    expect(cleanWhoDoesWhat({ ...on, usageBalance: 'wild' }, () => 'new').usageBalance).toBeUndefined();
    expect(routedRunners(on, 'build', usage, ['codex'], NOW)).toEqual({ runners: [presets[0], presets[1], presets[2]], top: presets[0] });
  });

  it('is stored only while on, and survives the record being cleaned', () => {
    const on = withUsageRouting(who, 'build', true);
    expect(routesByUsage(on, 'build')).toBe(true);
    expect(routesByUsage(cleanWhoDoesWhat(on, () => 'new'), 'build')).toBe(true);
    expect(withUsageRouting(on, 'build', false).usageRouting).toEqual({});
    expect(cleanWhoDoesWhat(withUsageRouting(on, 'build', false), () => 'new').usageRouting).toBeUndefined();
    expect(cleanWhoDoesWhat({ ...who, usageRouting: { build: 'yes', nonsense: true } }, () => 'new').usageRouting).toBeUndefined();
  });

  it("names the user's top choice whatever the order, and judges each agent on its first preset's model", () => {
    const on = withUsageRouting(who, 'build', true);
    expect(routedRunners(on, 'build', usage, ALL, NOW).top!.id).toBe('codex-build');
    // Claude's Opus window is used up, but its preset here is Sonnet: it still has room, and takes the work.
    const sonnet = { ...on, presets: presets.map((p) => (p.id === 'claude-build' ? { ...p, model: 'sonnet' } : p)) };
    const opusSpent: PlanUsageView = { claude: used(win('five_hour', 12, 180), win('seven_day_opus', 100, 6000)), codex: used(win('seven_day', 97, 2880)) };
    expect(ids(routedRunners(sonnet, 'build', opusSpent, ALL, NOW).runners)[0]).toBe('claude-build');
  });

  it('orders reviewers by usage only among those as independent of the authors as any', () => {
    const reviewers = [preset('claude-review', 'claude'), preset('codex-review', 'codex'), preset('open-review', 'opencode')];
    const review = withUsageRouting({ ...who, presets: reviewers, reviewers: reviewers.map((p) => p.id) }, 'review', true);
    const authors = [{ agent: 'claude' as const, model: '' }];
    const independent = independentReviewers(reviewers, authors);
    expect(ids(independent)).toEqual(['codex-review', 'open-review']);
    const pick = (view: PlanUsageView) => pickReviewer(routedRunners(review, 'review', view, ALL, NOW, independent).runners, authors)!.id;
    // The author's own agent, healthy and first in the list, no longer anchors the order.
    expect(pick({ claude: used(win('five_hour', 5, 60)), codex: used(win('five_hour', 100, 60)) })).toBe('open-review');
    expect(pick({ claude: used(win('five_hour', 5, 60)), codex: used(win('five_hour', 40, 60)) })).toBe('codex-review');
    // With nobody on another agent, the next kind: another model.
    expect(ids(independentReviewers([reviewers[0]!, { ...reviewers[0]!, id: 'claude-opus', model: 'opus' }], authors))).toEqual(['claude-opus']);
    expect(ids(independentReviewers([reviewers[0]!], authors))).toEqual(['claude-review']);
  });
});

describe('a workflow stage\'s Runs on preset', () => {
  const presets: ModelPreset[] = [
    { id: 'p-codex', name: 'Codex', agent: 'codex', model: 'gpt-6.2-astra', effort: 'high', fast: false },
    { id: 'p-oc', name: 'OpenCode', agent: 'opencode', model: 'oc-1', effort: '', fast: false },
  ];
  it('is used when it is there, its agent connected and its plan not used up', () => {
    expect(stagePresetFor({ presets }, 'p-codex', ALL, {}, NOW)?.id).toBe('p-codex');
    expect(stagePresetFor({ presets }, 'p-codex', ALL, { codex: used(win('five_hour', 40, 60)) }, NOW)?.id).toBe('p-codex');
  });
  it('is passed over when it is out of usage, not connected, gone, or not set', () => {
    expect(stagePresetFor({ presets }, 'p-codex', ALL, { codex: used(win('five_hour', 100, 60)) }, NOW)).toBeNull();
    expect(stagePresetFor({ presets }, 'p-oc', ['claude', 'codex'], {}, NOW)).toBeNull();
    expect(stagePresetFor({ presets }, 'p-gone', ALL, {}, NOW)).toBeNull();
    expect(stagePresetFor({ presets }, undefined, ALL, {}, NOW)).toBeNull();
    expect(stagePresetFor(null, 'p-codex', ALL, {}, NOW)).toBeNull();
  });
});
