// Desktop notifications (shared/notifications.ts, notifications/*): which changes of status the
// user is told about, in what words, and the settings.
import { describe, expect, it } from 'vitest';
import { notificationsRoute } from './notifications/api.ts';
import { NotifyPrefsStore } from './notifications/prefs.ts';
import { archiveRefusedBody, archiveRefusedTitle } from './shared/archive-refusal.ts';
import { cannotStartText, scopeProblemNotices } from '@kestrel/agent-contract/shared/scope-of-work';
import { deskOnlyEvent, NOTHING_SEEN, notificationsOf, silentReason, tellsSomehow, bannerProblem, DEFAULT_NOTIFY, NOTIFY_KIND_LABEL, notifies, notifyEvents, notifyProblem, parseTarget, reviewNotifyEvents, sanitizeNotify, targetOf, ticketNotifyEvents, ticketsBefore, type Looking } from './shared/notifications.ts';

type S = Parameters<typeof notifyEvents>[1][number];
const session = (id: string, state: S['state'], note = '', extra: Partial<S> = {}): S => ({ id, title: `Session ${id}`, state, note, ...extra });
const AWAY: Looking = { focused: false, openSessionId: null };
const told = (before: S[] | null, after: S[], opts: { links?: { childId: string; kind: 'delegate' | 'handoff' | 'fork' }[]; prefs?: typeof DEFAULT_NOTIFY; looking?: Looking } = {}) =>
  notifyEvents(before, after, opts.links ?? [], opts.prefs ?? DEFAULT_NOTIFY, opts.looking ?? AWAY).map((e) => [e.kind, e.sessionId, e.body]);

describe('what the user is told about', () => {
  it('a working session that finishes, fails, or needs an answer', () => {
    const before = [session('a', 'running'), session('b', 'running'), session('c', 'running'), session('d', 'running')];
    const after = [session('a', 'done'), session('b', 'attention', 'Failed · The build broke'), session('c', 'attention', 'Needs you · Run pnpm install?'), session('d', 'done', '', { request: 'open' })];
    expect(told(before, after)).toEqual([
      ['done', 'a', 'Finished.'],
      ['failed', 'b', 'Failed · The build broke'],
      ['needs-you', 'c', 'Needs you · Run pnpm install?'],
      ['done', 'd', 'Finished. Its pull request is ready to review.'],
    ]);
  });

  it('announces a timed-out delegate once, including one whose worker is unreachable', () => {
    const running = session('a', 'running');
    for (const after of [session('a', 'done', 'Timed out · No agent activity.', { stopped: true }), session('a', 'interrupted', 'Timed out · Worker unreachable.')]) {
      expect(told([running], [after], { links: [{ childId: 'a', kind: 'delegate' }] })).toEqual([['failed', 'a', after.note]]);
      expect(told([after], [{ ...after }])).toEqual([]);
    }
  });

  it('announces the updated verdict once and opens its review session', () => {
    const review = { key: 'github.com/acme/app/7', host: 'github' as const, number: 7, sha: '123', url: 'u' };
    const before = session('a', 'running', 'Working…', { review });
    const after = session('a', 'done', 'Updated review · Request changes', { review });
    expect(told([before], [after])).toEqual([['review-request', 'a', after.note]]);
    expect(told([after], [{ ...after }])).toEqual([]);
    expect(told([before], [after], { looking: { focused: true, openSessionId: 'a' } })).toEqual([]);
  });

  it('nothing on the first push, for a new session, for one that did not change, or one the user stopped', () => {
    const working = session('a', 'running');
    expect(told(null, [session('a', 'done')])).toEqual([]);
    expect(told([], [session('a', 'done')])).toEqual([]);
    expect(told([working], [working])).toEqual([]);
    expect(told([working], [session('a', 'done', '', { stopped: true })])).toEqual([]);
    expect(told([working], [session('a', 'interrupted')])).toEqual([]);
    expect(told([session('a', 'done')], [session('a', 'done', 'renamed')])).toEqual([]);
  });

  it('a session that asks again after it was answered, but not one still waiting on the same thing', () => {
    const asking = session('a', 'attention', 'Needs you · Approve?');
    expect(told([asking], [session('a', 'attention', 'Needs you · Approve?')])).toEqual([]);
    expect(told([session('a', 'done')], [asking])).toEqual([['needs-you', 'a', 'Needs you · Approve?']]);
  });

  it('not the session in front of a focused window, but that one when the window is in the background', () => {
    const before = [session('a', 'running')];
    const after = [session('a', 'done')];
    expect(told(before, after, { looking: { focused: true, openSessionId: 'a' } })).toEqual([]);
    expect(told(before, after, { looking: { focused: true, openSessionId: 'b' } })).toHaveLength(1);
    expect(told(before, after, { looking: { focused: false, openSessionId: 'a' } })).toHaveLength(1);
  });

  it('not a delegate’s finish, which is its orchestrator’s news; its failure and its question still', () => {
    const links = [{ childId: 'a', kind: 'delegate' as const }, { childId: 'b', kind: 'delegate' as const }, { childId: 'c', kind: 'handoff' as const }];
    const before = [session('a', 'running'), session('b', 'running'), session('c', 'running')];
    const after = [session('a', 'done'), session('b', 'attention', 'Needs you · Approve?'), session('c', 'done')];
    expect(told(before, after, { links }).map(([kind, id]) => [kind, id])).toEqual([['needs-you', 'b'], ['done', 'c']]);
  });

  it('only the events switched on', () => {
    const prefs = { ...DEFAULT_NOTIFY, events: { 'needs-you': true, failed: false, done: false, 'review-request': false, ticket: false, 'pull-request': false, job: false, disk: false, workflow: false } };
    const before = [session('a', 'running'), session('b', 'running')];
    expect(told(before, [session('a', 'done'), session('b', 'attention', 'Needs you · ?')], { prefs }).map(([kind]) => kind)).toEqual(['needs-you']);
  });

  it('clips a long note', () => {
    const [event] = told([session('a', 'running')], [session('a', 'attention', `Failed · ${'x'.repeat(300)}`)]);
    expect(event![2]).toHaveLength(140);
  });
});

