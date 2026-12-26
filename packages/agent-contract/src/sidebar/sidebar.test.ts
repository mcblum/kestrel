import { describe, expect, it } from 'vitest';
import { workflowHeightIn, WORKFLOW_HEIGHT, EMPTY_SIDEBAR, FOLLOWUP_WIDTH, SETTINGS_WIDTH, clampFollowupWidth, clampSettingsWidth, MENU_ITEMS, PANE_WIDTH, SIDEBAR_WIDTH, arrange, clampPaneWidth, clampWidth, menuOrder, place, placeMenuItem, placeProject, placeTag, placeWorkstream, sanitizeSidebar, toggleCollapsed, toggleHidden, toggleShowCompleted, unfoldPath, pathStep } from './sidebar.ts';

const id = (x: string) => x;

describe('arranging the sidebar', () => {
  it('keeps the given order when nothing has been dragged', () => {
    expect(arrange(['a', 'b', 'c'], id, [])).toEqual(['a', 'b', 'c']);
  });
  it('follows the saved order and puts new items first', () => {
    expect(arrange(['a', 'b', 'c', 'new'], id, ['c', 'a', 'b', 'gone'])).toEqual(['new', 'c', 'a', 'b']);
  });
});

describe('dropping an item', () => {
  const present = ['a', 'b', 'c', 'd'];
  it('goes before the row it was dropped on', () => {
    expect(place([], present, 'd', 'b')).toEqual(['a', 'd', 'b', 'c']);
  });
  it('goes after it when dropped on the lower half', () => {
    expect(place([], present, 'a', 'c', true)).toEqual(['b', 'c', 'a', 'd']);
  });
  it('goes to the end with no target, or when the target is unknown', () => {
    expect(place([], present, 'a', null)).toEqual(['b', 'c', 'd', 'a']);
    expect(place([], present, 'a', 'zzz')).toEqual(['b', 'c', 'd', 'a']);
  });
  it('builds on an earlier order and drops ids that are no longer shown', () => {
    expect(place(['d', 'gone', 'c', 'b', 'a'], present, 'a', 'd')).toEqual(['a', 'd', 'c', 'b']);
  });
  it('dropping a row on itself changes nothing about the others', () => {
    expect(place(['a', 'b', 'c', 'd'], present, 'b', 'b').filter((x) => x !== 'b')).toEqual(['a', 'c', 'd']);
  });
});

describe('reordering groups and projects', () => {
  it('a group moves among the top-level items, before or after a session or another group', () => {
    // Groups g1, g2 and top-level sessions s1, s2 share one order.
    const present = ['g1', 's1', 'g2', 's2'];
    expect(place(['g1', 's1', 'g2', 's2'], present, 'g2', 'g1')).toEqual(['g2', 'g1', 's1', 's2']);
    expect(place(['g1', 's1', 'g2', 's2'], present, 'g1', 's2', true)).toEqual(['s1', 'g2', 's2', 'g1']);
  });
  it('places a project before or after another and keeps the session order untouched', () => {
    const prefs = { ...EMPTY_SIDEBAR, order: ['s1', 'g1'] };
    const present = ['pA', 'pB', 'pC'];
    expect(placeProject(prefs, present, 'pC', 'pA')).toEqual({ ...prefs, projectOrder: ['pC', 'pA', 'pB'] });
    expect(placeProject(prefs, present, 'pA', 'pB', true).projectOrder).toEqual(['pB', 'pA', 'pC']);
  });
  it('builds on an earlier project order; a project it does not know yet comes first', () => {
    const prefs = { ...EMPTY_SIDEBAR, projectOrder: ['pB', 'pA'] };
    expect(placeProject(prefs, ['pA', 'pB', 'pNew'], 'pA', 'pB').projectOrder).toEqual(['pNew', 'pA', 'pB']);
    expect(arrange(['pA', 'pB', 'pNew'], id, ['pB', 'pA'])).toEqual(['pNew', 'pB', 'pA']);
  });
});

