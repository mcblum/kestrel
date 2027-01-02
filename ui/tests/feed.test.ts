// Kestrel Feed (ui/src/feed): the posts drawn from the real store, answered through its real actions against a server
// that is a function here. What waits and what finished is navigation's (feed.test.ts there); this is what a press does,
// what a refusal leaves, and what the page says when the news comes from somewhere else.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { act, createElement as h } from 'react';
import { keepMark, withMarks } from '@kestrel/navigation';
import type { ChatMessage, SessionView, WorkspaceState } from '@kestrel/agent-contract/core';
import { asked, MIN, now, permission, said, session, settle, thin, waiting, withFeed, type Feed, type Reply } from './feed-dom.ts';

const next = session('next', 'Signs', { openCards: { next: 'n1' }, updatedAt: now - 20 * MIN });
const nextSaid = said('n1', { next: { recap: 'Contrast is up. Two displays were not tried.', ask: 'Release tonight?', replies: ['Release', 'Wait'] } });
const failed = session('fail', 'Reconcile', { state: 'attention', note: 'Failed · No export found', updatedAt: now - 25 * MIN });

test('what waits comes first, then results, the newest of each on top until the order is turned; running work is a count', async () => {
  await withFeed(async (feed) => {
    Object.assign(feed.conversations, { ask: [asked, permission('c1')], next: [asked, nextSaid], fail: [asked, said('e', { notice: 'error', text: 'No export found' })], thin: [asked, said('t', { text: 'Done.' })] });
    await feed.push([thin, next, failed, waiting('c1'), session('busy', 'Index', { state: 'running' })]);
    const kinds = () => [...document.querySelectorAll('.feed-post .feed-meta')].map((el) => el.lastElementChild!.textContent);
    const order = () => document.querySelector<HTMLElement>('.page-head-actions button')!;
    assert.deepEqual([kinds(), order().textContent], [['Next step', 'Failed', 'Permission', 'Result'], 'Newest first']);
    await act(async () => { order().click(); });
    assert.deepEqual([kinds(), order().textContent], [['Permission', 'Failed', 'Next step', 'Result'], 'Oldest first']);
    await feed.remount();
    assert.deepEqual([kinds(), order().textContent], [['Permission', 'Failed', 'Next step', 'Result'], 'Oldest first'], 'the choice is kept');
    assert.equal(document.querySelector('.feed-counts')!.textContent, '3 waiting for you · 1 new result · 1 running');
    assert.ok(!feed.text().includes('Index'), 'running work has no post');
    // The command is there before anything is opened, and a thin result says only what its agent said.
    assert.ok(feed.post('Clear the staging table?')!.textContent!.includes('psql -c "TRUNCATE rows;"'));
    assert.ok(feed.post('Tidy the folder')!.textContent!.includes('Done'));
  });
});

test('an answer goes to the card’s own handler and shows at the press', async () => {
  await withFeed(async (feed) => {
    feed.conversations.ask = [asked, permission('c1')];
    await feed.push([waiting('c1'), thin]);
    let release = (_: Reply) => {};
    feed.server.answer = () => new Promise<Reply>((resolve) => { release = resolve; });
    await feed.press('Clear the staging table?', 'Allow once');
    assert.equal(feed.post('Clear the staging table?'), undefined, 'gone before the server answered');
    assert.equal(document.querySelector('.feed-counts')!.textContent, '1 new result');
    assert.deepEqual([feed.toasts(), feed.text().includes('handled post')], [[], false], 'and nothing says it was taken yet');
    assert.deepEqual(feed.asked.map((a) => [a.path, a.body.requestId, a.body.optionId]), [['/api/sessions/ask/answer', 'c1', 'yes']]);
    await act(async () => release({ status: 204 }));
    await settle();
    assert.equal(feed.post('Clear the staging table?'), undefined);
    assert.deepEqual(feed.toasts(), ['Clean up · Allow once'], 'an answer that was sent has no Undo');
    assert.match(feed.text(), /End of the feed · 1 handled post/, 'there to review while other posts are live');
    assert.match(await feed.handled('Clear the staging table?'), /Handled.*Allow once/);
  });
});