describe('the settings', () => {
  it('are on for all three with no sound until changed, and say when nothing is on', () => {
    expect(DEFAULT_NOTIFY).toEqual({ enabled: true, banner: true, sound: 'none', events: { 'needs-you': true, failed: true, done: true, 'review-request': true, ticket: true, 'pull-request': true, job: true, disk: true, workflow: true } });
    expect(notifies(DEFAULT_NOTIFY)).toBe(true);
    expect(notifies({ ...DEFAULT_NOTIFY, banner: false })).toBe(false);
    expect(notifies({ ...DEFAULT_NOTIFY, banner: false, sound: 'ping' })).toBe(true);
    expect(notifies({ ...DEFAULT_NOTIFY, events: { 'needs-you': false, failed: false, done: false, 'review-request': false, ticket: false, 'pull-request': false, job: false, disk: false, workflow: false } })).toBe(false);
  });

  it('refuse what they cannot use, with the reason, and read back anything unreadable as the default', () => {
    expect(notifyProblem(DEFAULT_NOTIFY)).toBeNull();
    expect(notifyProblem({ ...DEFAULT_NOTIFY, sound: 'gong' })).toBe('sound must be one of: none, chime, ping, pop.');
    expect(notifyProblem({ banner: 'yes', sound: 'none', events: {} })).toBe('banner must be true or false.');
    expect(notifyProblem({ banner: true, sound: 'none', events: { done: true } })).toMatch(/events must say true or false/);
    expect(sanitizeNotify({ banner: false, sound: 'gong', events: { done: false } })).toEqual({ enabled: true, banner: false, sound: 'none', events: { 'needs-you': true, failed: true, done: false, 'review-request': true, ticket: true, 'pull-request': true, job: true, disk: true, workflow: true } });
  });

  it('stores the cleanup threshold and opt-out independently, including concurrent changes', async () => {
    const store = new NotifyPrefsStore();
    const route = (method: string, body: Record<string, unknown> = {}) => notificationsRoute(['api', 'notifications', 'storage'], method, async () => body, store);
    expect(await route('GET')).toEqual({ status: 200, body: { enabled: true, thresholdGB: 20 } });
    await Promise.all([route('PUT', { enabled: false }), route('PUT', { thresholdGB: 2.5 })]);
    for (const thresholdGB of [0, -1, '20', null]) expect(await route('PUT', { thresholdGB })).toMatchObject({ status: 400 });
    expect(await route('GET')).toEqual({ status: 200, body: { enabled: false, thresholdGB: 2.5 } });
    expect(await route('PUT', { enabled: true })).toEqual({ status: 200, body: { enabled: true, thresholdGB: 2.5 } });
  });

  it('are served and stored over HTTP', async () => {
    const store = new NotifyPrefsStore();
    const route = (method: string, body: Record<string, unknown> = {}) => notificationsRoute(['api', 'notifications'], method, async () => body, store);
    expect(await route('GET')).toEqual({ status: 200, body: { prefs: DEFAULT_NOTIFY } });
    expect(await route('PUT', { banner: true })).toMatchObject({ status: 400 });
    const quiet = { banner: false, sound: 'chime', events: { 'needs-you': true, failed: true, done: false, 'review-request': true, ticket: true, 'pull-request': true, job: true } };
    // A client from before the low-disk kind leaves it out: it reads as on.
    const stored = { enabled: true, ...quiet, events: { ...quiet.events, disk: true, workflow: true } };
    expect(await route('PUT', quiet)).toEqual({ status: 200, body: { prefs: stored } });
    expect(await store.prefs()).toEqual(stored);
    expect(await notificationsRoute(['api', 'other'], 'GET', async () => ({}), store)).toBeNull();
  });
});

describe('a banner the system refused', () => {
  it('says what to do in the installed app, and that a copy run from a checkout cannot show one', () => {
    expect(bannerProblem('The operation couldn’t be completed. (UNErrorDomain error 1.)', true)).toBe('macOS is not letting Kestrel show notifications. Allow them in System Settings → Notifications → Kestrel, then send a test.');
    expect(bannerProblem('The operation couldn’t be completed. (UNErrorDomain error 1.)', false)).toContain('this copy of Kestrel is run from a checkout, which is not signed');
    expect(bannerProblem('no answer', true)).toBe('macOS did not show the notification (no answer). Check System Settings → Notifications → Kestrel.');
    expect(bannerProblem('unsupported', true)).toBe('This computer cannot show notifications; a sound still plays.');
  });
});


