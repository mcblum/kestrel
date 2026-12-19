// Bearings' live page and settings, their pure part (src/bearings/liveView.ts): the slice keeps identity across
// pushes, which state and status line show, the page's paging, and the tally's rows in words.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BearingsMomentRow, BearingsStatus, BearingsView } from '@kestrel/server/bearings-status';
import { readFileSync } from 'node:fs';
import { BEARINGS_LIMIT_KEYS, bearingsLimitProblem, checkBearingsLimits, DEFAULT_BEARINGS_LIMITS } from '@kestrel/server/bearings-limits';
import { ZERO_TOTALS, type SpendPeriod } from '@kestrel/server/bearings-spend';
import type { ModelPreset } from '@kestrel/agent-contract/shared/who-does-what';
import {
  asBearingsView,
  backfillConfirmText,
  backfillOffer,
  backfillOfferText,
  bearingsPresets,
  matchingMoments,
  momentsByBearing,
  momentsShown,
  NO_SESSIONS_IN_7_DAYS,
  NOT_REPORTED,
  OFF_STATE_TEXT,
  passedOverText,
  pageStateOf,
  placingAgent,
  shareBearingsView,
  spendRows,
  ASK_KINDS_BUILT,
  limitsToSave,
  PLACING_SHOWN,
  SHOWN_LIMITS,
  shownLimitProblem,
  statusLineOf,
  waitingText,
  workPeriodBounds,
  withChoice,
  withOn,
} from '../src/bearings/liveView.ts';

const moment = (id: string, extra: Partial<BearingsMomentRow> = {}): BearingsMomentRow => ({
  id, sessionId: 's1', title: 'Release notes', projectId: 'p1', kind: 'decision', text: `Moment ${id}.`, quote: 'quote', at: 1_000, ref: { from: 'u1', at: 'a1', place: 1 }, archived: false, ...extra,
});

const period = (): SpendPeriod => ({ byKind: { read: ZERO_TOTALS, place: ZERO_TOTALS, summary: ZERO_TOTALS }, byModel: [] });

const status = (extra: Partial<BearingsStatus> = {}): BearingsStatus => ({
  on: true, since: 0, includeImported: false, backfilling: false, waiting: 0, reading: false, lastRead: null, lastChecked: null, paused: null, lastFailure: null,
  reader: { agent: 'claude', model: '', preset: null, note: null }, keptOffNote: null, settings: { reading: null, placing: null, limits: DEFAULT_BEARINGS_LIMITS }, ...extra,
});

const view = (moments: BearingsMomentRow[], extra: Partial<BearingsStatus> = {}): BearingsView => ({ status: status(extra), moments, spend: { today: period(), last7: period(), last30: period() } });

/** The same view as the server would send it again: every object new. */
const again = (v: BearingsView): BearingsView => JSON.parse(JSON.stringify(v)) as BearingsView;

test('recap periods follow local days and the previous calendar week across a year boundary', () => {
  const now = new Date(2026, 0, 1, 17);
  assert.deepEqual(workPeriodBounds('yesterday', now), [+new Date(2025, 11, 31), +new Date(2026, 0, 1)]);
  assert.deepEqual(workPeriodBounds('last-week', now), [+new Date(2025, 11, 22), +new Date(2025, 11, 29)]);
});

test('filters and grouped counts include matching records beyond the first 200 moments', () => {
  const active = Array.from({ length: 201 }, (_, i) => moment(String(i), { kind: 'deferred', bearingId: 'rollout', completed: false }));
  const reviewed = moment('review', { kind: 'change', bearingId: 'rollout', completed: true });
  const separate = moment('old', { kind: 'decision', bearingId: 'legacy', completed: false });
  const all = view([...active, reviewed, separate]);
  assert.equal(momentsByBearing(matchingMoments({ ...all, hiddenBearings: ['legacy'] }, 'all', ''))[0]?.[1].length, 202);
  assert.deepEqual(matchingMoments(all, 'completed', 'change'), [reviewed]);
  assert.equal(momentsByBearing(matchingMoments(all, 'open', 'deferred'))[0]?.[1].length, 201);
  assert.deepEqual(matchingMoments({ ...all, hiddenBearings: ['legacy'] }, 'hidden', 'decision'), [separate]);
  assert.deepEqual(matchingMoments(all, 'open', 'decision'), [separate]);
});