test('own words decline a permission and tell the agent why; a refusal brings the post back with them', async () => {
  await withFeed(async (feed) => {
    feed.conversations.ask = [asked, permission('c1')];
    await feed.push([waiting('c1'), thin]);
    await feed.press('Clear the staging table?', 'Reply');
    await feed.type('Clear the staging table?', 'Use a test database.');
    feed.server.answer = () => ({ status: 409, body: { error: 'That request has ended.' } });
    await feed.press('Clear the staging table?', 'Deny and reply');
    await settle();
    const back = feed.post('Clear the staging table?')!;
    assert.equal(document.querySelector('.feed-counts')!.textContent, '1 waiting for you · 1 new result');
    assert.deepEqual([feed.toasts(), feed.text().includes('handled post')], [[], false]);
    assert.ok(back.querySelector('textarea'), 'its box is still open');
    assert.equal(back.querySelector('[role=alert]')!.textContent, 'That request has ended.');
    const { drafts } = await feed.load('/src/store.ts');
    assert.equal(drafts.get('feed:s:ask:input'), 'Use a test database.');
    // Pressed again with the server well: the same words go, and nothing is left behind.
    feed.server.answer = () => ({ status: 204 });
    await feed.press('Clear the staging table?', 'Deny and reply');
    await settle();
    assert.deepEqual(feed.asked.at(-1)!.body, { requestId: 'c1', optionId: 'no', text: 'Use a test database.' });
    assert.match(await feed.handled('Clear the staging table?'), /Denied · Use a test database\./);
    assert.equal(drafts.get('feed:s:ask:input'), '');
  });
});

test('words Kestrel’s own card could not pass on are kept in the message box, after what is already written there', async () => {
  await withFeed(async (feed) => {
    const own = permission('c1');
    feed.conversations.ask = [asked, { ...own, input: { ...own.input!, kestrel: true } }];
    await feed.push([waiting('c1'), thin]);
    const { drafts } = await feed.load('/src/store.ts');
    drafts.set('ask', 'Half a thought.');
    await feed.press('Clear the staging table?', 'Reply');
    await feed.type('Clear the staging table?', 'Use a test database.');
    feed.server.answer = ({ path }) => (path.endsWith('/answer') ? { status: 204 } : { status: 409, body: { error: 'The agent is not running.' } });
    await feed.press('Clear the staging table?', 'Deny and reply');
    await settle();
    assert.deepEqual(feed.asked[0]!.body, { requestId: 'c1', optionId: 'no' }, 'the card takes the choice only');
    assert.ok(feed.asked.length > 1, 'the words were sent as a message');
    assert.equal(drafts.get('ask'), 'Half a thought.\n\nUse a test database.');
    assert.match(await feed.handled('Clear the staging table?'), /Handled/, 'the card is declined all the same');
  });
});

test('a request made again keeps its post and what was typed in it', async () => {
  await withFeed(async (feed) => {
    feed.conversations.ask = [asked, permission('c1')];
    await feed.push([waiting('c1'), thin]);
    await feed.press('Clear the staging table?', 'Reply');
    await feed.type('Clear the staging table?', 'Not on a Friday.');
    feed.conversations.ask = [asked, permission('c2')];
    await feed.push([{ ...waiting('c2'), updatedAt: now }, thin]);
    assert.equal(document.querySelectorAll('.feed-post').length, 2);
    feed.server.answer = () => ({ status: 204 });
    await feed.press('Clear the staging table?', 'Deny and reply');
    await settle();
    assert.deepEqual(feed.asked.at(-1)!.body, { requestId: 'c2', optionId: 'no', text: 'Not on a Friday.' });
  });
});

test('answered or read somewhere else, a post leaves without being touched here', async () => {
  await withFeed(async (feed) => {
    Object.assign(feed.conversations, { ask: [asked, permission('c1')], thin: [asked, said('t', { text: 'Done.' })] });
    await feed.push([waiting('c1'), thin]);
    assert.equal(document.querySelectorAll('.feed-post').length, 2);
    await feed.push([{ ...waiting('c1'), state: 'running', note: '', pendingInputIds: [] } as SessionView, thin]);
    assert.equal(feed.post('Clear the staging table?'), undefined);
    await feed.seen(['thin']);
    assert.equal(document.querySelectorAll('.feed-post').length, 0);
    assert.match(feed.text(), /You’re caught up.*1 session is still running\./);
    assert.ok(!feed.text().includes('Review handled posts'), 'nothing was handled here');
  });
});