describe('collapsing and stored values', () => {
  it('toggles a key', () => {
    const once = toggleCollapsed(EMPTY_SIDEBAR, 'projects');
    expect(once.collapsed).toEqual(['projects']);
    expect(toggleCollapsed(once, 'projects').collapsed).toEqual([]);
  });
  it('holds a dragged width inside its limits and ignores a stored value that is not a number', () => {
    expect(clampWidth(50)).toBe(SIDEBAR_WIDTH.min);
    expect(clampWidth(9000)).toBe(SIDEBAR_WIDTH.max);
    expect(clampWidth(301.6)).toBe(302);
    expect(sanitizeSidebar({ width: 9000 }).width).toBe(SIDEBAR_WIDTH.max);
    expect(sanitizeSidebar({ width: 'wide' }).width).toBeUndefined();
    expect(clampPaneWidth(10)).toBe(PANE_WIDTH.min);
    expect(sanitizeSidebar({ paneWidth: 99999 }).paneWidth).toBe(PANE_WIDTH.max);
  });
  it('keeps only strings from stored data', () => {
    expect(sanitizeSidebar({ order: ['a', 3, 'a', ''], collapsed: 'x' })).toEqual({ order: ['a'], collapsed: [] });
    expect(sanitizeSidebar(null)).toEqual(EMPTY_SIDEBAR);
  });
  it('keeps a stored project order as clean strings', () => {
    expect(sanitizeSidebar({ order: [], collapsed: [], projectOrder: ['pA', 7, 'pA', '', 'pB'] }).projectOrder).toEqual(['pA', 'pB']);
    expect(sanitizeSidebar({ projectOrder: 'pA' }).projectOrder).toBeUndefined();
  });
  it('loads prefs stored before projects had an order', () => {
    const old = sanitizeSidebar({ order: ['g1', 's1'], collapsed: ['projects'], width: 300 });
    expect(old).toEqual({ order: ['g1', 's1'], collapsed: ['projects'], width: 300 });
    expect(placeProject(old, ['pA', 'pB'], 'pB', 'pA').projectOrder).toEqual(['pB', 'pA']);
  });
});

describe('hiding the sidebar', () => {
  it('toggles, keeping everything else, and is stored only while hidden', () => {
    const shown = { ...EMPTY_SIDEBAR, width: 300, collapsed: ['tags'] };
    const hidden = toggleHidden(shown);
    expect(hidden).toEqual({ ...shown, hidden: true });
    expect(toggleHidden(hidden)).toEqual(shown);
    expect('hidden' in toggleHidden(hidden)).toBe(false);
  });

  it('survives a reload; anything but true reads as shown', () => {
    expect(sanitizeSidebar({ hidden: true }).hidden).toBe(true);
    expect(sanitizeSidebar({ hidden: 'yes' }).hidden).toBeUndefined();
    expect(sanitizeSidebar({}).hidden).toBeUndefined();
  });
});

describe('the tag order', () => {
  it('takes a dragged tag beside another and keeps only clean ids when read back', () => {
    const prefs = { ...EMPTY_SIDEBAR, tagOrder: ['infra', 'plat-1'] };
    expect(placeTag(prefs, ['infra', 'plat-1', 'release'], 'release', 'infra').tagOrder).toEqual(['release', 'infra', 'plat-1']);
    expect(sanitizeSidebar({ order: [], collapsed: [], tagOrder: ['a', 3, 'a', 'b'] }).tagOrder).toEqual(['a', 'b']);
    expect(sanitizeSidebar({ order: [], collapsed: [] }).tagOrder).toBeUndefined();
  });
});

describe('the session order choice', () => {
  it('survives a reload and is dropped when unknown, keeping the dragged order beside it', () => {
    expect(sanitizeSidebar({ order: ['s2', 's1'], collapsed: [], sessionOrder: 'custom' })).toEqual({ order: ['s2', 's1'], collapsed: [], sessionOrder: 'custom' });
    expect(sanitizeSidebar({ sessionOrder: 'recent' }).sessionOrder).toBe('recent');
    expect(sanitizeSidebar({ sessionOrder: 'alphabetical' }).sessionOrder).toBeUndefined();
  });
});