test('a view pushed again unchanged keeps the held one, whole', () => {
  const held = view([moment('a'), moment('b')]);
  assert.equal(shareBearingsView(held, again(held)), held);
});

test('a moment that did not change keeps its identity when the status moves', () => {
  const held = view([moment('a'), moment('b')]);
  const next = again(held);
  next.status.waiting = 3;
  const shared = shareBearingsView(held, next);
  assert.notEqual(shared, held);
  assert.equal(shared.moments, held.moments);
  assert.equal(shared.status.settings, held.status.settings);
  assert.equal(shared.spend, held.spend);
  assert.equal(shared.status.waiting, 3);
});

test('a new moment is added and the others keep their identity', () => {
  const held = view([moment('a'), moment('b')]);
  const next = again(held);
  next.moments.unshift(moment('c', { at: 2_000 }));
  const shared = shareBearingsView(held, next);
  assert.deepEqual(shared.moments.map((m) => m.id), ['c', 'a', 'b']);
  assert.equal(shared.moments[1], held.moments[0]);
  assert.equal(shared.moments[2], held.moments[1]);
});

test('a changed moment is replaced, and a changed limit gives new settings', () => {
  const held = view([moment('a')]);
  const next = again(held);
  next.moments[0]!.title = 'Renamed';
  next.status.settings.limits.asksADay = 50;
  const shared = shareBearingsView(held, next);
  assert.notEqual(shared.moments[0], held.moments[0]);
  assert.equal(shared.moments[0]!.title, 'Renamed');
  assert.notEqual(shared.status.settings.limits, held.status.settings.limits);
  assert.equal(shared.status.settings.limits.asksADay, 50);
});

test('what is not a view is not taken', () => {
  assert.equal(asBearingsView(null), null);
  assert.equal(asBearingsView({ status: {}, moments: 'x', spend: {} }), null);
  const v = view([]);
  assert.equal(asBearingsView(v), v);
});

test('the switch and a choice show at once, and an unchanged one is the same view', () => {
  const v = view([], { on: false });
  assert.equal(withOn(v, true).status.on, true);
  assert.equal(withOn(v, false), v);
  assert.equal(withChoice(v, 'reading', 'p1').status.settings.reading, 'p1');
  assert.equal(withChoice(v, 'reading', null), v);
});

test('which state the page shows', () => {
  assert.equal(pageStateOf(null, true), 'loading');
  assert.equal(pageStateOf(view([], { on: false }), true), 'off');
  assert.equal(pageStateOf(view([moment('a')], { on: false }), true), 'off');
  assert.equal(pageStateOf(view([]), true), 'nothing-read');
  assert.equal(pageStateOf(view([]), false), 'no-sessions');
  assert.equal(pageStateOf(view([moment('a')]), true), 'moments');
});

test('the status line: no reader first, then paused, then reading earlier sessions, then a pass', () => {
  assert.equal(statusLineOf(status()), null);
  assert.equal(statusLineOf(status({ on: false, reading: true })), null);
  assert.equal(statusLineOf(status({ reading: true, waiting: 1 })), 'Reading. 1 session waits.');
  assert.equal(statusLineOf(status({ reading: true })), 'Reading.');
  assert.equal(statusLineOf(status({ reading: true, backfilling: true, waiting: 14 })), 'Reading earlier sessions. 14 sessions wait.');
  const paused = { kind: 'day-limit', used: 200, limit: 200, text: 'Paused until tomorrow: 200 of 200 asks used. 14 sessions wait.' } as const;
  assert.equal(statusLineOf(status({ reading: true, backfilling: true, paused })), paused.text);
  assert.equal(statusLineOf(status({ paused, reader: { agent: null, reason: 'No agent can read.' } })), 'No agent can read.');
});

