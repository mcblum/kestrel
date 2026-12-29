// The menu every post of Kestrel Feed has (ui/src/feed/postMenu.tsx): what each kind offers, that Hide answers and reads
// nothing, that Dismiss is the card's own cancel, and what the page says of what is hidden. The marks themselves are
// navigation's (feed-hidden.test.ts there).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { act } from 'react';
import { DESIGN_ANSWER } from '@kestrel/agent-contract/reviews';
import { SEEN_BATCH } from '@kestrel/conversation';
import type { MenuItem, SessionView } from '@kestrel/agent-contract/core';
import { feedOf, hideMarks, keepMark, type FeedPost } from '@kestrel/navigation';
import { design, ENDED, ending, gate, holder, holds, reviewed, round, TITLE } from './feed-cards.ts';
import { asked, FakeSocket, MIN, now, permission, said, session, settle, thin, waiting, withFeed, type Asked, type Feed } from './feed-dom.ts';

const next = session('next', 'Signs', { openCards: { next: 'n1' }, updatedAt: now - 20 * MIN });
const nextSaid = said('n1', { next: { recap: 'Contrast is up.', ask: 'Release tonight?', replies: ['Release', 'Wait'] } });
const failed = session('fail', 'Reconcile', { state: 'attention', note: 'Failed · No export found', updatedAt: now - 25 * MIN });
const failedSaid = said('e', { notice: 'error', text: 'No export found' });
const words = session('words', 'Rename it', { state: 'attention', note: 'Needs you · Which name?', updatedAt: now - 5 * MIN });
const second = session('second', 'Sort the shelves', { updatedAt: now - 9 * MIN });
const thinSaid = said('t', { text: 'Done.' });

type Menu = { items: MenuItem[]; onPick: (item: MenuItem) => void };
async function openMenu(feed: Feed, title: string, how: 'button' | 'right-click' = 'button'): Promise<{ labels: string[]; pick: (label: string) => Promise<void> }> {
  const { contextMenu } = await feed.load('/src/menuState.ts');
  const post = feed.post(title)!;
  assert.ok(post, `a post "${title}"`);
  await act(async () => {
    if (how === 'right-click') return void post.querySelector('.feed-card')!.dispatchEvent(Object.assign(new window.Event('contextmenu', { bubbles: true, cancelable: true }), { clientX: 5, clientY: 5 }));
    const button = post.querySelector<HTMLElement>('.feed-tools [aria-haspopup]')!;
    button.focus();
    button.click();
  });
  const menu = contextMenu.current() as Menu;
  assert.ok(menu, 'the menu opened');
  await act(async () => { if (how === 'button') contextMenu.close(); });
  return {
    labels: menu.items.map((i) => i.label),
    // As ContextMenu does: the menu closes, the focus goes back to its button, and the pick is run.
    pick: async (label) => {
      const item = menu.items.find((i) => i.label === label);
      assert.ok(item, `"${label}" among ${menu.items.map((i) => i.label).join(', ')}`);
      await act(async () => { contextMenu.close(); menu.onPick(item); });
      await settle();
    },
  };
}
const pressHide = async (feed: Feed, title: string) => {
  // As a browser does: a press takes the focus first.
  feed.post(title)!.querySelector<HTMLElement>('[data-feed-command="hide"]')!.focus();
  await feed.press(title, 'Hide');
};
/** Hide and Show are the button's own half; everything else is in its menu. */
const pick = async (feed: Feed, title: string, label: string) => (label === 'Hide' ? pressHide(feed, title) : (await openMenu(feed, title)).pick(label));
/** The server as it is: it takes marks and says what is hidden. */
const taking = ({ path, body }: Asked) => (path === '/api/feed/hidden' ? { body: { hidden: Object.fromEntries(body.marks.map((m: { id: string; rev: string }) => [m.id, m.rev])) } } : { body: { ok: true } });
const press = async (label: string) => {
  const button = [...document.querySelectorAll<HTMLElement>('.feed-page button')].find((b) => b.textContent === label);
  assert.ok(button, `"${label}" on the page`);
  await act(async () => { button.click(); });
  await settle();
};
const pushHidden = async (hidden: Record<string, string>) => { await act(() => FakeSocket.last!.onmessage!({ data: JSON.stringify({ type: 'feed-hidden', hidden }) })); await settle(); };
const marksOf = (s: SessionView) => {
  const f = feedOf({ sessions: [s], seen: {}, attention: new Map(), links: [], workstreams: [] });
  return Object.fromEntries([...f.waiting, ...f.results].flatMap((p: FeedPost) => hideMarks(p)).map((m) => [m.id, m.rev]));
};
const live = (): number => [...document.querySelectorAll('.feed-post:not([hidden]) > .feed-card:not(.feed-handled)')].length;