test('Acknowledge and Dismiss are done when the server says no more than that, and neither is a handled post', async () => {
  await withFeed(async (feed) => {
    Object.assign(feed.conversations, { fail: [asked, said('e', { notice: 'error', text: 'No export found' })], next: [asked, nextSaid] });
    await feed.push([failed, next, thin]);
    feed.server.answer = ({ path }) => (path === '/api/seen' ? { body: { ok: true } } : { status: 204 });
    await feed.press('No export found', 'Acknowledge');
    await settle();
    await feed.press('Release tonight?', 'Dismiss next step');
    await settle();
    assert.deepEqual([feed.post('No export found'), feed.post('Release tonight?')], [undefined, undefined]);
    assert.deepEqual(feed.toasts(), ['Reconcile · Acknowledged', 'Signs · Next step dismissed. Session marked as read.']);
    assert.ok(!/handled/i.test(feed.text()));
    assert.deepEqual(feed.asked.map((a) => a.path), ['/api/sessions/fail/stop', '/api/seen', '/api/sessions/next/answer', '/api/seen']);
  });
});

test('ending a post takes two requests: the row that comes between them does not bring its session back as a result', async () => {
  await withFeed(async (feed) => {
    Object.assign(feed.conversations, { fail: [asked, said('e', { notice: 'error', text: 'No export found' })], next: [asked, nextSaid] });
    const cases = [
      { post: next, words: 'Release tonight?', label: 'Dismiss next step', ended: { ...next, openCards: {} } },
      { post: failed, words: 'No export found', label: 'Acknowledge', ended: { ...failed, state: 'done', stopped: true, note: 'Stopped' } },
    ];
    for (const { post, words, label, ended } of cases) {
      await feed.push([post]);
      let read = () => {};
      const held = new Promise<void>((go) => { read = go; });
      feed.server.answer = async ({ path }) => {
        if (path !== '/api/seen') return { status: 204 };
        await held;
        return { body: { ok: true } };
      };
      await feed.press(words, label);
      await feed.push([ended as SessionView]);
      assert.equal(document.querySelectorAll('.feed-post:not([hidden])').length, 0, `${label}: nothing is drawn`);
      assert.ok(!/new result/.test(feed.text()), `${label}: nothing is counted`);
      await feed.seen([post.id]);
      read();
      await settle();
      assert.equal(document.querySelectorAll('.feed-post').length, 0);
    }
  });
});

test('a next step dismissed whose session could not be read says only that it was dismissed', async () => {
  await withFeed(async (feed) => {
    feed.conversations.next = [asked, nextSaid];
    await feed.push([next]);
    feed.server.answer = ({ path }) => (path === '/api/seen' ? { status: 500, body: { error: 'No room.' } } : { status: 204 });
    await feed.press('Release tonight?', 'Dismiss next step');
    await feed.push([{ ...next, openCards: {} } as SessionView]);
    assert.deepEqual(feed.toasts(), ['Signs · Next step dismissed.']);
    assert.match(feed.text(), /1 new result/, 'its session is still unread, and says so');
  });
});

const click = async (el: Element, init: Record<string, unknown> = {}) => {
  await act(async () => { el.dispatchEvent(Object.assign(new window.Event('click', { bubbles: true, cancelable: true }), { button: 0, detail: 1, ...init })); });
  await settle();
};
const undoLatest = async (feed: Feed) => {
  await act(async () => { [...document.querySelectorAll<HTMLElement>('.toast-undo')].at(-1)!.click(); });
  await settle();
};

test('a result read by its command leaves at the press with an Undo and no receipt', async () => {
  await withFeed(async (feed) => {
    feed.conversations.thin = [asked, said('t', { text: 'Done.' })];
    await feed.push([thin]);
    let release = () => {};
    feed.server.answer = () => new Promise((resolve) => { release = () => resolve({ body: { ok: true } }); });
    const { drafts } = await feed.load('/src/store.ts');
    await feed.press('Tidy the folder', 'Reply');
    await feed.type('Tidy the folder', 'And the attic?');
    await feed.press('Tidy the folder', 'Mark as read');
    assert.equal(feed.post('Tidy the folder'), undefined, 'at the press');
    assert.deepEqual(feed.toasts(), ['Tidy the folder marked as read [Undo]']);
    await act(async () => release());
    await feed.seen(['thin']);
    assert.match(feed.text(), /You’re caught upNothing is waiting for you\./);
    assert.ok(!feed.text().includes('Review handled posts'), 'reading handles nothing');
    feed.server.answer = () => ({ body: { ok: true } });
    await undoLatest(feed);
    await feed.seen([]);
    assert.ok(feed.post('Tidy the folder'));
    assert.equal(drafts.get('feed:result:s:thin'), 'And the attic?', 'what was typed is still there');
    assert.deepEqual(feed.asked.map((a) => a.body), [{ sessionIds: ['thin'] }, { sessionIds: ['thin'], unread: true }]);
  });
});

