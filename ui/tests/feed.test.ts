// Kestrel Feed (ui/src/feed): the posts drawn from the real store, answered through its real actions against a server
// that is a function here. What waits and what finished is navigation's (feed.test.ts there); this is what a press does,
// what a refusal leaves, and what the page says when the news comes from somewhere else.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { act, createElement as h } from 'react';
import type { ChatMessage, SessionView, WorkspaceState } from '@kestrel/agent-contract/core';
import { asked, MIN, now, permission, said, session, settle, thin, waiting, withFeed, type Reply } from './feed-dom.ts';

const next = session('next', 'Signs', { openCards: { next: 'n1' }, updatedAt: now - 20 * MIN });
const nextSaid = said('n1', { next: { recap: 'Contrast is up. Two displays were not tried.', ask: 'Release tonight?', replies: ['Release', 'Wait'] } });
const failed = session('fail', 'Reconcile', { state: 'attention', note: 'Failed · No export found', updatedAt: now - 25 * MIN });

test('what waits comes first, longest waiting first, then results; running work is a count', async () => {
  await withFeed(async (feed) => {
    Object.assign(feed.conversations, { ask: [asked, permission('c1')], next: [asked, nextSaid], fail: [asked, said('e', { notice: 'error', text: 'No export found' })], thin: [asked, said('t', { text: 'Done.' })] });
    await feed.push([thin, next, failed, waiting('c1'), session('busy', 'Index', { state: 'running' })]);
    const kinds = [...document.querySelectorAll('.feed-post .feed-meta')].map((el) => el.lastElementChild!.textContent);
    assert.deepEqual(kinds, ['Permission', 'Failed', 'Next step', 'Result']);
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
    const receipt = feed.post('Clear the staging table?')!;
    assert.match(receipt.textContent!, /Handled.*Allow once/, 'handled before the server answered');
    assert.deepEqual(feed.asked.map((a) => [a.path, a.body.requestId, a.body.optionId]), [['/api/sessions/ask/answer', 'c1', 'yes']]);
    await act(async () => release({ status: 204 }));
    await settle();
    assert.ok(feed.post('Clear the staging table?')!.textContent!.includes('Handled'));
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
    assert.ok(!back.textContent!.includes('Handled'));
    assert.equal(back.querySelector('[role=alert]')!.textContent, 'That request has ended.');
    const { drafts } = await feed.load('/src/store.ts');
    assert.equal(drafts.get('feed:s:ask:input'), 'Use a test database.');
    // Pressed again with the server well: the same words go, and nothing is left behind.
    feed.server.answer = () => ({ status: 204 });
    await feed.press('Clear the staging table?', 'Deny and reply');
    await settle();
    assert.deepEqual(feed.asked.at(-1)!.body, { requestId: 'c1', optionId: 'no', text: 'Use a test database.' });
    assert.match(feed.post('Clear the staging table?')!.textContent!, /Denied · Use a test database\./);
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
    assert.match(feed.post('Clear the staging table?')!.textContent!, /Handled/, 'the card is declined all the same');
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

test('Acknowledge and Dismiss are done when the server says no more than that', async () => {
  await withFeed(async (feed) => {
    Object.assign(feed.conversations, { fail: [asked, said('e', { notice: 'error', text: 'No export found' })], next: [asked, nextSaid] });
    await feed.push([failed, next, thin]);
    feed.server.answer = ({ path }) => (path === '/api/seen' ? { body: { ok: true } } : { status: 204 });
    await feed.press('No export found', 'Acknowledge');
    await settle();
    await feed.press('Release tonight?', 'Dismiss');
    await settle();
    assert.match(feed.post('No export found')!.textContent!, /Handled.*Acknowledged/);
    assert.match(feed.post('Release tonight?')!.textContent!, /Handled.*Dismissed/);
    assert.deepEqual(feed.asked.map((a) => a.path), ['/api/sessions/fail/stop', '/api/seen', '/api/sessions/next/answer', '/api/seen']);
  });
});

test('Done reads the session, Mark as unread undoes it, and the end is a state of its own with what was handled', async () => {
  await withFeed(async (feed) => {
    feed.conversations.thin = [asked, said('t', { text: 'Done.' })];
    await feed.push([thin]);
    feed.server.answer = () => ({ body: { ok: true } });
    await feed.press('Tidy the folder', 'Done');
    await feed.seen(['thin']);
    assert.match(feed.text(), /You’re caught up1 result read\./);
    const review = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Review handled posts')!;
    await act(() => { review.click(); });
    await feed.press('Tidy the folder', 'Mark as unread');
    await feed.seen([]);
    assert.deepEqual(feed.asked.map((a) => a.body), [{ sessionIds: ['thin'] }, { sessionIds: ['thin'], unread: true }]);
    assert.ok(feed.post('Tidy the folder')!.textContent!.includes('Result'));
  });
});

test('sessions of one delegation that finished are one result; Done reads them all', async () => {
  await withFeed(async (feed) => {
    const parts = ['Profile', 'Cache'].map((title, i) => session(`p${i}`, title));
    Object.assign(feed.conversations, { thin: [asked, said('t', { text: 'Done.' })], p0: [asked, said('a', { text: '40 calls for 12 products.' })], p1: [asked, said('b', { text: 'The cache is shared.' })] });
    await feed.push([thin, ...parts], { links: parts.map((p) => ({ id: p.id, parentId: 'thin', childId: p.id, kind: 'delegate' })) } as unknown as Partial<WorkspaceState>);
    assert.equal(document.querySelectorAll('.feed-post').length, 1);
    assert.deepEqual([...document.querySelectorAll('.feed-parts .feed-session')].map((b) => b.getAttribute('aria-label')), ['Open session: Profile', 'Open session: Cache']);
    feed.server.answer = () => ({ body: { ok: true } });
    await feed.press('Tidy the folder', 'Done');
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
    assert.match(feed.post('Clear the staging table?')!.textContent!, /Handled/);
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

test('receipts are trusted for a minute, never push a live post off the page, and say only what is true', async () => {
  await withFeed(async (feed) => {
    const { openPosts } = await feed.load('/src/feed/useFeed.ts');
    const { RECEIPT_TRUST_MS } = await feed.load('/src/feed/feedMemory.ts');
    const { withReceipts, firstLive, caughtUpLine } = await feed.load('/src/feed/FeedPage.tsx');
    const post = (key: string, at: number) => ({ type: 'waiting', key, rev: 'r', sessionId: key, at, source: { type: 'failed' } });
    const receipt = (key: string, at: number, type = 'waiting') => ({ post: { ...post(key, at), type, sessionIds: [key] }, kind: 'failed', headline: key, text: 'Acknowledged', handledAt: 1000 });
    const { occurrenceOf } = await feed.load('@kestrel/navigation').catch(() => import('@kestrel/navigation'));
    const held = new Map([[occurrenceOf(post('a', 1)), receipt('a', 1)]]);
    assert.deepEqual(openPosts([post('a', 1), post('b', 2)], held, 1000 + RECEIPT_TRUST_MS).map((p: { key: string }) => p.key), ['b']);
    assert.deepEqual(openPosts([post('a', 1), post('b', 2)], held, 1001 + RECEIPT_TRUST_MS).map((p: { key: string }) => p.key), ['a', 'b'], 'the server still says it waits');
    // A new occurrence under the same key is a new question: the old receipt does not hide it.
    assert.equal(openPosts([{ ...post('a', 1), rev: 'r2' }], held, 1001).length, 1);
    const shown = withReceipts([post('c', 3), post('d', 4)], [receipt('a', 1), receipt('b', 2)], 'waiting');
    assert.deepEqual(firstLive(shown, 1).map((s: { post: { key: string } }) => s.post.key), ['a', 'b', 'c']);
    assert.equal(caughtUpLine([receipt('a', 1), receipt('b', 1, 'result')], 2), '1 decision handled and 1 result read. 2 sessions are still running.');
    assert.equal(caughtUpLine([], 0), 'Nothing is waiting for you.');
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
      assert.deepEqual(rows.slice(0, 3), ['Overview', 'Feed2', 'Bearings']);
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