const undo = async (feed: Feed) => {
  const { toasts } = await feed.load('/src/toasts.ts');
  await act(async () => { assert.ok(toasts.undoLatest(), 'something to undo'); });
  await settle();
};
const has = (feed: Feed, title: string) => feed.post(title) !== undefined;
const ASK = 'Clear the staging table?';
const RESULT = 'Tidy the folder';

test('every kind of post has the same items in the same order; Dismiss only where its card has a cancel, in its words', async () => {
  const base = ['Mark as read', 'Open session', 'Copy session ID'];
  await withFeed(async (feed) => {
    Object.assign(feed.conversations, { ask: [asked, permission('c1')], next: [asked, nextSaid], fail: [asked, failedSaid], thin: [asked, thinSaid], words: [asked, said('w', { text: 'Which name?' })] });
    const check = async (title: string, labels: string[]) => {
      assert.deepEqual([...feed.post(title)!.querySelectorAll('.feed-tools button')].map((b) => b.textContent || b.getAttribute('aria-haspopup')), ['Hide', 'menu'], title);
      const end = labels[base.length];
      const footer = [...feed.post(title)!.querySelectorAll('.interaction-card-body button, .interaction-card-footer button')].map((b) => b.textContent!);
      assert.deepEqual(footer.filter((text) => /^(Cancel|Dismiss)/.test(text)), end ? [end] : [], `${title}: its cancel once in the footer too`);
      assert.deepEqual((await openMenu(feed, title)).labels, labels, title);
      assert.deepEqual((await openMenu(feed, title, 'right-click')).labels, labels, `${title}, right-click`);
    };
    await feed.push([waiting('c1'), next, failed, thin, words]);
    await check(ASK, [...base, 'Cancel request']);
    await check('Release tonight?', [...base, 'Dismiss next step']);
    for (const title of ['No export found', 'Rename it', RESULT]) await check(title, base);
    feed.conversations.lead = holds(design('d1'));
    await feed.push([holder(design('d1')), thin]);
    await check(TITLE, [...base, 'Cancel design review']);
    const { actions } = await feed.load('/src/store.ts');
    feed.conversations.lead = holds(gate);
    await act(async () => { actions.loadDetail('lead', true, true); });
    await feed.push([holder(gate), thin]);
    await check('Publish the notice?', [...base, 'Cancel and pause run']);
    feed.conversations.lead = [asked, said('r1', { roundFindings: round }), ending];
    await act(async () => { actions.loadDetail('lead', true, true); });
    await feed.push([reviewed, thin]);
    await check(ENDED, [...base, 'Cancel review']);
    assert.deepEqual(feed.asked, [], 'opening a menu does nothing');
  });
});

test('hiding asks for nothing but the hiding, shows at the press, and Undo shows the post again', async () => {
  await withFeed(async (feed) => {
    Object.assign(feed.conversations, { ask: [asked, permission('c1')], thin: [asked, thinSaid] });
    await feed.push([waiting('c1'), thin]);
    let release = () => {};
    feed.server.answer = (a) => new Promise((resolve) => { release = () => resolve(taking(a)); });
    await pick(feed, ASK, 'Hide');
    assert.ok(!has(feed, ASK), 'gone before the server answered');
    assert.deepEqual(feed.toasts(), ['Clean up hidden. Still waiting. [Undo]']);
    assert.equal(document.querySelector('.feed-counts')!.textContent, '1 new result');
    await act(async () => release());
    await settle();
    assert.ok(!has(feed, ASK));
    feed.server.answer = taking;
    await undo(feed);
    assert.ok(has(feed, ASK));
    assert.deepEqual(feed.asked.map((a) => [a.path, a.body.hidden]), [['/api/feed/hidden', true], ['/api/feed/hidden', false]], 'no answer, cancel or read');
    // A result the same: it is not read by being hidden.
    await pick(feed, RESULT, 'Hide');
    assert.ok(!has(feed, RESULT));
    assert.deepEqual([...new Set(feed.asked.map((a) => a.path))], ['/api/feed/hidden']);
  });
});