test('a result that could not be read is back with the reason, and the toast that said it was is gone', async () => {
  await withFeed(async (feed) => {
    feed.conversations.thin = [asked, said('t', { text: 'Done.' })];
    await feed.push([thin]);
    feed.server.answer = () => ({ status: 500, body: { error: 'Not now.' } });
    await feed.press('Tidy the folder', 'Mark as read');
    assert.equal(feed.post('Tidy the folder')!.querySelector('[role=alert]')!.textContent, 'Not now.');
    assert.equal(document.querySelector('.feed-counts')!.textContent, '1 new result');
    assert.deepEqual(feed.toasts(), []);
  });
});

test('a click on the card reads nothing: only Mark as read in its footer does, and it goes once the post is read', async () => {
  await withFeed(async (feed) => {
    feed.conversations.ask = [asked, said('w', { text: 'The plan is **here**.' }), permission('c1')];
    await feed.push([waiting('c1'), thin]);
    feed.server.answer = () => ({ body: { ok: true } });
    const post = () => feed.post('Clear the staging table?')!;
    const reads = () => feed.asked.filter((a) => a.path === '/api/seen').map((a) => a.body);
    for (const part of ['.feed-card', '.interaction-card-title', '.feed-context strong', '.interaction-card-footer', '.feed-read-mark']) await click(post().querySelector(part)!);
    assert.deepEqual(reads(), []);
    assert.equal(post().querySelector('.feed-read-mark')!.textContent, 'Unread');
    assert.ok(post().querySelector('.interaction-card-footer > .feed-read'));
    await feed.press('Clear the staging table?', 'Mark as read');
    assert.deepEqual(reads(), [{ sessionIds: ['ask'] }]);
    await feed.seen(['ask']);
    assert.equal(post().querySelector('.feed-read-mark')!.textContent, 'Read');
    assert.equal(post().querySelector('.feed-read'), null);
  });
});

test('a next step marked as read stays, looking read, until it is answered; a refusal leaves no trace', async () => {
  await withFeed(async (feed) => {
    feed.conversations.next = [asked, nextSaid];
    await feed.push([next, thin]);
    feed.server.answer = () => ({ status: 500, body: { error: 'Not now.' } });
    await feed.press('Release tonight?', 'Mark as read');
    assert.ok(feed.post('Release tonight?')!.classList.contains('feed-unread'), 'refused: as it was');
    await feed.seen(['next']);
    assert.equal(feed.post('Release tonight?'), undefined, 'read somewhere else, it goes as in Overview');
    await feed.seen([]);
    feed.server.answer = () => ({ body: { ok: true } });
    await feed.press('Release tonight?', 'Mark as read');
    await feed.seen(['next']);
    const post = feed.post('Release tonight?')!;
    assert.ok(post.classList.contains('feed-was-read'));
    assert.ok(post.textContent!.includes('Wait'), 'there to answer');
    assert.match(document.querySelector('.feed-counts')!.textContent!, /^1 waiting for you/);
    assert.deepEqual(feed.toasts(), []);
    await feed.remount();
    assert.ok(feed.post('Release tonight?'), 'after leaving the page too');
    feed.server.answer = () => ({ body: { outcome: 'sent' } });
    await feed.press('Release tonight?', 'Release');
    assert.equal(feed.post('Release tonight?'), undefined);
    assert.match(await feed.handled('Release tonight?'), /You replied · Release/);
  });
});