describe('being asked to review a pull request (0.0.23)', () => {
  const request = (key: string, more: Record<string, unknown> = {}) => ({ key, host: 'github' as const, hostName: 'github.com', repository: 'acme/shop', number: 12, title: 'Faster checkout', author: 'sam', url: 'https://github.com/acme/shop/pull/12', updatedAt: 0, projectId: null, ...more });
  const view = (keys: string[], unread: string[] = keys) => ({ requests: keys.map((key) => request(key)), unread });

  it('is one of the things "Tell me when" lists, on unless switched off, and worded as the user speaking', () => {
    expect(NOTIFY_KIND_LABEL['review-request']).toBe('I’m asked to review a pull request');
    expect(DEFAULT_NOTIFY.events['review-request']).toBe(true);
    // Settings saved before 0.0.23 have no word about it: it is on.
    expect(sanitizeNotify({ banner: true, sound: 'none', events: { 'needs-you': true, failed: true, done: true } }).events['review-request']).toBe(true);
  });

  it('tells of a request that was not waiting before, naming who asked and where it is', () => {
    const after = { requests: [request('a'), request('b', { requestedBy: 'robin', number: 40, title: 'Tidy the cart' })], unread: ['a', 'b'] };
    expect(reviewNotifyEvents(['a'], after, DEFAULT_NOTIFY)).toEqual([{ kind: 'review-request', sessionId: '', requestKey: 'b', title: 'Tidy the cart', body: 'robin asked you to review shop #40.' }]);
    expect(reviewNotifyEvents([], view(['a']), DEFAULT_NOTIFY)[0]!.body).toBe('You were asked to review shop #12.');
  });

  it('says nothing about what was already waiting when Kestrel opened', () => {
    expect(reviewNotifyEvents(null, view(['a', 'b']), DEFAULT_NOTIFY)).toEqual([]);
  });

  it('says nothing about a request already read, one still waiting from before, or with the event off', () => {
    expect(reviewNotifyEvents(['a'], view(['a', 'b'], []), DEFAULT_NOTIFY)).toEqual([]);
    expect(reviewNotifyEvents(['a', 'b'], view(['a', 'b']), DEFAULT_NOTIFY)).toEqual([]);
    const off = { ...DEFAULT_NOTIFY, events: { ...DEFAULT_NOTIFY.events, 'review-request': false } };
    expect(reviewNotifyEvents([], view(['a']), off)).toEqual([]);
  });

  it('a banner’s click goes to the request’s page, a session’s to the session', () => {
    const [event] = reviewNotifyEvents([], view(['github.com/acme/shop#12']), DEFAULT_NOTIFY);
    expect(targetOf(event!)).toBe('review:github.com/acme/shop#12');
    expect(parseTarget('review:github.com/acme/shop#12')).toEqual({ requestKey: 'github.com/acme/shop#12' });
    expect(parseTarget('s1')).toEqual({ sessionId: 's1' });
    expect(parseTarget('')).toBeNull();
  });
});

describe('told, or never told (0.0.23)', () => {
  const working = [{ id: 'a', title: 'A', state: 'running' as const, note: '' }];
  const done = [{ id: 'a', title: 'A', state: 'done' as const, note: '' }];
  const off = { ...DEFAULT_NOTIFY, enabled: false };

  it('is on unless turned off, and settings saved before it existed are on', () => {
    expect(DEFAULT_NOTIFY.enabled).toBe(true);
    expect(sanitizeNotify({ banner: true, sound: 'none', events: {} }).enabled).toBe(true);
    expect(sanitizeNotify({ enabled: false }).enabled).toBe(false);
    expect(notifyProblem({ ...DEFAULT_NOTIFY, enabled: 'no' })).toBe('enabled must be true or false.');
  });

  it('off tells the user nothing, and keeps what was ticked for when it is on again', () => {
    expect(notifies(off)).toBe(false);
    expect(notifyEvents(working, done, [], off, { focused: false, openSessionId: null })).toEqual([]);
    expect(reviewNotifyEvents([], { requests: [], unread: [] }, off)).toEqual([]);
    expect(notifyEvents(working, done, [], DEFAULT_NOTIFY, { focused: false, openSessionId: null })).toHaveLength(1);
    expect(sanitizeNotify(off).events).toEqual(DEFAULT_NOTIFY.events);
  });

  it('the two ways to tell are a notification and a sound; with neither, the page says nothing will', () => {
    expect(tellsSomehow({ banner: true, sound: 'none' })).toBe(true);
    expect(tellsSomehow({ banner: false, sound: 'ping' })).toBe(true);
    expect(tellsSomehow({ banner: false, sound: 'none' })).toBe(false);
    expect(silentReason({ ...DEFAULT_NOTIFY, banner: false })).toMatch(/Turn on desktop notifications/);
    expect(silentReason({ ...DEFAULT_NOTIFY, events: { 'needs-you': false, failed: false, done: false, 'review-request': false, ticket: false, 'pull-request': false, job: false, disk: false, workflow: false } })).toMatch(/Choose an event/);
    expect(silentReason(DEFAULT_NOTIFY)).toBeNull();
    // Turned off on purpose is not a mistake to point out.
    expect(silentReason({ ...off, banner: false })).toBeNull();
  });
});