test('a hide that was refused brings the post back, says why and leaves no Undo', async () => {
  await withFeed(async (feed) => {
    feed.conversations.ask = [asked, permission('c1')];
    await feed.push([waiting('c1'), thin]);
    feed.server.answer = () => ({ status: 409, body: { error: 'Too many posts are hidden.' } });
    await pick(feed, ASK, 'Hide');
    assert.ok(has(feed, ASK));
    const { appStore } = await feed.load('/src/store.ts');
    assert.equal(appStore.get().error, 'Too many posts are hidden.');
    const { toasts } = await feed.load('/src/toasts.ts');
    assert.equal(toasts.undoLatest(), false);
    assert.equal(feed.post(ASK)!.querySelector('[role=alert]')!.textContent, 'Too many posts are hidden.');
  });
});

test('hidden on another computer it leaves here too, and it is back for something new, never for the same', async () => {
  await withFeed(async (feed) => {
    feed.conversations.ask = [asked, permission('c1')];
    await feed.push([waiting('c1'), thin]);
    await pushHidden(marksOf(waiting('c1')));
    assert.ok(!has(feed, ASK));
    await feed.push([{ ...waiting('c1'), title: 'Renamed', updatedAt: now }, thin]);
    assert.ok(!has(feed, ASK), 'the same request');
    feed.conversations.ask = [asked, permission('c2')];
    await feed.push([{ ...waiting('c2'), updatedAt: now }, thin]);
    assert.ok(has(feed, ASK), 'a new one');
    await pushHidden({});
    assert.deepEqual(feed.asked, []);
  });
});

test('caught up, the page says what is hidden, shows it in place, and Show brings it back', async () => {
  await withFeed(async (feed) => {
    Object.assign(feed.conversations, { ask: [asked, permission('c1')], next: [asked, nextSaid], thin: [asked, thinSaid] });
    await feed.push([waiting('c1'), next, thin]);
    feed.server.answer = taking;
    await pick(feed, ASK, 'Hide');
    await pick(feed, 'Release tonight?', 'Hide');
    assert.match(feed.text(), /End of the feed.*2 hidden posts/);
    await pick(feed, RESULT, 'Hide');
    assert.match(feed.text(), /You’re caught up2 hidden posts are still waiting\. 1 hidden result is not read\./);
    assert.ok(!feed.text().includes('Nothing is waiting'));
    assert.equal(live(), 0);
    await press('Show hidden posts');
    assert.equal(live(), 3);
    // Shown in place it is still hidden, and can be answered there.
    assert.deepEqual((await openMenu(feed, ASK)).labels, ['Mark as read', 'Open session', 'Copy session ID', 'Cancel request']);
    await feed.press(ASK, 'Show');
    assert.equal(document.querySelector('.feed-counts')!.textContent, '1 waiting for you');
    assert.ok(has(feed, ASK));
    assert.ok(feed.asked.every((a) => a.path === '/api/feed/hidden'));
  });
});