test('a next step read or opened in Feed is kept by the account: marked before it is read, let go when the read is refused, and shown wherever the mark arrives', async () => {
  await withFeed(async (feed) => {
    feed.conversations.next = [asked, nextSaid];
    await feed.push([next]);
    const mark = keepMark('next', 'n1');
    const calls = () => feed.asked.splice(0).map((a) => (a.path === '/api/feed/hidden' ? [a.body.marks, a.body.hidden] : [a.path]));
    const store = await feed.load('/src/store.ts');
    const kept = () => store.appStore.get().feedHidden;
    // The read is refused: the mark made for it is taken back, and the post says why.
    feed.server.answer = ({ path }) => (path === '/api/seen' ? { status: 500, body: { error: 'Not now.' } } : { body: { ok: true } });
    await feed.press('Release tonight?', 'Mark as read');
    assert.deepEqual(calls(), [[[mark], true], ['/api/seen'], [[mark], false]]);
    assert.deepEqual(kept(), {});
    assert.ok(feed.post('Release tonight?')!.classList.contains('feed-unread'));
    assert.match(feed.post('Release tonight?')!.textContent!, /Not now\./);
    // One that was kept already stays kept.
    await act(async () => store.applyFeedHidden(withMarks({}, [mark], true)));
    await feed.press('Release tonight?', 'Mark as read');
    assert.deepEqual(calls(), [['/api/seen']]);
    assert.deepEqual(kept(), { [mark.id]: mark.rev });
    // The mark is refused: nothing is read, or the post would go everywhere.
    await act(async () => store.applyFeedHidden({}));
    feed.server.answer = ({ path }) => (path === '/api/feed/hidden' ? { status: 500, body: { error: 'Not now.' } } : { body: { ok: true } });
    await feed.press('Release tonight?', 'Mark as read');
    assert.deepEqual(calls(), [[[mark], true]]);
    assert.ok(feed.post('Release tonight?')!.classList.contains('feed-unread'));
    // Read on another computer: gone while only the read has arrived, back with the mark, and hidden wins over it.
    await feed.seen(['next']);
    assert.equal(feed.post('Release tonight?'), undefined);
    await act(async () => store.applyFeedHidden(withMarks({}, [mark], true)));
    assert.ok(feed.post('Release tonight?')!.classList.contains('feed-was-read'));
    feed.server.answer = () => ({ body: { ok: true } });
    await feed.press('Release tonight?', 'Hide');
    assert.equal(feed.post('Release tonight?'), undefined);
    // Opening it from the feed is no answer either.
    await feed.seen([]);
    await act(async () => store.applyFeedHidden({}));
    calls();
    await act(async () => { feed.post('Release tonight?')!.querySelector<HTMLElement>('.feed-session')!.click(); });
    await settle();
    assert.deepEqual(calls()[0], [[mark], true], 'before anything can read the session');
    assert.deepEqual(kept(), { [mark.id]: mark.rev });
  });
});

test('a run of 21 results read leaves no receipts, and does not push out the ones there are', async () => {
  await withFeed(async (feed) => {
    const many = Array.from({ length: 21 }, (_, i) => session(`r${i}`, `Job ${i}.`, { updatedAt: now - (21 - i) * 1000 }));
    feed.conversations.ask = [asked, permission('c1')];
    await feed.push([waiting('c1'), ...many]);
    feed.server.answer = ({ path }) => (path === '/api/seen' ? { body: { ok: true } } : { status: 204 });
    await feed.press('Clear the staging table?', 'Allow once');
    const read: string[] = [];
    for (const s of [...many].reverse()) { // As the page has them: ten are drawn, the newest first.
      await feed.press(s.title, 'Mark as read');
      read.push(s.id);
      await feed.seen(read);
    }
    assert.match(feed.text(), /You’re caught up1 post handled\./);
    assert.match(await feed.handled('Clear the staging table?'), /Allow once/);
    const { readCardSetting } = await feed.load('/src/cardMinimized.ts');
    assert.equal(JSON.parse(readCardSetting('feed.receipts', '[]')).length, 1);
  });
});