test('the moments are shown a page at a time', () => {
  const list = Array.from({ length: 25 }, (_, i) => i);
  assert.deepEqual(momentsShown(list, 1, 10), { shown: list.slice(0, 10), more: true });
  assert.deepEqual(momentsShown(list, 2, 10).shown.length, 20);
  const all = momentsShown(list, 3, 10);
  assert.equal(all.shown, list);
  assert.equal(all.more, false);
  assert.equal(momentsShown(list, 0, 10).shown.length, 10);
});

test('the backfill offer and its confirmation say the real counts', () => {
  assert.equal(backfillOfferText(null), 'Also read the last 7 days');
  assert.equal(backfillOfferText({ sessions: 23, asks: 40, imported: 2 }), 'Also read the last 7 days (23 sessions, about 40 asks)');
  assert.equal(backfillOfferText({ sessions: 1, asks: 1, imported: 0 }), 'Also read the last 7 days (1 session, about 1 ask)');
  assert.equal(backfillConfirmText({ sessions: 5, asks: 9, imported: 0 }), '5 sessions, about 9 asks.');
});

const preset = (id: string, agent: ModelPreset['agent']): ModelPreset => ({ id, name: id, agent, model: '', effort: '', fast: false });

test('no Codex preset is offered, and placing says which agent it runs on', () => {
  const presets = [preset('fast', 'claude'), preset('cx', 'codex'), preset('oc', 'opencode')];
  assert.deepEqual(bearingsPresets(presets).map((p) => p.id), ['fast', 'oc']);
  assert.equal(placingAgent('oc', presets, 'claude'), 'opencode');
  assert.equal(placingAgent(null, presets, 'opencode'), 'opencode');
  assert.equal(placingAgent('cx', presets, 'claude'), 'claude');
  assert.equal(placingAgent('gone', presets, null), null);
});

test('the tally keeps the four token numbers apart and says "not reported"', () => {
  const p = period();
  p.byKind.read = { ...ZERO_TOTALS, asks: 4, failed: 1, unreported: 1, input: 120, cacheRead: 30, cacheWrite: 900, output: 45, moments: 6 };
  const [read] = spendRows(p);
  assert.deepEqual(
    { label: read!.label, asks: read!.asks, input: read!.input, cacheRead: read!.cacheRead, cacheWrite: read!.cacheWrite, output: read!.output, bought: read!.bought },
    { label: 'Reading', asks: '4 · 1 failed · 1 not reported', input: '120', cacheRead: '30', cacheWrite: '900', output: '45', bought: '6 moments kept' },
  );
  p.byKind.read = { ...ZERO_TOTALS, asks: 2, unreported: 2 };
  const [none] = spendRows(p);
  assert.equal(none!.asks, '2');
  assert.equal(none!.input, NOT_REPORTED);
  assert.equal(none!.output, NOT_REPORTED);
});

test('the tally includes the daily summary ask', () => {
  assert.deepEqual(ASK_KINDS_BUILT, ['read', 'summary']);
  const p = period();
  p.byKind.place = { ...ZERO_TOTALS, asks: 2 };
  assert.deepEqual(spendRows(p).map((row) => row.label), ['Reading', 'Summarising']);
});

test('daily summaries use the existing reader choice', () => {
  assert.equal(PLACING_SHOWN, false);
  const settings = readFileSync(new URL('../src/bearings/BearingsSettings.tsx', import.meta.url), 'utf8');
  assert.match(settings, /<SummaryModel status=/);
  for (const label of ['Provider', 'Model', 'Effort']) assert.ok(settings.includes('label="' + label + '"'));
  assert.match(settings, /<p className="br-line">\{CODEX_LEFT_OUT\}<\/p>/);
});

