import { describe, expect, it } from 'vitest';
import { AS_OF_REFRESH_MS, PLAN_USAGE_KEY, PlanUsageStore } from './plan-usage.ts';
import { scopedWindow, windowCountsFor, type PlanUsage } from '@kestrel/agent-contract/shared/plan-usage';
import { standingOf } from './shared/smart-routing.ts';
import { memorySettings } from './suggestions/prefs.ts';

const AT = Date.UTC(2026, 10, 27, 12, 0);
const at = (percent: number, when = AT): PlanUsage => ({ windows: [{ id: 'five_hour', label: '5-hour', usedPercent: percent, resetsAt: AT + 3_600_000, order: 0 }], at: when });

describe('the one copy per agent, pushed only on change', () => {
  it('pushes the first report, not a burst that draws the same, and again when a figure moves', () => {
    const store = new PlanUsageStore();
    const pushes: unknown[] = [];
    store.onChange((view) => pushes.push(view));
    expect(store.note('claude', at(41.6))).toBe(true);
    for (let i = 0; i < 50; i += 1) store.note('claude', at(41.6 + i * 0.01, AT + i * 1000));
    expect(pushes).toHaveLength(1);
    expect(store.note('claude', at(43, AT + 60_000))).toBe(true);
    expect(pushes).toHaveLength(2);
    expect(store.view().claude?.windows[0]?.usedPercent).toBe(43);
  });

  it('keeps each agent apart, and an agent that did not change keeps its identity', () => {
    const store = new PlanUsageStore();
    store.note('claude', at(10));
    const claude = store.view().claude;
    store.note('codex', at(20));
    expect(store.view().claude).toBe(claude);
    expect(store.view().codex?.windows[0]?.usedPercent).toBe(20);
  });

  it('moves the as-of time once an unchanged report is well newer than the pushed one', () => {
    const store = new PlanUsageStore();
    store.note('codex', at(5));
    expect(store.note('codex', at(5, AT + AS_OF_REFRESH_MS - 1))).toBe(false);
    expect(store.note('codex', at(5, AT + AS_OF_REFRESH_MS))).toBe(true);
    expect(store.view().codex?.at).toBe(AT + AS_OF_REFRESH_MS);
  });

  it('stops telling a listener that left', () => {
    const store = new PlanUsageStore();
    let told = 0;
    const off = store.onChange(() => (told += 1));
    store.note('claude', at(1));
    off();
    store.note('claude', at(50));
    expect(told).toBe(1);
  });
});

describe('the copy kept across restarts', () => {
  const settings = () => {
    const held = new Map<string, string>();
    return { held, getSetting: async (key: string) => held.get(key) ?? null, putSetting: async (key: string, value: string) => void held.set(key, value) };
  };

  it('shows the last run’s figures at once, and tells the windows', async () => {
    const kept = settings();
    const first = new PlanUsageStore({ settings: kept });
    first.note('claude', at(41));
    first.note('codex', at(7));
    await first.saved();

    const second = new PlanUsageStore({ settings: kept });
    const pushes: unknown[] = [];
    second.onChange((view) => pushes.push(view));
    await second.loaded;
    expect(second.view().claude?.windows[0]?.usedPercent).toBe(41);
    expect(second.view().codex?.at).toBe(AT);
    expect(pushes).toHaveLength(1);
  });

  it('a report that arrived before the kept copy was read stands over it', async () => {
    const kept = settings();
    const first = new PlanUsageStore({ settings: kept });
    first.note('claude', at(41));
    first.note('codex', at(7));
    await first.saved();

    const second = new PlanUsageStore({ settings: kept });
    second.note('claude', at(60, AT + 60_000));
    await second.loaded;
    expect(second.view().claude?.windows[0]?.usedPercent).toBe(60);
    expect(second.view().codex?.windows[0]?.usedPercent).toBe(7);
    await second.saved();
    expect(JSON.parse(kept.held.get(PLAN_USAGE_KEY)!).claude.windows[0].usedPercent).toBe(60);
  });

  it('starts empty when what was kept cannot be read', async () => {
    const kept = settings();
    kept.held.set(PLAN_USAGE_KEY, '{not json');
    const store = new PlanUsageStore({ settings: kept });
    await store.loaded;
    expect(store.view()).toEqual({});
  });
});

describe('a window of one model line, kept from before its line was recorded', () => {
  const window = (id: string, usedPercent: number, extra: object = {}) => ({ id, label: id, usedPercent, resetsAt: AT + 3_600_000, order: 0, ...extra });
  const old: PlanUsage = { windows: [window('five_hour', 20), window('seven_day_fable', 100), window('seven_day_oauth_apps', 30)], at: AT };

  it('has its line worked out when the kept copy is read, so it does not count against another line', async () => {
    const settings = memorySettings();
    await settings.putSetting(PLAN_USAGE_KEY, JSON.stringify({ claude: old }));
    const store = new PlanUsageStore({ settings });
    await store.loaded;
    const claude = store.view().claude!;
    expect(claude.windows.map((w) => w.model)).toEqual([undefined, 'fable', undefined]);
    expect(standingOf('claude', claude, AT, 'sonnet')).toMatchObject({ kind: 'room', left: 70 });
    expect(standingOf('claude', claude, AT, 'claude-fable-5-2').kind).toBe('spent');
  });

  it('is replaced by a report that draws the same but says the line', () => {
    const store = new PlanUsageStore();
    store.note('codex', { windows: [window('seven_day_fable', 100)], at: AT });
    expect(store.view().codex!.windows[0]!.model).toBeUndefined();
    expect(store.note('codex', { windows: [window('seven_day_fable', 100, { model: 'fable' })], at: AT + 1000 })).toBe(true);
    expect(store.view().codex!.windows[0]!.model).toBe('fable');
  });

  it('is told from a shared window by its id alone, and counts with no line recorded either way', () => {
    expect(scopedWindow(window('seven_day_opus', 1)).model).toBe('opus');
    for (const id of ['seven_day', 'five_hour', 'seven_day_oauth_apps', 'primary', 'overage']) expect(scopedWindow(window(id, 1)).model, id).toBeUndefined();
    expect(windowCountsFor('sonnet')(window('seven_day_fable', 100))).toBe(false);
    expect(windowCountsFor('sonnet')(window('seven_day_oauth_apps', 100))).toBe(true);
  });
});