test('reading every result at once draws none of the pages that were not shown', async () => {
  await withFeed(async (feed) => {
    await feed.push(Array.from({ length: 21 }, (_, i) => session(`r${i}`, `Job ${i}.`, { updatedAt: now - (21 - i) * 1000 })));
    let answer = () => {};
    const held = new Promise<void>((go) => { answer = go; });
    feed.server.answer = async () => { await held; return { status: 500, body: { error: 'No room.' } }; };
    const drawn = [...document.querySelectorAll('.feed-post')];
    assert.equal(drawn.length, 10);
    await act(async () => { [...document.querySelectorAll('button')].find((b) => b.textContent === 'Mark 21 results as read')!.click(); });
    await settle();
    assert.deepEqual([...document.querySelectorAll('.feed-post')], drawn, 'the ones on the page stay, out of sight');
    assert.ok(drawn.every((el) => el.hasAttribute('hidden')));
    answer();
    await settle();
    assert.deepEqual([...document.querySelectorAll('.feed-post:not([hidden])')], drawn, 'refused, they are the same posts');
    assert.match(feed.text(), /21 new results/);
  });
});

test('receipts an earlier version stored are handled posts only where they were answers', async () => {
  await withFeed(async (feed) => {
    const { isAnswer } = await feed.load('/src/feed/feedMemory.ts');
    const old = (text: string, source: unknown, type = 'waiting') => ({ kind: 'x', headline: text, text, handledAt: now - MIN, past: true,
      post: { type, key: `s:thin:${text}`, rev: 'r', sessionId: 'thin', at: now, ...(type === 'result' ? { sessionIds: ['thin'] } : { source }) } });
    const input = { type: 'input', cardId: 'c' };
    const card = { type: 'suggestion', suggestionId: 's', kind: 'factory-gate' };
    const design = { type: 'suggestion', suggestionId: 'd', kind: 'design' };
    const no = [old('Read', null, 'result'), old('Read', { type: 'next', messageId: 'n' }), old('Dismissed', { type: 'next', messageId: 'n' }), old('Request cancelled', input), old('Declined', input),
      old('Review cancelled', { type: 'review', reviewerId: 'r' }), old('Design review cancelled', design), old('Acknowledged', { type: 'failed' }), old('Cancelled', card), old('The run is paused.', card)];
    const yes = [old('Allow once', input), old('You replied · Yes', { type: 'next', messageId: 'n' }), old('You replied · Thanks', null, 'result'), old('Looks right', design), old('Review submitted · 1 fix requested', { type: 'review', reviewerId: 'r' })];
    assert.deepEqual(no.filter(isAnswer).map((r) => r.text), []);
    assert.deepEqual(yes.filter((r) => !isAnswer(r)).map((r) => r.text), []);
    const { saveCardSetting } = await feed.load('/src/cardMinimized.ts');
    await feed.push([thin]);
    await act(async () => saveCardSetting('feed.receipts', JSON.stringify([...no, ...yes])));
    assert.match(feed.text(), /End of the feed · 5 handled posts/);
    await act(async () => saveCardSetting('feed.receipts', JSON.stringify(no)));
    assert.ok(!/handled/i.test(feed.text()));
  });
});

test('sessions of one delegation that finished are one result; reading it reads them all', async () => {
  await withFeed(async (feed) => {
    const parts = ['Profile', 'Cache'].map((title, i) => session(`p${i}`, title));
    Object.assign(feed.conversations, { thin: [asked, said('t', { text: 'Done.' })], p0: [asked, said('a', { text: '40 calls for 12 products.' })], p1: [asked, said('b', { text: 'The cache is shared.' })] });
    await feed.push([thin, ...parts], { links: parts.map((p) => ({ id: p.id, parentId: 'thin', childId: p.id, kind: 'delegate' })) } as unknown as Partial<WorkspaceState>);
    assert.equal(document.querySelectorAll('.feed-post').length, 1);
    assert.deepEqual([...document.querySelectorAll('.feed-parts .feed-session')].map((b) => b.getAttribute('aria-label')), ['Open session: Profile', 'Open session: Cache']);
    feed.server.answer = () => ({ body: { ok: true } });
    await feed.press('Tidy the folder', 'Mark as read');
    assert.deepEqual(new Set(feed.asked[0]!.body.sessionIds), new Set(['thin', 'p0', 'p1']));
  });
});

test('a session on another computer is answered here like any other', async () => {
  await withFeed(async (feed) => {
    feed.conversations.ask = [asked, permission('c1')];
    await feed.push([{ ...waiting('c1'), runsOn: { id: 'other', name: 'Studio' } } as unknown as SessionView, thin]);
    const post = feed.post('Clear the staging table?')!;
    assert.ok(!/Studio|Open it on|Read only/.test(post.textContent!));
    feed.server.answer = () => ({ status: 204 });
    await feed.press('Clear the staging table?', 'Allow once');
    await settle();
    assert.equal(feed.asked[0]!.path, '/api/sessions/ask/answer');
    assert.match(await feed.handled('Clear the staging table?'), /Handled/);
  });
});