test('the limits shown leave out open threads, call the page size "Moments a page", and Save sends a whole valid set', () => {
  const shown = SHOWN_LIMITS.map((l) => l.key);
  assert.ok(!shown.includes('openThreads'));
  assert.deepEqual(shown, BEARINGS_LIMIT_KEYS.filter((k) => k !== 'openThreads'));
  assert.equal(SHOWN_LIMITS.find((l) => l.key === 'threadsAPage')?.label, 'Moments a page');
  assert.equal(SHOWN_LIMITS.find((l) => l.key === 'threadsAPage')?.plain, false);
  for (const { label } of SHOWN_LIMITS) assert.doesNotMatch(label, /thread/i);
  assert.match(shownLimitProblem('threadsAPage', 99) ?? '', /^Moments a page must be from 5 to 50/);
  assert.equal(shownLimitProblem('threadsAPage', 20), null);
  assert.equal(shownLimitProblem('asksADay', 5), bearingsLimitProblem('asksADay', 5));

  const now = { ...DEFAULT_BEARINGS_LIMITS, openThreads: 700 };
  const sent = limitsToSave(now, { asksADay: 300, threadsAPage: 20 });
  assert.deepEqual(sent, { ...now, asksADay: 300, threadsAPage: 20 });
  assert.deepEqual(Object.keys(sent).sort(), [...BEARINGS_LIMIT_KEYS].sort());
  assert.deepEqual(checkBearingsLimits(sent, DEFAULT_BEARINGS_LIMITS), { ok: true, limits: sent });
});

test('the 7-day offer: with sessions it is offered with the counts; with none it is shown disabled with the reason; not known yet it is offered', () => {
  assert.deepEqual(backfillOffer({ sessions: 23, asks: 40, imported: 0 }), { text: 'Also read the last 7 days (23 sessions, about 40 asks)', enabled: true, reason: null });
  assert.deepEqual(backfillOffer({ sessions: 0, asks: 0, imported: 3 }), { text: 'Also read the last 7 days', enabled: false, reason: NO_SESSIONS_IN_7_DAYS });
  assert.equal(NO_SESSIONS_IN_7_DAYS, 'No sessions in the last 7 days to read.');
  assert.deepEqual(backfillOffer(null), { text: 'Also read the last 7 days', enabled: true, reason: null });
});

test('the off state says what stage 1 does, and nothing about threads', () => {
  assert.doesNotMatch(OFF_STATE_TEXT, /thread/i);
  for (const said of ['decided', 'changed', 'put off', 'exchange', 'your own plan']) assert.match(OFF_STATE_TEXT, new RegExp(said));
});

test('the waiting line says the last read, and a later pass with nothing to read apart, each with its own words', () => {
  assert.equal(waitingText(status({ waiting: 1 })), '1 session waiting · Nothing read yet');
  const read = { at: 0, sessions: 1, moments: 3, asks: 1 };
  assert.match(waitingText(status({ waiting: 3, lastRead: read })), /^3 sessions waiting · Last read .+: 1 session, 3 moments, 1 ask$/);
  assert.match(waitingText(status({ waiting: 0, lastRead: read, lastChecked: 60_000 })), /^0 sessions waiting · Last read .+: 1 session, 3 moments, 1 ask · Checked .+, nothing to read$/);
  assert.match(waitingText(status({ lastChecked: 60_000 })), /^0 sessions waiting · Nothing read yet · Checked .+, nothing to read$/);
});

test('stretches passed over are said in one line, only when there are any', () => {
  const spend = () => ({ today: period(), last7: period(), last30: period() });
  assert.equal(passedOverText(spend()), null);
  const one = spend();
  one.last30.byKind.read = { ...ZERO_TOTALS, asks: 2, passedOver: 1 };
  assert.equal(passedOverText(one), '1 stretch could not be read in the last 30 days.');
  const two = spend();
  two.last30.byKind.read = { ...ZERO_TOTALS, asks: 4, passedOver: 2 };
  assert.equal(passedOverText(two), '2 stretches could not be read in the last 30 days.');
});