describe('the order of workstreams', () => {
  it('is kept by id, survives a round trip, and puts a new workstream first', () => {
    const placed = placeWorkstream(EMPTY_SIDEBAR, ['a', 'b', 'c'], 'c', 'a');
    expect(placed.workstreamOrder).toEqual(['c', 'a', 'b']);
    expect(sanitizeSidebar(JSON.parse(JSON.stringify(placed))).workstreamOrder).toEqual(['c', 'a', 'b']);
    expect(sanitizeSidebar({}).workstreamOrder).toBeUndefined();
    expect(arrange(['new', 'a', 'b', 'c'], (id) => id, placed.workstreamOrder!)).toEqual(['new', 'c', 'a', 'b']);
  });
});

describe('the top menu order', () => {
  it('is the shipped order until a row is dragged', () => {
    expect(menuOrder(EMPTY_SIDEBAR)).toEqual([...MENU_ITEMS]);
  });

  it('puts a dragged row before or after the row it is dropped on', () => {
    const moved = placeMenuItem(EMPTY_SIDEBAR, 'pull-requests', 'overview');
    expect(menuOrder(moved)).toEqual(['pull-requests', 'overview', 'feed', 'bearings', 'new-session', 'artifacts', 'jobs', 'code-reviews', 'factories', 'tickets', 'updates']);
    expect(menuOrder(placeMenuItem(moved, 'overview', 'tickets', true))).toEqual(['pull-requests', 'feed', 'bearings', 'new-session', 'artifacts', 'jobs', 'code-reviews', 'factories', 'tickets', 'overview', 'updates']);
  });

  it('keeps a row the saved order does not know after the ones it does', () => {
    expect(menuOrder({ ...EMPTY_SIDEBAR, menuOrder: ['new-session', 'overview'] })).toEqual(['new-session', 'overview', 'feed', 'bearings', 'artifacts', 'pull-requests', 'jobs', 'code-reviews', 'factories', 'tickets', 'updates']);
  });

  it('puts Feed right after the Overview until it is dragged itself, wherever the Overview was dragged to', () => {
    const before = ['bearings', 'tickets', 'overview', 'new-session', 'artifacts', 'pull-requests', 'jobs', 'code-reviews', 'factories', 'updates'];
    expect(menuOrder({ ...EMPTY_SIDEBAR, menuOrder: before }).slice(0, 5)).toEqual(['bearings', 'tickets', 'overview', 'feed', 'new-session']);
    expect(menuOrder({ ...EMPTY_SIDEBAR, menuOrder: ['feed', 'overview'] }).slice(0, 2)).toEqual(['feed', 'overview']);
    expect(MENU_ITEMS.slice(0, 2)).toEqual(['overview', 'feed']);
  });

  it('ignores anything that is not a menu row', () => {
    expect(placeMenuItem(EMPTY_SIDEBAR, 'nope', 'overview')).toBe(EMPTY_SIDEBAR);
    expect(sanitizeSidebar({ order: [], collapsed: [], menuOrder: ['tickets', 'nope', 3, 'overview'] }).menuOrder).toEqual(['tickets', 'overview']);
  });
});

describe('showing completed workstreams', () => {
  it('toggles, keeping everything else, and is stored only while they are listed', () => {
    const listed = toggleShowCompleted(EMPTY_SIDEBAR);
    expect(listed).toEqual({ ...EMPTY_SIDEBAR, showCompleted: true });
    expect(toggleShowCompleted(listed)).toEqual(EMPTY_SIDEBAR);
    expect('showCompleted' in toggleShowCompleted(listed)).toBe(false);
  });

  it('is kept by sanitizeSidebar only when it is true', () => {
    expect(sanitizeSidebar({ showCompleted: true }).showCompleted).toBe(true);
    expect(sanitizeSidebar({ showCompletedSessions: true })).toMatchObject({ showCompletedSessions: true });
    expect(sanitizeSidebar({ showCompletedSessions: true }).showCompleted).toBeUndefined();
    expect(sanitizeSidebar({ showCompleted: 'yes' }).showCompleted).toBeUndefined();
  });
});