test('coming back finds the reply box open with its words', async () => {
  await withFeed(async (feed) => {
    feed.conversations.ask = [asked, permission('c1')];
    await feed.push([waiting('c1'), thin]);
    await feed.press('Clear the staging table?', 'Reply');
    await feed.type('Clear the staging table?', 'Half a thought');
    await feed.remount();
    const box = feed.post('Clear the staging table?')!.querySelector('textarea');
    assert.ok(box, 'the box is still open');
    const { drafts } = await feed.load('/src/store.ts');
    assert.equal(drafts.get('feed:s:ask:input'), 'Half a thought');
  });
});

test('with no sessions the page is the shared empty state', async () => {
  await withFeed(async (feed) => {
    await feed.push([]);
    assert.ok(document.querySelector('.feed-page .empty-state, .feed-page [class*="empty"]'), feed.text());
    assert.ok(!feed.text().includes('caught up'));
  });
});

test('a press is believed for a minute, then the row decides, and what is on its way is in no count', async () => {
  await withFeed(async (feed) => {
    const { pressedOver } = await feed.load('/src/feed/useFeed.ts');
    const { RECEIPT_TRUST_MS } = await feed.load('/src/feed/feedMemory.ts');
    const { caughtUpLine } = await feed.load('/src/feed/FeedPage.tsx');
    const { occurrenceOf } = await import('@kestrel/navigation');
    type P = { key: string; rev: string };
    const post = (key: string, rev = 'r') => ({ type: 'waiting', key, rev, sessionId: key, at: 1, source: { type: 'failed' } });
    const result = (id: string) => ({ type: 'result', key: `result:${id}`, rev: 'r', sessionId: id, sessionIds: [id], at: 1 });
    const receipt = (key: string, handledAt = 1000) => ({ post: post(key), kind: 'failed', headline: key, text: 'Yes', answered: true, handledAt });
    const over = (waiting: P[], left: [P, object][], receipts: object[], at: number, results: P[] = []) => {
      const view = pressedOver({ waiting, results, hidden: [] }, new Map(left.map(([p, entry]) => [occurrenceOf(p as never), entry])), receipts, at);
      return { waiting: view.waiting.map((p: P) => p.key), results: view.results.length, sending: view.sending.feed.length, handled: view.handled.map((r: { post: P }) => r.post.key) };
    };
    assert.deepEqual(over([post('a'), post('b')], [], [receipt('a')], 1000 + RECEIPT_TRUST_MS), { waiting: ['b'], results: 0, sending: 0, handled: ['a'] });
    assert.deepEqual(over([post('a'), post('b')], [], [receipt('a')], 1001 + RECEIPT_TRUST_MS), { waiting: ['a', 'b'], results: 0, sending: 0, handled: [] }, 'the server still says it waits, so it is not handled');
    assert.deepEqual(over([post('a', 'r2')], [], [receipt('a')], 1001).waiting, ['a'], 'a new occurrence under the same key is a new question');
    assert.deepEqual(over([], [], [receipt('a', 1000), receipt('c', 3000), receipt('b', 2000)], 4000).handled, ['c', 'b', 'a'], 'newest first');
    // On its way it stays out however long that takes; between its two requests its session is not a result.
    const sent: [P, object][] = [[post('a'), { at: 0, sending: true, sessionId: 'a' }]];
    assert.deepEqual(over([post('a')], sent, [], 9 * RECEIPT_TRUST_MS, [result('a'), result('b')]), { waiting: [], results: 1, sending: 1, handled: [] });
    assert.equal(over([], sent, [], 1, [result('a'), result('b')]).results, 1, 'the row can be without the post before the work is done');
    assert.equal(caughtUpLine(1, 2), '1 post handled. 2 sessions are still running.');
    assert.equal(caughtUpLine(0, 0), 'Nothing is waiting for you.');
  });
});