test('Monday includes Friday through Sunday across the fall clock change, and Tuesday reports Monday', async () => {
  const { dailyBrief } = await import('../src/bearings/briefOutcomes.ts');
  const days = ['Thursday', 'Friday', 'Saturday', 'Sunday', 'Monday'];
  const rows = days.map((day, index) => moment(day, {
    at: new Date(2026, 9, 29 + index).getTime(), kind: 'change', completed: true,
  }));
  const monday = dailyBrief(view(rows), new Date(2026, 10, 2, 9));
  assert.equal(monday.date.getTime(), +new Date(2026, 9, 30));
  assert.equal(monday.end, +new Date(2026, 10, 2));
  assert.deepEqual(monday.stories.flatMap(story => story.outcomes.map(row => row.id)).sort(), ['Friday', 'Saturday', 'Sunday']);
  const tuesday = dailyBrief(view(rows), new Date(2026, 10, 3, 9));
  assert.deepEqual(tuesday.stories.flatMap(story => story.outcomes.map(row => row.id)), ['Monday']);
});

test('the brief keeps yesterday’s outcomes and reconciles open actions through today', async () => {
  const { dailyBrief } = await import('../src/bearings/briefOutcomes.ts');
  const now = new Date(2026, 11, 2, 12);
  const yesterday = new Date(2026, 11, 1, 17).getTime();
  const brief = { topic: 'Permission inheritance', headline: 'Child sessions inherit permissions', role: 'outcome' } as const;
  const rows = [
    moment('resolved', { at: +now, brief: { ...brief, role: 'resolved' } }),
    moment('noise', { at: yesterday + 2, brief: { ...brief, role: 'omit' } }),
    moment('ci', { at: yesterday + 1, brief: { ...brief, role: 'detail' } }),
    moment('mr', { at: yesterday, brief }),
    moment('old-open', { at: yesterday - 1, brief: { ...brief, role: 'open' } }),
    moment('hidden', { at: yesterday, bearingId: 'hidden', kind: 'deferred' }),
    moment('dismissed', { sessionId: 'dismissed-session', at: yesterday + 1, kind: 'deferred', dismissed: true }),
    moment('previous', { sessionId: 'dismissed-session', at: yesterday, kind: 'deferred' }),
    moment('pending', { at: yesterday, kind: 'deferred' }),
    moment('stale', { sessionId: 'old-session', at: 100, kind: 'deferred' }),
  ];
  const summary = dailyBrief({ ...view(rows), hiddenBearings: ['hidden'] }, now);
  assert.ok(matchingMoments(view(rows), 'all', '').some(row => row.id === 'noise'));
  assert.deepEqual(summary.stories.flatMap(group => group.outcomes.map(row => row.id)), ['mr']);
  assert.deepEqual(summary.open.map(row => row.id), ['pending']);
});