describe('a ticket newly assigned', () => {
  const t = (ref: string, source = 'fake') => ({ key: `${source}:${ref}`, source, tracker: 'Sample tracker', ref, title: `Do ${ref}`, status: { name: 'To Do', category: 'todo' as const }, project: 'Shop', url: '', openedAt: 0, updatedAt: 0, sprint: { name: 'Sprint 24', current: true } });
  const view = (tickets: ReturnType<typeof t>[], opts: { unread?: string[]; sources?: string[]; on?: boolean } = {}) => ({
    tickets,
    unread: opts.unread ?? tickets.map((x) => x.key),
    sources: opts.sources ?? [...new Set(tickets.map((x) => x.source))],
    settings: { on: opts.on ?? true, off: [], show: 'page' as const },
  });

  it('is told once, opening the ticket’s page, when a source already asked lists a new unread ticket', () => {
    const before = ticketsBefore(view([t('A-1')]));
    const [event, ...rest] = ticketNotifyEvents(before, view([t('A-1'), t('A-2')]), DEFAULT_NOTIFY);
    expect(rest).toEqual([]);
    expect(event).toEqual({ kind: 'ticket', sessionId: '', ticketKey: 'fake:A-2', title: 'A-2: Do A-2', body: 'Assigned to you in Sample tracker, in Sprint 24.' });
    expect(parseTarget(targetOf(event!))).toEqual({ ticketKey: 'fake:A-2' });
    expect(ticketNotifyEvents(ticketsBefore(view([t('A-1'), t('A-2')])), view([t('A-1'), t('A-2')]), DEFAULT_NOTIFY)).toEqual([]);
  });

  it('is not told on the first push, when tickets or a source are first turned on, while off, for a read or dismissed ticket, or with the event off', () => {
    expect(ticketNotifyEvents(null, view([t('A-1')]), DEFAULT_NOTIFY)).toEqual([]);
    // Tickets turned on: the list fills from sources not asked before.
    expect(ticketNotifyEvents(ticketsBefore(view([])), view([t('A-1'), t('A-2')]), DEFAULT_NOTIFY)).toEqual([]);
    // A second source switched on: its tickets are not news; the first source's new one is.
    const before = ticketsBefore(view([t('A-1')]));
    expect(ticketNotifyEvents(before, view([t('A-1'), t('A-2'), t('J-1', 'jira')]), DEFAULT_NOTIFY).map((e) => e.ticketKey)).toEqual(['fake:A-2']);
    expect(ticketNotifyEvents(before, view([t('A-1'), t('A-2')], { on: false }), DEFAULT_NOTIFY)).toEqual([]);
    expect(ticketNotifyEvents(before, view([t('A-1'), t('A-2')], { unread: [] }), DEFAULT_NOTIFY)).toEqual([]);
    expect(ticketNotifyEvents(before, view([t('A-1')]), DEFAULT_NOTIFY)).toEqual([]); // a dismissed ticket is not listed
    expect(ticketNotifyEvents(before, view([t('A-1'), t('A-2')]), { ...DEFAULT_NOTIFY, events: { ...DEFAULT_NOTIFY.events, ticket: false, 'pull-request': false, job: false, disk: false, workflow: false } })).toEqual([]);
  });

  it('is on by default, and settings from before it keep it on', () => {
    expect(DEFAULT_NOTIFY.events.ticket).toBe(true);
    expect(NOTIFY_KIND_LABEL.ticket).toBe('A ticket is assigned to me');
    const older = { banner: true, sound: 'none', events: { 'needs-you': true, failed: true, done: false, 'review-request': true } };
    expect(notifyProblem(older)).toBeNull();
    expect(sanitizeNotify(older).events.ticket).toBe(true);
  });
});

