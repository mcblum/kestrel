import { describe, expect, it } from 'vitest';
import { byComputer, heldOrder, OVERVIEW_LIMITS, overviewLayout, previewHold, previewPage } from './overview-preview.ts';
import { OVERVIEW_SECTIONS, type OverviewSection } from './overview.ts';

const counts = (some: Partial<Record<OverviewSection, number>>) => ({ ...(Object.fromEntries(OVERVIEW_SECTIONS.map((k) => [k, 0])) as Record<OverviewSection, number>), ...some });
const ids = (n: number) => Array.from({ length: n }, (_, i) => `s${i + 1}`);

describe('where each section goes', () => {
  it('puts what asks for the user in the main column, what runs or waits on review beside it, and the rest at the foot', () => {
    expect(overviewLayout(counts({ 'needs-you': 1, unread: 1, working: 1, review: 1, done: 9, interrupted: 2 })))
      .toEqual({ main: ['needs-you', 'unread'], side: ['working', 'review'], links: ['done', 'interrupted'] });
  });

  it('gives Recently done the main place only when nothing waits and nothing is unread', () => {
    expect(overviewLayout(counts({ working: 1, done: 3 }))).toEqual({ main: ['done'], side: ['working'], links: [] });
    expect(overviewLayout(counts({ unread: 1, done: 3 })).main).toEqual(['unread']);
    expect(overviewLayout(counts({ 'needs-you': 1, done: 3 })).links).toEqual(['done']);
  });

  it('leaves out a section with no sessions', () => {
    expect(overviewLayout(counts({ interrupted: 1 }))).toEqual({ main: [], side: [], links: ['interrupted'] });
  });
});

describe('a page of a preview', () => {
  it('shows at most three, six, two and two', () => {
    expect(OVERVIEW_LIMITS).toMatchObject({ 'needs-you': 3, working: 6, unread: 2, review: 2 });
  });

  it('says its range with an en dash, and the number alone on a page of one', () => {
    const range = (page: number) => previewPage(ids(5), 2, page).range;
    expect([range(0), range(1), range(2)]).toEqual(['1–2 of 5', '3–4 of 5', '5 of 5']);
  });

  it('has no range when everything fits', () => {
    expect(previewPage(ids(2), 2, 0)).toEqual({ rows: ids(2), page: 0, pages: 1, range: null });
    expect(previewPage([], 2, 0)).toEqual({ rows: [], page: 0, pages: 1, range: null });
  });

  it('falls back to the last page when the one asked for is gone, and to the first for nonsense', () => {
    expect(previewPage(ids(3), 2, 7)).toMatchObject({ rows: ['s3'], page: 1 });
    expect(previewPage(ids(3), 2, -1).page).toBe(0);
    expect(previewPage(ids(3), 2, Number.NaN).page).toBe(0);
  });
});

describe('keeping rows in place', () => {
  it('holds while the section is used, keeps the order on a later page, and is live otherwise', () => {
    expect(previewHold({ engaged: true, page: 0 })).toBe('still');
    expect(previewHold({ engaged: true, page: 2 })).toBe('still');
    expect(previewHold({ engaged: false, page: 1 })).toBe('order');
    expect(previewHold({ engaged: false, page: 0 })).toBe('live');
  });

  it('follows the section while live, and when nothing was listed yet', () => {
    expect(heldOrder(['a', 'b'], ['b', 'a'], 'live')).toEqual(['b', 'a']);
    expect(heldOrder([], ['b', 'a'], 'still')).toEqual(['b', 'a']);
  });

  it('does not reorder by activity on a later page; what left is gone and what is new comes last', () => {
    expect(heldOrder(['a', 'b', 'c'], ['new', 'c', 'a'], 'order')).toEqual(['a', 'c', 'new']);
  });

  it('moves nothing while still: one that left keeps its place', () => {
    expect(heldOrder(['a', 'b', 'c'], ['new', 'c', 'a'], 'still')).toEqual(['a', 'b', 'c', 'new']);
  });

  it('lets one go that was answered here or no longer exists, even while still', () => {
    expect(heldOrder(['a', 'b', 'c'], ['b', 'c'], 'still', (id) => id === 'a')).toEqual(['b', 'c']);
  });

  it('keeps one that is still in its section, whatever else was said of it', () => {
    expect(heldOrder(['a', 'b'], ['b', 'a'], 'still', () => true)).toEqual(['a', 'b']);
  });

  it('gives the same answer twice', () => {
    const once = heldOrder(['a', 'b'], ['c', 'b'], 'still');
    expect(heldOrder(once, ['c', 'b'], 'still')).toEqual(once);
  });
});

describe('running sessions by computer', () => {
  it('groups them in the order given, this computer\'s own under no name', () => {
    const at = (id: string, runsOn?: string) => ({ id, runsOn });
    expect(byComputer([at('a', 'studio'), at('b'), at('c', 'studio')])).toEqual([
      { computer: 'studio', sessions: [at('a', 'studio'), at('c', 'studio')] },
      { computer: undefined, sessions: [at('b')] },
    ]);
  });
});
