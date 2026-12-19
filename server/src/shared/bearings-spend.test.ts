import { describe, expect, test } from 'vitest';
import { BEARINGS_LIMIT_TABLE, checkBearingsLimits, DEFAULT_BEARINGS_LIMITS, sanitizeBearingsLimits } from '@kestrel/agent-host/shared/bearings-limits';
import { addAsk, asksOn, lastDays, spendRowOf, spendSummary, type SpendRow } from '@kestrel/agent-host/shared/bearings-spend';
import { sanitizeBearingsSettings, sinceOf } from '@kestrel/agent-host/shared/bearings-settings';

const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const NOON = Date.UTC(2026, 10, 30, 12);
const DAY = 86_400_000;

describe('the tally of what was spent', () => {
  test('keeps the four token numbers apart and never adds them into one', () => {
    const row = addAsk(null, '2026-11-30', { kind: 'read', agent: 'claude', model: 'haiku', tokens: { input: 1_200, cacheRead: 300, cacheWrite: 11_400, output: 90 }, failed: false, moments: 3 });
    expect(row).toEqual({ day: '2026-11-30', kind: 'read', agent: 'claude', model: 'haiku', asks: 1, failed: 0, unreported: 0, passedOver: 0, input: 1_200, cacheRead: 300, cacheWrite: 11_400, output: 90, moments: 3 });
  });

  test('an ask that reported no tokens is counted, and counted as not reported', () => {
    const one = addAsk(null, 'd', { kind: 'read', agent: 'opencode', model: '', tokens: null, failed: true, moments: 0 });
    const two = addAsk(one, 'd', { kind: 'read', agent: 'opencode', model: '', tokens: {}, failed: false, moments: 1 });
    expect(two).toMatchObject({ asks: 2, failed: 1, unreported: 2, input: 0, output: 0, moments: 1 });
  });

  test('a stretch passed over is counted beside the asks, kept apart per day, and an older row reads it as none', () => {
    const one = addAsk(null, '2026-11-29', { kind: 'read', agent: 'claude', model: 'haiku', tokens: null, failed: false, moments: 0, passedOver: true });
    const two = addAsk(one, '2026-11-29', { kind: 'read', agent: 'claude', model: 'haiku', tokens: null, failed: false, moments: 2 });
    expect(two).toMatchObject({ asks: 2, passedOver: 1, moments: 2 });
    const today = addAsk(null, '2026-11-30', { kind: 'read', agent: 'claude', model: 'haiku', tokens: null, failed: false, moments: 0, passedOver: true });
    const s = spendSummary([two, today], NOON, utcDay);
    expect(s.today.byKind.read.passedOver).toBe(1);
    expect(s.last7.byKind.read.passedOver).toBe(2);
    const { passedOver: _, ...older } = today;
    const read = spendRowOf(older as SpendRow);
    expect(read.passedOver).toBe(0);
    expect(addAsk(read, '2026-11-30', { kind: 'read', agent: 'claude', model: 'haiku', tokens: null, failed: false, moments: 0, passedOver: true }).passedOver).toBe(1);
    expect(spendRowOf(today)).toBe(today);
  });

  test('sums today, 7 and 30 days by kind and by model, and counts a day’s asks', () => {
    const row = (day: number, asks: number, model = 'haiku'): SpendRow => ({ day: utcDay(NOON - day * DAY), kind: 'read', agent: 'claude', model, asks, failed: 0, unreported: 0, passedOver: 0, input: asks * 10, cacheRead: 0, cacheWrite: 0, output: asks, moments: 0 });
    const rows = [row(0, 2), row(3, 5), row(20, 7, 'sonnet'), row(40, 100)];
    const s = spendSummary(rows, NOON, utcDay);
    expect(s.today.byKind.read.asks).toBe(2);
    expect(s.last7.byKind.read.asks).toBe(7);
    expect(s.last30.byKind.read).toMatchObject({ asks: 14, input: 140, output: 14 });
    expect(s.last30.byKind.place.asks).toBe(0);
    expect(s.last30.byModel.map((m) => [m.model, m.totals.asks])).toEqual([['haiku', 7], ['sonnet', 7]]);
    expect(asksOn(rows, utcDay(NOON))).toBe(2);
    expect(lastDays(NOON, 3, utcDay)).toEqual(['2026-11-30', '2026-11-29', '2026-11-28']);
  });
});

describe('the limits and settings', () => {
  test('every limit has its default and range in one table', () => {
    expect(DEFAULT_BEARINGS_LIMITS).toEqual({ asksADay: 200, holdBackPercent: 80, quietMinutes: 5, charsAnAsk: 60_000, momentsAnAsk: 12, momentsASession: 300, openThreads: 500, threadsAPage: 10 });
    expect(BEARINGS_LIMIT_TABLE.asksADay).toMatchObject({ min: 10, max: 2_000 });
  });

  test('a change out of range, not whole, or of an unknown limit is refused with the reason', () => {
    expect(checkBearingsLimits({ asksADay: 5 }, DEFAULT_BEARINGS_LIMITS)).toEqual({ ok: false, reason: 'Asks a day must be from 10 to 2000; 5 is outside that.' });
    expect(checkBearingsLimits({ quietMinutes: 2.5 }, DEFAULT_BEARINGS_LIMITS)).toEqual({ ok: false, reason: 'Quiet minutes before a session is read must be a whole number from 1 to 120.' });
    expect(checkBearingsLimits({ speed: 3 }, DEFAULT_BEARINGS_LIMITS)).toEqual({ ok: false, reason: 'Bearings has no limit named "speed".' });
    expect(checkBearingsLimits({ asksADay: 50 }, DEFAULT_BEARINGS_LIMITS)).toEqual({ ok: true, limits: { ...DEFAULT_BEARINGS_LIMITS, asksADay: 50 } });
  });

  test('what is stored is read back safely', () => {
    expect(sanitizeBearingsLimits({ asksADay: 99_999, momentsAnAsk: 4 })).toEqual({ ...DEFAULT_BEARINGS_LIMITS, momentsAnAsk: 4 });
    expect(sanitizeBearingsSettings('nonsense')).toMatchObject({ on: false, since: null, includeImported: false, reading: null });
    expect(sinceOf('7', NOON)).toBe(NOON - 7 * DAY);
    expect(sinceOf('all', NOON)).toBe(0);
  });
});