describe('one rule for the window and for push (Kestrel Connect phase 6)', () => {
  const request = (key: string) => ({ key, host: 'github' as const, hostName: 'github.com', repository: 'acme/shop', number: 12, title: 'Faster checkout', author: 'sam', url: '', updatedAt: 0, projectId: null });
  const ticket = (ref: string) => ({ key: `fake:${ref}`, source: 'fake', tracker: 'Sample tracker', ref, title: `Do ${ref}`, status: { name: 'To Do', category: 'todo' as const }, project: 'Shop', url: '', openedAt: 0, updatedAt: 0 });
  const now = (sessions: S[], requests: string[], tickets: string[]) => ({
    sessions,
    links: [],
    pullRequests: new Map(),
    reviewRequests: { requests: requests.map(request), unread: requests },
    tickets: { tickets: tickets.map(ticket), unread: tickets.map((t) => `fake:${t}`), sources: ['fake'], settings: { on: true, off: [], show: 'page' as const } },
  });

  it('says nothing on the first look, then tells of each change once, sessions, requests and tickets alike', () => {
    const first = notificationsOf(NOTHING_SEEN, now([session('a', 'running')], ['r1'], ['T-1']), DEFAULT_NOTIFY, AWAY);
    expect(first.events).toEqual([]);
    const second = notificationsOf(first.seen, now([session('a', 'done')], ['r1', 'r2'], ['T-1', 'T-2']), DEFAULT_NOTIFY, AWAY);
    expect(second.events.map((e) => [e.kind, e.sessionId || e.requestKey || e.ticketKey])).toEqual([
      ['done', 'a'],
      ['review-request', 'r2'],
      ['ticket', 'fake:T-2'],
    ]);
    expect(notificationsOf(second.seen, now([session('a', 'done')], ['r1', 'r2'], ['T-1', 'T-2']), DEFAULT_NOTIFY, AWAY).events).toEqual([]);
  });

  it('tells of a run waiting at a gate, stopping and ending, each moment once, under that kind\'s setting', () => {
    const wf = (state: 'running' | 'waiting' | 'stopped' | 'ended', at: string | null, steps: number, reason: string | null = null) => ({ id: 'w1', state, at, reason, lead: 'lead', history: Array.from({ length: steps }, () => ({ stage: 'x', at: 0, outcome: 'done' as const, to: null, summary: '' })), workflow: { name: 'Fix it' } });
    const look = (seen: typeof NOTHING_SEEN, w: ReturnType<typeof wf>, prefs = DEFAULT_NOTIFY, looking = AWAY) => notificationsOf(seen, { ...now([], [], []), runs: [w] }, prefs, looking);
    const first = look(NOTHING_SEEN, wf('running', 'build', 0));
    expect(first.events).toEqual([]);
    const waiting = look(first.seen, wf('waiting', 'ship', 3));
    expect(waiting.events).toEqual([{ kind: 'needs-you', sessionId: 'lead', title: 'Fix it', body: 'Waiting at "ship" for your answer.', runId: 'w1' }]);
    expect(look(waiting.seen, wf('waiting', 'ship', 3)).events).toEqual([]);
    expect(look(waiting.seen, wf('stopped', 'qa', 5, 'It reached its limit of 4 stages.')).events.map((e) => [e.kind, e.body])).toEqual([['failed', 'Stopped: It reached its limit of 4 stages.']]);
    expect(look(waiting.seen, wf('ended', null, 6)).events.map((e) => e.kind)).toEqual(['done']);
    // The setting for that kind is off, or its lead is in front of a focused window: nothing.
    expect(look(waiting.seen, wf('ended', null, 6), { ...DEFAULT_NOTIFY, events: { ...DEFAULT_NOTIFY.events, done: false } }).events).toEqual([]);
    expect(look(waiting.seen, wf('ended', null, 6), DEFAULT_NOTIFY, { focused: true, openSessionId: 'lead' }).events).toEqual([]);
  });

  it('tells what a notify stage said in Kestrel once, even in front, under its own switch, and never the waiting of a step that is only working', () => {
    const base = { id: 'w1', state: 'running' as const, at: 'tell', reason: null, lead: 'lead', history: [], workflow: { name: 'Fix it' } };
    const told = (n: number) => ({ ...base, told: Array.from({ length: n }, (_, i) => ({ key: `k${i}`, stage: 'tell', text: `Said ${i}.`, at: i })) });
    const look = (seen: typeof NOTHING_SEEN, w: object, prefs = DEFAULT_NOTIFY, looking = AWAY) => notificationsOf(seen, { ...now([], [], []), runs: [w as never] }, prefs, looking);
    const first = look(NOTHING_SEEN, told(0));
    const one = look(first.seen, told(1), DEFAULT_NOTIFY, { focused: true, openSessionId: 'lead' });
    expect(one.events).toEqual([{ kind: 'workflow', sessionId: 'lead', title: 'Fix it', body: 'Said 0.', runId: 'w1' }]);
    expect(look(one.seen, told(1)).events).toEqual([]);
    expect(look(one.seen, told(2), { ...DEFAULT_NOTIFY, events: { ...DEFAULT_NOTIFY.events, workflow: false } }).events).toEqual([]);
    expect(look(first.seen, { ...base, state: 'waiting', wait: { line: 'Waits until 09:00.', tone: 'working' } }).events).toEqual([]);
  });

  it('names the run and its workflow on workflow news, so a push with no lead still opens its run (2026-12-17)', () => {
    const base = { id: 'w7', state: 'running' as const, at: 'tell', reason: null, lead: null, history: [], workflow: { id: 'wf1', name: 'Fix it' } };
    const told = (n: number) => ({ ...base, told: Array.from({ length: n }, (_, i) => ({ key: `k${i}`, stage: 'tell', text: `Said ${i}.`, at: i })) });
    const look = (seen: typeof NOTHING_SEEN, w: object) => notificationsOf(seen, { ...now([], [], []), runs: [w as never] }, DEFAULT_NOTIFY, AWAY);
    const first = look(NOTHING_SEEN, told(0));
    const one = look(first.seen, told(1));
    expect(one.events).toEqual([{ kind: 'workflow', sessionId: '', title: 'Fix it', body: 'Said 0.', runId: 'w7', workflowId: 'wf1' }]);
    // With no lead the window's click opens the run's page; with a lead, the lead.
    expect(targetOf(one.events[0]!)).toBe('run:wf1|w7');
    expect(parseTarget(targetOf(one.events[0]!))).toEqual({ runId: 'w7', workflowId: 'wf1' });
    expect(parseTarget(targetOf({ ...one.events[0]!, sessionId: 'lead' }))).toEqual({ sessionId: 'lead' });
    const stopped = look(one.seen, { ...told(1), state: 'stopped', reason: 'No.' });
    expect(stopped.events).toMatchObject([{ kind: 'failed', runId: 'w7', workflowId: 'wf1' }]);
  });

  it('gives a queued part that cannot start a typed target, the orchestrator\'s scope and the part, in the same words (2026-12-17)', () => {
    const notice = { key: 'orch|p1|5', sessionId: 'orch', partId: 'p1', title: 'Orchestrator', body: cannotStartText('Build it', 'No room.') };
    const look = (seen: typeof NOTHING_SEEN, list: (typeof notice)[]) => notificationsOf(seen, { ...now([], [], []), scopeProblems: list }, DEFAULT_NOTIFY, AWAY);
    const first = look(NOTHING_SEEN, []);
    const told = look(first.seen, [notice]);
    expect(told.events).toEqual([{ kind: 'failed', sessionId: 'orch', scopePartId: 'p1', title: 'Orchestrator', body: 'The queued part "Build it" cannot start: No room.' }]);
    // The window's click opens the orchestrator with its Scope of Work, without reading the words.
    expect(targetOf(told.events[0]!)).toBe('scope:orch|p1');
    expect(parseTarget(targetOf(told.events[0]!))).toEqual({ scopeOf: 'orch', partId: 'p1' });
    // The notices themselves carry the part's id (shared/scope-of-work.ts).
    const view = { scopes: [{ sessionId: 'orch', queued: [{ id: 'p1', title: 'Build it', role: 'build', brief: '', project: 'Shop', at: 1 }], problems: { p1: { reason: 'No room.', at: 5 } }, outOfScope: [], roles: {} }] };
    expect(scopeProblemNotices(view as never, () => 'Orchestrator')).toEqual([notice]);
  });

  it('tells once, with the factory\'s name and why, of what arrived and nobody took', () => {
    const missed = { key: 'f1|APP-12|expired|', factory: 'f1', factoryName: 'Shop', label: 'Ticket APP-12', at: 1, why: 'No computer it runs on took it in time: none of them answered.' };
    const look = (seen: typeof NOTHING_SEEN, list: (typeof missed)[], prefs = DEFAULT_NOTIFY) => notificationsOf(seen, { ...now([], [], []), missedArrivals: list }, prefs, AWAY);
    const first = look(NOTHING_SEEN, []);
    expect(first.events).toEqual([]);
    const told = look(first.seen, [missed]);
    expect(told.events).toEqual([{ kind: 'failed', sessionId: '', title: 'Shop', body: 'Nothing was taken for Ticket APP-12. No computer it runs on took it in time: none of them answered.' }]);
    expect(look(told.seen, [missed]).events).toEqual([]);
    expect(look(first.seen, [missed], { ...DEFAULT_NOTIFY, events: { ...DEFAULT_NOTIFY.events, failed: false } }).events).toEqual([]);
  });

  it("tells once when a factory's foreman asks and once when it declines, and never by its session's turns", () => {
    const notice = (kind: 'asked' | 'declined', key: string) => ({ key, kind, arrival: 'a1', title: 'Kestrel: the foreman asks', body: 'Which app? (Add search)', sessionId: 'foreman' });
    const look = (seen: typeof NOTHING_SEEN, list: ReturnType<typeof notice>[], sessions = [] as ReturnType<typeof session>[], looking = AWAY) => notificationsOf(seen, { ...now(sessions, [], []), foremen: list }, DEFAULT_NOTIFY, looking);
    const first = look(NOTHING_SEEN, [], [session('foreman', 'running', '', { purpose: 'foreman' })]);
    expect(first.events).toEqual([]);
    const asked = look(first.seen, [notice('asked', 'a1|asked|5')], [session('foreman', 'attention', 'Needs you · Which app?', { purpose: 'foreman' })]);
    expect(asked.events).toEqual([{ kind: 'needs-you', sessionId: 'foreman', title: 'Kestrel: the foreman asks', body: 'Which app? (Add search)' }]);
    expect(look(asked.seen, [notice('asked', 'a1|asked|5')]).events).toEqual([]);
    expect(look(asked.seen, [notice('declined', 'a1|declined')]).events.map((e) => e.kind)).toEqual(['done']);
    // In front of the user in a focused window: nothing.
    expect(look(first.seen, [notice('asked', 'a1|asked|5')], [], { focused: true, openSessionId: 'foreman' }).events).toEqual([]);
  });

  it('tells of a local missed job once and keeps scheduled session finishes quiet', () => {
    const jobRun = { job: 'job', occurrence: '11' };
    const first = notificationsOf(NOTHING_SEEN, { ...now([session('run', 'running', '', { jobRun })], [], []), jobs: [] }, DEFAULT_NOTIFY, AWAY);
    const jobs = [{
      id: 'job', head: { at: 0, by: 'one' },
      def: { name: 'Daily check', project: 'example.org/team/project', prompt: 'Check the build.', agent: 'codex' as const, model: '', timeoutMinutes: 1, needs: [], check: null },
      schedule: { every: { n: 1, unit: 'days' as const }, at: '03:00', zone: 'UTC', from: '2026-01-01' },
      on: ['one'], paused: false, nextRun: null, localFailures: ['11'],
      runs: [{ occurrence: '11', end: { outcome: 'missed' as const, summary: 'Missed.', at: 1 } }],
    }];
    const after = { ...now([session('run', 'done', '', { jobRun })], [], []), jobs };
    const second = notificationsOf(first.seen, after, DEFAULT_NOTIFY, AWAY);
    expect(second.events).toMatchObject([{ kind: 'job', title: 'Daily check', body: 'Missed.' }]);
    expect(notificationsOf(second.seen, after, DEFAULT_NOTIFY, AWAY).events).toEqual([]);

    const account = { ...after, jobs: [{ ...jobs[0]!, localFailures: [], jobEvents: [{
      key: 'job|11|expired', sessionId: '', body: 'Daily check did not run.',
    }] }] };
    const verdict = notificationsOf(second.seen, account, DEFAULT_NOTIFY, AWAY);
    expect(verdict.events).toMatchObject([{ kind: 'job', body: 'Daily check did not run.' }]);
    expect(notificationsOf(verdict.seen, account, DEFAULT_NOTIFY, AWAY).events).toEqual([]);

  });

  it('keeps what is seen while everything is off, so turning it on brings no backlog', () => {
    const off = { ...DEFAULT_NOTIFY, enabled: false };
    const first = notificationsOf(NOTHING_SEEN, now([session('a', 'running')], [], []), off, AWAY);
    const second = notificationsOf(first.seen, now([session('a', 'done')], ['r1'], []), off, AWAY);
    expect(second.events).toEqual([]);
    expect(notificationsOf(second.seen, now([session('a', 'done')], ['r1'], []), DEFAULT_NOTIFY, AWAY).events).toEqual([]);
  });

  it("tells of another computer's request for set-up values at once, even on the first look and with everything off, and once (onboarding.md 19.7)", () => {
    const off = { ...DEFAULT_NOTIFY, enabled: false, banner: false };
    const asking = { id: 'q1', from: { id: 'mini', name: 'Mac mini' }, step: 'MCP server home-assistant', names: ['A', 'B'] };
    const first = notificationsOf(NOTHING_SEEN, { ...now([], [], []), setupRequests: [asking] }, off, AWAY);
    expect(first.events).toEqual([{ kind: 'setup-values', sessionId: '', setupRequestId: 'q1', title: 'Mac mini asks for values from this computer', body: '2 values for MCP server home-assistant. Allow or Deny within 2 minutes.' }]);
    expect(deskOnlyEvent(first.events[0]!)).toBe(true);
    expect(notificationsOf(first.seen, { ...now([], [], []), setupRequests: [asking] }, off, AWAY).events).toEqual([]);
    expect(parseTarget(targetOf(first.events[0]!))).toEqual({ setupRequestId: 'q1' });
  });

  it('never makes one where no requests are handed in, as the push sender hands none', () => {
    const first = notificationsOf(NOTHING_SEEN, now([], [], []), DEFAULT_NOTIFY, AWAY);
    expect(notificationsOf(first.seen, now([], [], []), DEFAULT_NOTIFY, AWAY).events.some((e) => e.kind === 'setup-values')).toBe(false);
  });
});