test('the Feed row stands after Overview with its count; Overview stays the first page and lists the same waiting sessions', async () => {
  await withFeed(async (feed) => {
    Object.assign(feed.conversations, { ask: [asked, permission('c1')], fail: [asked, said('e', { notice: 'error', text: 'No export found' })] });
    await feed.push([waiting('c1'), failed, thin]);
    const { createRoot } = await import('react-dom/client');
    const { Sidebar } = await feed.load('/src/components/Sidebar.tsx');
    Object.assign(globalThis, { location: { hash: '', pathname: '/', search: '' } });
    const { OverviewPage } = await feed.load('/src/pages/OverviewPage.tsx');
    const { NeedsYouPage } = await feed.load('/src/pages/NeedsYouPage.tsx');
    const { useApp } = await feed.load('/src/store.ts');
    const { parseViewPath } = await import('@kestrel/navigation');
    const host = document.body.appendChild(document.createElement('div'));
    const second = createRoot(host);
    try {
      await act(() => second.render(h(Sidebar, { route: null, activeId: null, onSwitch: () => {} })));
      const rows = [...host.querySelectorAll('.side-link')].map((el) => el.textContent!.trim());
      assert.deepEqual(rows.slice(0, 3), ['Overview', 'Feed21', 'Bearings']);
      assert.deepEqual([...host.querySelectorAll('.side-link .pr-count')].map((el) => el.getAttribute('aria-label')), ['2 waiting for you', '1 new result'], 'a result is counted too, apart from what waits');
      assert.deepEqual([parseViewPath('#/'), parseViewPath('#/nowhere'), parseViewPath('#/attention')], [{ kind: 'overview' }, { kind: 'overview' }, { kind: 'attention' }]);
      const Live = ({ of }: { of: typeof OverviewPage }) => h(of, { workspace: useApp((s: { workspace: WorkspaceState }) => s.workspace) });
      for (const [kind, of] of [['Overview', OverviewPage], ['Needs you', NeedsYouPage]] as const) {
        await act(async () => second.render(h(Live, { of })));
        await settle();
        for (const title of ['Clean up', 'Reconcile']) assert.ok(host.textContent!.includes(title), `${kind} lists ${title}`);
      }
      // Handled in the feed, it is handled there too once the server says so: one state, two views of it.
      feed.server.answer = () => ({ status: 204 });
      await feed.press('Clear the staging table?', 'Allow once');
      await feed.push([{ ...waiting('c1'), state: 'running', note: '', pendingInputIds: [] } as SessionView, failed, thin]);
      assert.ok(!host.textContent!.includes('Clean up'), 'the Needs you page dropped it');
    } finally {
      await act(() => second.unmount());
      host.remove();
    }
  });
});

test('the next-step card in the conversation shows the headline and details an agent gave for the feed', async () => {
  await withFeed(async (feed) => {
    const { NextStepBox } = await feed.load('/src/components/Cards.tsx');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const draw = (next: unknown) => renderToStaticMarkup(h(NextStepBox, { next, sessionId: 's', messageId: 'm', onReply: () => {} }));
    const both = draw({ recap: 'Recap.', headline: 'All stops are named', ask: 'Release?', details: 'Measured twice.', replies: ['Yes'] });
    assert.match(both, /Release\?/);
    assert.match(both, /<strong>All stops are named<\/strong>/);
    assert.match(both, /More context/);
    const plain = draw({ recap: 'Recap.', ask: 'Release?', replies: ['Yes'] });
    assert.ok(!/More context|<strong>/.test(plain), 'a step without them is as it was');
  });
});

test('a run named by its id in a post\'s headline is a link with the run\'s title', async () => {
  await withFeed(async (feed) => {
    const id = 'cfae4d7f-1111-4111-8111-111111111111';
    const { appStore } = await feed.load('/src/store.ts');
    feed.conversations.next = [asked, said('n1', { next: { recap: 'It waits.', ask: 'Resume run cfae4d7f?', replies: ['Resume'] } })];
    Object.assign(appStore.get(), { agents: { factories: true }, workflows: { workflows: [], runs: [{ id, state: 'waiting', lead: null, at: null, workflow: { id: 'w1', version: 1, name: 'Watch' }, input: { kind: 'you', text: 'x', title: 'Check Transmission', session: null }, data: {} }] } });
    await feed.push([next]);
    const title = document.querySelector('.feed-post .interaction-card-title')!;
    assert.equal(title.textContent, 'Resume run Check Transmission?');
    assert.equal(title.querySelector('a')?.getAttribute('href'), `#/factories/w/w1/runs/${id}`);
  });
});