describe('unfoldPath', () => {
  const folded = { ...EMPTY_SIDEBAR, collapsed: ['projects', 'g1', 'session:s1', 'workstream:w1', 'other'] };
  it('opens a section, a group, a session and a workstream by taking their keys out, and a project by putting its key in', () => {
    const path = [[pathStep('section', 'projects'), pathStep('project', 'p1'), pathStep('group', 'g1')].join('|'), pathStep('session', 's1'), pathStep('workstream', 'w1')];
    expect(unfoldPath(folded, path).collapsed).toEqual(['other', 'open:p1']);
  });
  it('is the same prefs when everything on the way is open', () => {
    const open = { ...EMPTY_SIDEBAR, collapsed: ['open:p1'] };
    expect(unfoldPath(open, [pathStep('project', 'p1'), pathStep('section', 'projects')])).toBe(open);
  });
});

describe('the pinned followup column width', () => {
  it('keeps a dragged width inside its limits and drops one that is not a number', () => {
    expect(sanitizeSidebar({ order: [], collapsed: [], followupWidth: 50 }).followupWidth).toBe(FOLLOWUP_WIDTH.min);
    expect(sanitizeSidebar({ order: [], collapsed: [], followupWidth: 9999 }).followupWidth).toBe(FOLLOWUP_WIDTH.max);
    expect(sanitizeSidebar({ order: [], collapsed: [], followupWidth: 333.4 }).followupWidth).toBe(333);
    expect(sanitizeSidebar({ order: [], collapsed: [], followupWidth: 'wide' }).followupWidth).toBeUndefined();
    expect(clampFollowupWidth(FOLLOWUP_WIDTH.initial)).toBe(FOLLOWUP_WIDTH.initial);
  });
});

describe('the workflows under a followup', () => {
  it('take half the column until dragged, and never crowd out the followup above or vanish below', () => {
    expect(workflowHeightIn(undefined, 800)).toBe(400);
    expect(workflowHeightIn(300, 800)).toBe(300);
    expect(workflowHeightIn(10, 800)).toBe(WORKFLOW_HEIGHT.min);
    expect(workflowHeightIn(790, 800)).toBe(800 - WORKFLOW_HEIGHT.above);
  });

  it('keep a dragged height in the prefs, and drop one that is not a number', () => {
    expect(sanitizeSidebar({ order: [], collapsed: [], workflowHeight: 333.4 }).workflowHeight).toBe(333);
    expect(sanitizeSidebar({ order: [], collapsed: [], workflowHeight: 'tall' }).workflowHeight).toBeUndefined();
  });
});


it('migrates old destination folds without overriding explicit account visibility', () => {
  const sidebar = sanitizeSidebar({ collapsed: ['projects', 'menu-unpinned:updates', 'menu-unpinned:jobs'], menuHidden: { updates: false } });
  expect(sidebar.collapsed).toEqual(['projects']);
  expect(sidebar.menuHidden).toEqual({ updates: false, jobs: true });
  expect(sanitizeSidebar(sidebar)).toEqual(sidebar);
});

describe("the width of Settings' list", () => {
  it('is kept through a save and a read, inside its limits, apart from the other widths', () => {
    const kept = sanitizeSidebar(JSON.parse(JSON.stringify({ order: [], collapsed: [], width: 300, followupWidth: 333, settingsWidth: 280.4 })));
    expect(kept).toMatchObject({ width: 300, followupWidth: 333, settingsWidth: 280 });
    expect(sanitizeSidebar({ order: [], collapsed: [], settingsWidth: 10 }).settingsWidth).toBe(SETTINGS_WIDTH.min);
    expect(sanitizeSidebar({ order: [], collapsed: [], settingsWidth: 9999 }).settingsWidth).toBe(SETTINGS_WIDTH.max);
    expect(sanitizeSidebar({ order: [], collapsed: [], settingsWidth: 'wide' }).settingsWidth).toBeUndefined();
    expect(clampSettingsWidth(SETTINGS_WIDTH.initial)).toBe(SETTINGS_WIDTH.initial);
  });
});