describe('a worker node that could not push a session’s branch (worker-nodes.md 9.3)', () => {
  const none = { sessions: [], links: [], pullRequests: new Map(), reviewRequests: { requests: [], unread: [] }, tickets: { tickets: [], unread: [], sources: [], settings: { on: false, off: [], show: 'page' as const } } };
  const refused = { sessionId: 'a', title: 'Fix login', key: 'a\n100', text: 'Could not push `kestrel/x` to `origin`: fatal: Could not read from remote repository.' };

  it('is told once, as a session that failed, even on the first look: a node keeps none across a restart', () => {
    const first = notificationsOf(NOTHING_SEEN, { ...none, pushFailures: [refused] }, DEFAULT_NOTIFY, AWAY);
    expect(first.events).toEqual([{ kind: 'failed', sessionId: 'a', title: 'Fix login', body: refused.text }]);
    expect(notificationsOf(first.seen, { ...none, pushFailures: [refused] }, DEFAULT_NOTIFY, AWAY).events).toEqual([]);
    const again = { ...refused, key: 'a\n200' };
    expect(notificationsOf(first.seen, { ...none, pushFailures: [again] }, DEFAULT_NOTIFY, AWAY).events).toHaveLength(1);
  });

  it('follows the settings for a failed session, and is never made where none are handed in (the window hands none)', () => {
    const off = { ...DEFAULT_NOTIFY, events: { ...DEFAULT_NOTIFY.events, failed: false } };
    expect(notificationsOf(NOTHING_SEEN, { ...none, pushFailures: [refused] }, off, AWAY).events).toEqual([]);
    expect(notificationsOf(NOTHING_SEEN, none, DEFAULT_NOTIFY, AWAY).seen.pushFailures).toBeNull();
  });
});