test('Mark as read takes the new mark off a post that waits and leaves it there; refused, the mark is as it was', async () => {
  await withFeed(async (feed) => {
    Object.assign(feed.conversations, { ask: [asked, permission('c1')], next: [asked, nextSaid], thin: [asked, thinSaid] });
    await feed.push([waiting('c1'), next, thin]);
    const dot = (title: string) => feed.post(title)!.querySelector('.feed-meta [aria-label="New"]');
    assert.ok(dot(ASK));
    let release = () => {};
    feed.server.answer = () => new Promise((resolve) => { release = () => resolve({ body: { ok: true } }); });
    await pick(feed, ASK, 'Mark as read');
    assert.equal(dot(ASK), null, 'at the press');
    await feed.seen(['ask']);
    await act(async () => release());
    await settle();
    assert.equal(dot(ASK), null);
    assert.ok(feed.post(ASK)!.textContent!.includes('Allow once'), 'still there to answer');
    assert.deepEqual((await openMenu(feed, ASK)).labels, ['Mark as unread', 'Open session', 'Copy session ID', 'Cancel request']);
    feed.server.answer = () => ({ status: 500, body: { error: 'Not now.' } });
    await pick(feed, ASK, 'Mark as unread');
    assert.equal(dot(ASK), null, 'refused: as it was');
    feed.server.answer = taking;
    await pick(feed, 'Release tonight?', 'Mark as read');
    await feed.seen(['ask', 'next']);
    assert.equal(dot('Release tonight?'), null);
    assert.ok(feed.post('Release tonight?')!.textContent!.includes('Wait'), 'a next step too');
    await pick(feed, 'Release tonight?', 'Mark as unread');
    await feed.seen(['ask']);
    assert.ok(dot('Release tonight?'));
    assert.deepEqual(feed.toasts(), [], 'the menu takes it back');
    assert.deepEqual(feed.asked.map((a) => a.body), [{ sessionIds: ['ask'] }, { sessionIds: ['ask'], unread: true }, { marks: [keepMark('next', 'n1')], hidden: true }, { sessionIds: ['next'] }, { sessionIds: ['next'], unread: true }]);
  });
});

test('the end marks every shown result as read, and Undo gives exactly those back', async () => {
  await withFeed(async (feed) => {
    Object.assign(feed.conversations, { ask: [asked, permission('c1')], thin: [asked, thinSaid], second: [asked, said('s', { text: 'Sorted.' })], third: [asked, said('q', { text: 'Third.' })] });
    const third = session('third', 'Third job', { updatedAt: now - 8 * MIN });
    await feed.push([waiting('c1'), thin, second, third]);
    feed.server.answer = taking;
    await pick(feed, 'Third job', 'Hide');
    await press('Mark 2 results as read');
    assert.deepEqual(feed.toasts().at(-1), '2 results marked as read [Undo]');
    assert.deepEqual(new Set(feed.asked.at(-1)!.body.sessionIds), new Set(['thin', 'second']), 'not the hidden one, nor what waits');
    assert.equal(live(), 1, 'only the permission is left');
    await feed.seen(['thin', 'second']);
    await undo(feed);
    assert.deepEqual([feed.asked.at(-1)!.body.unread, feed.asked.at(-1)!.body.sessionIds.length], [true, 2]);
    await feed.seen([]);
    assert.equal(live(), 3);
    feed.server.answer = () => ({ status: 500, body: { error: 'Not now.' } });
    await press('Mark 2 results as read');
    assert.equal(live(), 3, 'refused: all back');
    assert.ok(!feed.toasts().some((t) => t.includes('marked as read')), 'and nothing says they were read');
  });
});

test('results refused part of the way keeps what was read, brings the rest back, and Undo gives back what was read', async () => {
  await withFeed(async (feed) => {
    // One more than a request takes, oldest first, so the last one is alone in the second request.
    const many = Array.from({ length: SEEN_BATCH + 1 }, (_, i) => session(`r${i}`, `Job ${i}.`, { updatedAt: now - (SEEN_BATCH + 1 - i) * 1000 }));
    await feed.push(many);
    let calls = 0;
    feed.server.answer = (call) => (++calls === 2 ? { status: 500, body: { error: 'Not now.' } } : taking(call));
    await press(`Mark ${many.length} results as read`);
    assert.equal(document.querySelectorAll('.feed-post').length <= 11, true, 'those of pages not drawn as well');
    const read = feed.asked[0]!.body.sessionIds as string[];
    assert.deepEqual(feed.asked.map((a) => a.body.sessionIds.length), [SEEN_BATCH, 1]);
    await feed.seen(read);
    assert.equal(live(), 1, 'only the one that was not read is back');
    assert.match(document.querySelector('.feed-counts')!.textContent!, /1 new result/);
    assert.deepEqual(feed.toasts(), [`${read.length} sessions marked as read [Undo]`]);
    await undo(feed);
    assert.deepEqual(feed.asked.at(-1)!.body, { sessionIds: read, unread: true }, 'exactly those that were read');
    await feed.seen([]);
    assert.match(document.querySelector('.feed-counts')!.textContent!, new RegExp(`${SEEN_BATCH + 1} new results`));
  });
});

