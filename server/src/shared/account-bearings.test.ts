import { describe, expect, it } from 'vitest';
import { mergeFields } from '@kestrel/agent-contract/shared/arrangement';
import { DEFAULT_BEARINGS_SETTINGS } from '@kestrel/agent-host/shared/bearings-settings';
import { spendRowOf, type SpendRow } from '@kestrel/agent-host/shared/bearings-spend';
import {
  bookWithSettings, dismissedOf, dismissField, hiddenOf, hideField, othersSpend, settingField, settingsOfBook,
  withOwnSpend, withoutOldSpend, withoutOwnSpend,
} from './account-bearings.ts';

const row = (day: string, asks: number): SpendRow => spendRowOf({ day, kind: 'read', agent: 'claude', model: 'small', asks, failed: 0, unreported: 0, passedOver: 0, input: 10 * asks, cacheRead: 0, cacheWrite: 0, output: asks, moments: asks });

describe('Bearings’ book', () => {
  it('stores only the settings that changed, and the later change of one setting wins', () => {
    const on = bookWithSettings({}, { ...DEFAULT_BEARINGS_SETTINGS, on: true, lead: 'mac' }, 10);
    expect(settingsOfBook(on)).toMatchObject({ on: true, lead: 'mac' });
    expect(bookWithSettings(on, settingsOfBook(on), 20)).toBe(on);
    const moved = bookWithSettings(on, { ...settingsOfBook(on), lead: 'mini' }, 20);
    expect(Object.keys(moved).filter((k) => moved[k]![0] === 20)).toEqual([settingField('lead')]);
    expect(settingsOfBook(mergeFields([moved, on]))).toMatchObject({ on: true, lead: 'mini' });
  });

  it('reads hidden bearings and dismissed follow-ups, a cleared one gone', () => {
    const book = { [hideField('b1')]: [1, true], [hideField('b2')]: [2, null], [dismissField('m1')]: [1, true] } as const;
    expect(hiddenOf(book)).toEqual(['b1']);
    expect([...dismissedOf(book)]).toEqual(['m1']);
  });

  it('sends a computer’s own spend from its tally, keeps the others’, and leaves old days out', () => {
    const mine = withOwnSpend({}, 'mac', [row('2026-12-06', 3)]);
    const theirs = withOwnSpend({}, 'mini', [row('2026-12-05', 2), row('2026-10-01', 9)]);
    const account = mergeFields([mine, theirs]);
    // Taken back on the laptop: its own spend is its tally's, never the account's copy.
    const kept = withoutOldSpend(withoutOwnSpend(account, 'mac'), '2026-11-07');
    expect(othersSpend(kept, 'mac').map((r) => [r.day, r.asks])).toEqual([['2026-12-05', 2]]);
    expect(othersSpend(account, 'mini').map((r) => [r.day, r.asks])).toEqual([['2026-12-06', 3]]);
    // A row only grows: the later count wins.
    const more = withOwnSpend(mine, 'mac', [row('2026-12-06', 5)]);
    expect(othersSpend(mergeFields([mine, more]), null).map((r) => r.asks)).toEqual([5]);
  });
});