describe('an archive the session’s computer set back (issue 123)', () => {
  const none = { sessions: [], links: [], pullRequests: new Map(), reviewRequests: { requests: [], unread: [] }, tickets: { tickets: [], unread: [], sources: [], settings: { on: false, off: [], show: 'page' as const } } };
  const refused = { reason: 'A session under it is still working.', by: 'Mac mini', at: 100 };
  type R = S & { archiveRefused?: typeof refused };
  const refusedOne = (id: string, archiveRefused: typeof refused, extra: Partial<S> = {}): R => ({ ...session(id, 'done', '', extra), archiveRefused });
  const plain = session('a', 'done');
  const back = refusedOne('a', refused);
  const look = (seen: typeof NOTHING_SEEN, sessions: R[], prefs = DEFAULT_NOTIFY, looking = AWAY) => notificationsOf(seen, { ...none, sessions }, prefs, looking);

  it('is told once, as a session that failed, when it arrives; not on the first look, and not again', () => {
    expect(look(NOTHING_SEEN, [back]).events).toEqual([]);
    const before = look(NOTHING_SEEN, [plain]).seen;
    const arrived = look(before, [back]);
    expect(arrived.events).toEqual([{ kind: 'failed', sessionId: 'a', title: archiveRefusedTitle('Session a'), body: archiveRefusedBody(refused.reason, 'Mac mini') }]);
    expect(look(arrived.seen, [back]).events).toEqual([]);
    // A later set-back of the same session is news again.
    expect(look(arrived.seen, [refusedOne('a', { ...refused, at: 200 })]).events).toHaveLength(1);
  });

  it('not once the user overrode it, with the setting for a failed session off, for a sidebar, or for the session in front of a focused window', () => {
    const before = look(NOTHING_SEEN, [plain]).seen;
    expect(look(before, [plain]).events).toEqual([]);
    expect(look(before, [back], { ...DEFAULT_NOTIFY, events: { ...DEFAULT_NOTIFY.events, failed: false } }).events).toEqual([]);
    expect(look(before, [refusedOne('a', refused, { aside: { sessionId: 'p', at: 'm1' } as S['aside'] })]).events).toEqual([]);
    expect(look(before, [back], DEFAULT_NOTIFY, { focused: true, openSessionId: 'a' }).events).toEqual([]);
    expect(look(before, [back], DEFAULT_NOTIFY, { focused: true, openSessionId: 'b' }).events).toHaveLength(1);
    // Seen whatever the settings said: turning the event on later brings no backlog.
    const off = look(before, [back], { ...DEFAULT_NOTIFY, enabled: false });
    expect(look(off.seen, [back]).events).toEqual([]);
  });
});