test('Yesterday rolls a busy day up by initiative while follow-ups keep their own topics', async () => {
  const { dailyBrief } = await import('../src/bearings/briefOutcomes.ts');
  const now = new Date(2026, 11, 2, 12);
  const at = +new Date(2026, 11, 1, 16);
  const rows = Array.from({ length: 39 }, (_, i) => moment(String(i), {
    at: at - i, sessionId: 'session-' + i, objective: 'Deployment history',
    brief: { topic: 'Step ' + i, headline: 'Completed step ' + i, role: 'outcome' },
  }));
  const followUps = ['Verify rollout', 'Choose retention period'].map(topic => moment(topic, {
    at, objective: 'Deployment history', brief: { topic, headline: topic, role: 'open' },
  }));
  const summary = dailyBrief(view([...rows, ...followUps]), now);
  assert.deepEqual(summary.stories.map(group => group.title), ['Deployment history']);
  assert.deepEqual(summary.stories[0]?.outcomes, rows);
  assert.deepEqual(summary.open.map(row => row.id), followUps.map(row => row.id));
  const distinct = rows.map(row => ({ ...row, objective: 'Initiative ' + row.id }));
  for (const limit of [5, 3, 2, 1]) {
    const { stories } = dailyBrief(view(distinct), now, limit);
    assert.equal(stories.length, limit);
    assert.deepEqual(stories.flatMap(group => group.outcomes.map(row => row.id)).sort(), distinct.map(row => row.id).sort());
  }
  const mixed = distinct.map((row, i) => ({
    ...row, kind: i % 2 ? 'change' as const : 'decision' as const,
    objective: i % 7 === 0 ? 'Code reviews' : row.objective,
  }));
  for (const limit of [5, 3, 2, 1]) {
    const { stories } = dailyBrief(view(mixed), now, limit);
    assert.ok(stories.length <= limit);
    assert.equal(new Set(stories.map(group => group.title)).size, stories.length);
    assert.deepEqual(stories.flatMap(group => group.outcomes.map(row => row.id)).sort(), mixed.map(row => row.id).sort());
  }
  const initiative = 'Deployment history and release tracing';
  const historical = rows.map(row => ({ ...row, objective: initiative }));
  const shuffled = historical.slice().reverse();
  const other = { ...historical[0]!, id: 'other', objective: 'Deployment history and release planning', at: at + 1 };
  for (const limit of [5, 1]) {
    const { stories } = dailyBrief(view([...shuffled, other]), now, limit);
    assert.equal(stories.length, Math.min(limit, 2));
    assert.deepEqual(stories.flatMap(group => group.outcomes), [other, ...historical]);
  }
  const long = 'Argus can switch between master, staging and production';
  const old = moment('long', { at, objective: long, title: long, kind: 'change' });
  const story = dailyBrief(view([old]), now).stories[0]!;
  assert.equal(story.title, long);
});

test('a day without outcomes uses unfinished work, excluding hidden bearings and administrative noise', async () => {
  const { dailyBrief } = await import('../src/bearings/briefOutcomes.ts');
  const now = new Date(2026, 11, 2, 12);
  const at = +new Date(2026, 11, 1, 16);
  const brief = { topic: 'Rollout', headline: 'Investigating rollout delays', role: 'detail' } as const;
  const rows = [
    moment('investigation', { at, brief }),
    moment('pending', { at, brief: { ...brief, role: 'open' } }),
    moment('noise', { at, brief: { ...brief, role: 'omit' } }),
    moment('hidden', { at, brief, bearingId: 'hidden' }),
  ];
  const recap = dailyBrief({ ...view(rows), hiddenBearings: ['hidden'] }, now);
  assert.ok(recap.progressOnly);
  assert.deepEqual(recap.stories.flatMap(story => story.outcomes.map(row => row.id)), ['investigation', 'pending']);
});

test('recap changes from the lead reach the brief even if no moments changed', () => {
  const before = view([]);
  assert.equal(shareBearingsView(before, { ...before, recapStamp: 23 }).recapStamp, 23);
});

test('Next up follows unchecked items only from the contributing turns', async () => {
  const { recapSteps } = await import('../src/bearings/briefOutcomes.ts');
  const feature = { title: 'Deployment reports', sessions: [{ id: 'a', title: 'Deploy', turns: ['u'] }], next: 'Watch a deployment.' };
  const list = { id: 'f', sessionId: 'a', turn: 'first', anchors: ['u'], items: [
    { text: 'Merge the PR', checked: true }, { text: 'Verify a deployment', checked: false },
  ] } as import('@kestrel/server/followups').FollowupRow;
  assert.deepEqual(recapSteps(feature, [{ ...list, anchors: [] }, { ...list, sessionId: 'b' }]), { next: feature.next, lists: [] });
  assert.deepEqual(recapSteps(feature, [list]), { next: 'Verify a deployment', lists: [list] });
  for (const closed of [{ ...list, followupArchived: true }, { ...list, items: [list.items[0]!] }]) {
    assert.deepEqual(recapSteps(feature, [closed]), { next: '', lists: [] });
  }
});