test('Dismiss in the menu is the card’s own cancel, for each card that has one', async () => {
  const cancel = async (held: { id: string; messages: ReturnType<typeof holds>; row: SessionView }, title: string, label: string) => {
    let sent: Asked[] = [];
    await withFeed(async (feed) => {
      feed.conversations[held.id] = held.messages;
      await feed.push([held.row, thin]);
      feed.server.answer = ({ path }) => (path.includes('/suggestions/') ? { body: { suggestion: { id: 'x', state: 'dismissed' } } } : path === '/api/seen' ? { body: { ok: true } } : { body: {} });
      await pick(feed, title, label);
      assert.ok(!has(feed, title), title);
      assert.ok(!/handled/i.test(feed.text()), `${title}: a cancel handles nothing`);
      assert.ok(feed.toasts().length === 1 && !feed.toasts()[0]!.includes('Undo'), `${title}: said once, without Undo`);
      sent = [...feed.asked];
    });
    assert.ok(sent.every((a) => a.path !== '/api/feed/hidden'), 'never a hide');
    return sent;
  };
  const lead = (messages: ReturnType<typeof holds>, row: SessionView) => ({ id: 'lead', messages, row });
  const request = await cancel({ id: 'ask', messages: [asked, permission('c1')], row: waiting('c1') }, ASK, 'Cancel request');
  assert.deepEqual([request[0]!.path, request[0]!.body.requestId, request[0]!.body.cancelled], ['/api/sessions/ask/answer', 'c1', true]);
  const step = await cancel({ id: 'next', messages: [asked, nextSaid], row: next }, 'Release tonight?', 'Dismiss next step');
  assert.deepEqual(step.map((a) => a.path), ['/api/sessions/next/answer', '/api/seen']);
  const drawn = await cancel(lead(holds(design('d1')), holder(design('d1'))), TITLE, 'Cancel design review');
  assert.deepEqual([drawn[0]!.path, drawn[0]!.body.button], ['/api/sessions/lead/suggestions/d1/answer', DESIGN_ANSWER.cancel]);
  const run = await cancel(lead(holds(gate), holder(gate)), 'Publish the notice?', 'Cancel and pause run');
  assert.match(run[0]!.path, /^\/api\/sessions\/lead\/suggestions\/g1\//);
  const findings = await cancel(lead([asked, said('r1', { roundFindings: round }), ending], reviewed), ENDED, 'Cancel review');
  assert.deepEqual([findings[0]!.path, findings[0]!.body.action], ['/api/sessions/lead/review-end', 'cancel']);
});

/** linkedom moves no focus: enough of a browser's rule for it, with a removed element giving it back to the page. */
function withFocus(): void {
  let on: Element | null = null;
  window.HTMLElement.prototype.focus = function (this: HTMLElement) {
    if (!this.isConnected) return;
    on = this;
    this.dispatchEvent(new window.Event('focusin', { bubbles: true }));
  };
  Object.defineProperty(document, 'activeElement', { configurable: true, get: () => (on?.isConnected ? on : document.body) });
}

/** The order these tests name the next post by. */
const oldestFirst = async (feed: Feed) => {
  const { saveFeedOrder } = await feed.load('/src/feed/feedMemory.ts');
  await act(async () => saveFeedOrder('oldest'));
};

test('the focus goes to the next post when one leaves, to the one before from the last, and to the end from the only one', async () => {
  await withFeed(async (feed) => {
    withFocus();
    Object.assign(feed.conversations, { ask: [asked, permission('c1')], next: [asked, nextSaid], thin: [asked, thinSaid] });
    await oldestFirst(feed);
    await feed.push([waiting('c1'), next, thin]);
    feed.server.answer = taking;
    const at = () => document.activeElement!.closest('[data-post]')?.textContent ?? document.activeElement!.className;
    await pick(feed, ASK, 'Hide');
    assert.ok(at().includes('Release tonight?'), at());
    await pick(feed, RESULT, 'Hide');
    assert.ok(at().includes('Release tonight?'), 'the last one: back to the one before');
    await pick(feed, 'Release tonight?', 'Hide');
    assert.equal(at(), 'feed-caught-up');
    await press('Show hidden posts');
    // Focus the user has taken outside the page since is left alone when the post goes.
    const outside = document.body.appendChild(document.createElement('button'));
    await act(async () => { feed.post(RESULT)!.querySelector<HTMLElement>('.feed-card')!.focus(); outside.focus(); });
    await feed.push([waiting('c1'), next]);
    assert.ok(!has(feed, RESULT));
    assert.equal(document.activeElement, outside);
  });
});

test('Hide and Mark as read can be pressed again on the next post, never a decision, and Undo gives the focus to the post it brings back', async () => {
  await withFeed(async (feed) => {
    withFocus();
    Object.assign(feed.conversations, { ask: [asked, permission('c1')], next: [asked, nextSaid], thin: [asked, thinSaid], second: [asked, said('s', { text: 'Sorted.' })] });
    await oldestFirst(feed);
    await feed.push([waiting('c1'), next, thin, second]);
    feed.server.answer = taking;
    const command = (title: string, name: string) => feed.post(title)!.querySelector<HTMLElement>(`[data-feed-command="${name}"]`)!;
    const press = async (title: string, name: string) => {
      await act(async () => { command(title, name).focus(); command(title, name).click(); });
      await settle();
    };
    await press(ASK, 'hide');
    assert.equal(document.activeElement, command('Release tonight?', 'hide'));
    await undo(feed);
    assert.equal(document.activeElement, feed.post(ASK)!.querySelector('.feed-card'), 'the card, wherever the focus was');
    await press(RESULT, 'read');
    assert.equal(document.activeElement, command('Sort the shelves', 'read'));
    await press(ASK, 'read');
    assert.equal(document.activeElement, feed.post(ASK)!.querySelector('.feed-card'), 'it stays: its card keeps the focus');
    await act(async () => { const cancel = [...feed.post(ASK)!.querySelectorAll<HTMLElement>('button')].find((b) => b.textContent === 'Cancel request')!; cancel.focus(); cancel.click(); });
    await settle();
    assert.equal(document.activeElement, feed.post('Release tonight?')!.querySelector('.feed-card'));
  });
});

test('the focus goes to the end when the results are marked as read there, and to the first one an Undo brings back, though the server says so before it answers', async () => {
  await withFeed(async (feed) => {
    withFocus();
    Object.assign(feed.conversations, { ask: [asked, permission('c1')], thin: [asked, thinSaid], second: [asked, said('s', { text: 'Sorted.' })] });
    await feed.push([waiting('c1'), thin, second]);
    feed.server.answer = taking;
    const first = [...document.querySelectorAll('.feed-post:not([hidden])')][1]!.getAttribute('data-post');
    const button = [...document.querySelectorAll<HTMLElement>('.feed-end button')].find((b) => b.textContent === 'Mark 2 results as read')!;
    await act(async () => { button.focus(); button.click(); });
    await settle();
    await feed.seen(['thin', 'second']);
    assert.equal(document.activeElement!.className, 'feed-end');
    feed.server.answer = async (call) => { await feed.seen([]); return taking(call); };
    await undo(feed);
    assert.equal(live(), 3);
    assert.equal(document.activeElement!.className.includes('feed-card'), true, document.activeElement!.className);
    assert.equal(document.activeElement!.closest('[data-post]')!.getAttribute('data-post'), first);
  });
});