describe('a device asking to join the account (issue 72)', () => {
  const none = { sessions: [], links: [], pullRequests: new Map(), reviewRequests: { requests: [], unread: [] }, tickets: { tickets: [], unread: [], sources: [], settings: { on: false, off: [], show: 'page' as const } } };
  const node = { id: 'j1', name: 'kestrel-node01', kind: 'node' as const, state: 'waiting' as const };
  const FRONT: Looking = { focused: true, openSessionId: 'a' };

  it('is told when the window is not in front, even on the first look and with everything off, and once', () => {
    const off = { ...DEFAULT_NOTIFY, enabled: false, banner: false };
    const first = notificationsOf(NOTHING_SEEN, { ...none, joinRequests: [node] }, off, AWAY);
    expect(first.events).toEqual([{ kind: 'join-request', sessionId: '', joinRequestId: 'j1', title: 'kestrel-node01, a worker node, wants to join your account', body: 'Let it in only if you are setting it up now. Open Kestrel to type the code it shows.' }]);
    expect(deskOnlyEvent(first.events[0]!)).toBe(true);
    expect(parseTarget(targetOf(first.events[0]!))).toEqual({ joinRequestId: 'j1' });
    expect(notificationsOf(first.seen, { ...none, joinRequests: [node] }, off, AWAY).events).toEqual([]);
  });

  it('is not told while the window is in front, where its card is drawn over the page, and not later either', () => {
    const first = notificationsOf(NOTHING_SEEN, { ...none, joinRequests: [node] }, DEFAULT_NOTIFY, FRONT);
    expect(first.events).toEqual([]);
    expect(notificationsOf(first.seen, { ...none, joinRequests: [node] }, DEFAULT_NOTIFY, AWAY).events).toEqual([]);
  });

  it('only a request still waiting is news: one opened, being let in or finished is not', () => {
    for (const state of ['opening', 'typing', 'letting-in', 'showing', 'done'] as const) {
      expect(notificationsOf(NOTHING_SEEN, { ...none, joinRequests: [{ ...node, state }] }, DEFAULT_NOTIFY, AWAY).events).toEqual([]);
    }
  });

  it('a phone or computer is named without a kind; a new request after the first is told too', () => {
    const first = notificationsOf(NOTHING_SEEN, { ...none, joinRequests: [node] }, DEFAULT_NOTIFY, AWAY);
    const phone = { id: 'j2', name: 'Pocket', kind: 'phone' as const, state: 'waiting' as const };
    const second = notificationsOf(first.seen, { ...none, joinRequests: [node, phone] }, DEFAULT_NOTIFY, AWAY);
    expect(second.events.map((e) => e.title)).toEqual(['Pocket wants to join your account']);
  });

  it('never makes one where no requests are handed in, as the push sender hands none (the service pushes a request to join to every phone itself)', () => {
    const first = notificationsOf(NOTHING_SEEN, none, DEFAULT_NOTIFY, AWAY);
    expect(first.events).toEqual([]);
    expect(first.seen.joinRequests).toBeNull();
  });
});

describe('a verify report with a failure (Factories, design section 5)', () => {
  it('tells the user, even of a delegated part, and not of one that passed', () => {
    const links = [{ childId: 'v', kind: 'delegate' as const }];
    expect(told([session('v', 'running')], [session('v', 'done', 'Verification: 1 of 3 claims tried failed')], { links })).toEqual([['needs-you', 'v', 'Verification: 1 of 3 claims tried failed']]);
    expect(told([session('v', 'running')], [session('v', 'done', 'Finished · waiting for your next message')], { links })).toEqual([]);
  });
});

describe('a low disk (worker-nodes.md 17.4)', () => {
  const look = { focused: false, openSessionId: null };
  const empty = { sessions: [], links: [], pullRequests: new Map(), reviewRequests: { requests: [], unread: [] }, tickets: { tickets: [], unread: [], sources: [], settings: { on: false, off: [], show: 'page' as const } } };
  const notice = (key: string, level: 'warn' | 'urgent' = 'urgent') => ({ key, machine: 'Worker node 1', level, freeBytes: 4.2 * 1024 ** 3, cleanup: 'Kestrel removed 2 worktrees whose work is safe elsewhere.' });

  it('is told once per rise, even on the first look, naming the computer and what the clean-up did', () => {
    const first = notificationsOf(NOTHING_SEEN, { ...empty, disk: [notice('1')] }, DEFAULT_NOTIFY, look);
    expect(first.events).toEqual([{ kind: 'disk', sessionId: '', title: 'Worker node 1: disk low', body: 'Disk low: 4.2 GB free. Kestrel removed 2 worktrees whose work is safe elsewhere.' }]);
    expect(notificationsOf(first.seen, { ...empty, disk: [notice('1')] }, DEFAULT_NOTIFY, look).events).toEqual([]);
    expect(notificationsOf(first.seen, { ...empty, disk: [notice('2')] }, DEFAULT_NOTIFY, look).events).toHaveLength(1);
  });

  it('follows its setting', () => {
    const off = { ...DEFAULT_NOTIFY, events: { ...DEFAULT_NOTIFY.events, disk: false } };
    expect(notificationsOf(NOTHING_SEEN, { ...empty, disk: [notice('1')] }, off, look).events).toEqual([]);
  });
});
