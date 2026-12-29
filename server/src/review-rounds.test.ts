// Settings → Workflow → Review rounds (Matt, 2026-11-28): the check, the stored value made safe, and the route.
// That a review started after a change runs that many rounds, and one under way keeps its own, is in
// worktree-guests/review-rounds.test.ts.
import { describe, expect, it } from 'vitest';
import { REVIEW_ROUNDS_KEY, ReviewRoundsPrefs, reviewRoundsRoute } from './review-rounds.ts';
import { DEFAULT_REVIEW_ROUNDS, REVIEW_ROUNDS_RANGE, reviewRoundsProblem, sanitizeReviewRounds } from '@kestrel/factories';
import { memorySettings } from './suggestions/prefs.ts';

describe('the review rounds setting', () => {
  it('takes a whole number from 1 to 5, and says why anything else is refused', () => {
    expect(DEFAULT_REVIEW_ROUNDS).toBe(2);
    expect(REVIEW_ROUNDS_RANGE).toEqual({ min: 1, max: 5 });
    for (const ok of [1, 2, 5]) expect(reviewRoundsProblem(ok)).toBeNull();
    expect(reviewRoundsProblem(0)).toBe('Rounds of an automated review must be from 1 to 5; 0 is outside that.');
    expect(reviewRoundsProblem(6)).toBe('Rounds of an automated review must be from 1 to 5; 6 is outside that.');
    for (const bad of [2.5, Number.NaN, '3', null, undefined]) expect(reviewRoundsProblem(bad)).toBe('Rounds of an automated review must be a whole number from 1 to 5.');
  });

  it('reads a stored value made safe: the default when absent, unreadable or out of range', async () => {
    expect(sanitizeReviewRounds(4)).toBe(4);
    expect(sanitizeReviewRounds(9)).toBe(DEFAULT_REVIEW_ROUNDS);
    for (const raw of [null, 'not json', JSON.stringify({ rounds: 0 }), JSON.stringify({})]) {
      const store = memorySettings();
      if (raw !== null) await store.putSetting(REVIEW_ROUNDS_KEY, raw);
      expect(await new ReviewRoundsPrefs({ settings: store }).current()).toBe(DEFAULT_REVIEW_ROUNDS);
    }
  });

  it('saves a number in range, refuses one outside it with the reason, goes back to the default, and keeps it across a restart', async () => {
    const store = memorySettings();
    const prefs = new ReviewRoundsPrefs({ settings: store });
    expect(await prefs.set(3)).toEqual({ rounds: 3, defaultRounds: 2 });
    await expect(prefs.set(7)).rejects.toThrow('must be from 1 to 5; 7 is outside that.');
    expect(await prefs.current()).toBe(3);
    expect(await new ReviewRoundsPrefs({ settings: store }).current()).toBe(3);
    expect(await prefs.reset()).toEqual({ rounds: 2, defaultRounds: 2 });
    expect(await new ReviewRoundsPrefs({ settings: store }).current()).toBe(2);
  });

  it('is a route of its own: GET, PUT and DELETE answer the view, and a refusal is a 400 with the reason', async () => {
    const prefs = new ReviewRoundsPrefs({ settings: memorySettings() });
    const route = (method: string, body: Record<string, unknown> = {}) => reviewRoundsRoute(['api', 'review-rounds'], method, async () => body, prefs);
    expect(await route('GET')).toEqual({ status: 200, body: { rounds: 2, defaultRounds: 2 } });
    expect(await route('PUT', { rounds: 4 })).toEqual({ status: 200, body: { rounds: 4, defaultRounds: 2 } });
    expect(await route('PUT', { rounds: 'four' })).toEqual({ status: 400, body: { error: 'Rounds of an automated review must be a whole number from 1 to 5.' } });
    expect(await route('DELETE')).toEqual({ status: 200, body: { rounds: 2, defaultRounds: 2 } });
    expect(await reviewRoundsRoute(['api', 'delegation-limits'], 'GET', async () => ({}), prefs)).toBeNull();
  });
});
