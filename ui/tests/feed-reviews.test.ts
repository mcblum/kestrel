// The reviews and cards a post of Kestrel Feed opens or shows (ui/src/feed/PostReview.tsx, FeedPost.tsx): each is the one
// its session has, over the feed or in the post, with its own state. What the feed adds is tested here: that the page
// stays where it is, what becomes of the post, and what a refusal leaves.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { act, createElement as h } from 'react';
import type { ChatMessage, SessionView, Suggestion, WorkspaceState } from '@kestrel/agent-contract/core';
import { RENEWED_LINE } from '@kestrel/agent-contract/reviews';
import { design, ENDED, ending, gate, holder, holds, reviewed, round, shot, TITLE, verify } from './feed-cards.ts';
import { asked, MIN, now, said, session, settle, thin, withFeed, type Feed } from './feed-dom.ts';

/** The feed with one card held by "Checkout", and a result, so the page is never empty. */
async function show(feed: Feed, card: Suggestion, patch?: Partial<SessionView>): Promise<void> {
  feed.conversations.lead = holds(card);
  await feed.push([holder(card, patch), thin]);
}
const answered = (card: Suggestion, line: string) => ({ body: { suggestion: { ...card, state: 'answered', line } } });
const where = () => `${globalThis.location?.pathname ?? ''}${globalThis.location?.hash ?? ''}`;

test('a design opens its own review over the feed, from the button or a picture, and closing it leaves the post waiting', async () => {
  await withFeed(async (feed) => {
    await show(feed, design('d1'));
    const post = feed.post(TITLE)!;
    const buttons = [...post.querySelectorAll('.interaction-card-actions button')].map((b) => b.textContent);
    assert.deepEqual(buttons, ['Review design'], 'one command, and no way of its own to answer');
    const at = where();
    await feed.press(TITLE, 'Review design');
    assert.ok(feed.over()!.classList.contains('dr-lightbox'), 'the review the session has');
    assert.equal(where(), at);
    assert.equal(feed.post(TITLE), post, 'the page under it is the same one, not drawn again');
    await feed.pressOver('Close');
    assert.equal(feed.over(), null);
    assert.ok(post.isConnected && !post.hasAttribute('hidden'));
    const pictures = [...post.querySelectorAll<HTMLElement>('.feed-pictures button')];
    assert.equal(pictures.length, 2, 'light and dark');
    await act(async () => { pictures[1]!.click(); });
    assert.equal(feed.over()!.querySelector('[aria-pressed=true], [aria-checked=true], [aria-selected=true]')?.textContent, 'Dark', 'at the picture that was pressed');
    assert.deepEqual(feed.asked, [], 'looking answers nothing');
  });
});

test('a comment begun in the feed is there in the session, and is kept when the review is closed', async () => {
  await withFeed(async (feed) => {
    const card = design('d1');
    await show(feed, card);
    await feed.press(TITLE, 'Review design');
    await feed.type('', 'Larger total');
    await feed.pressOver('Close');
    const { DesignReview } = await feed.load('/src/components/DesignReview.tsx');
    const { createRoot } = await import('react-dom/client');
    const host = document.body.appendChild(document.createElement('div'));
    const conversation = createRoot(host);
    try {
      await act(() => conversation.render(h(DesignReview, { sessionId: 'lead', suggestion: card })));
      const box = host.querySelector('textarea')!;
      const props = (box as unknown as Record<string, { value?: string }>)[Object.keys(box).find((k) => k.startsWith('__reactProps'))!]!;
      assert.equal(props.value, 'Larger total');
      assert.equal(document.querySelector('dialog[open]'), null, 'opened in the feed, it did not open itself in the session');
    } finally {
      await act(() => conversation.unmount());
      host.remove();
    }
  });
});

test('approving closes the review and leaves a handled post; the answer is the card’s own', async () => {
  await withFeed(async (feed) => {
    const card = design('d1');
    await show(feed, card);
    feed.server.answer = () => answered(card, 'Looks right');
    await feed.press(TITLE, 'Review design');
    await feed.pressOver('Looks right');
    await settle();
    assert.equal(feed.over(), null);
    assert.equal(feed.post(TITLE), undefined);
    assert.match(await feed.handled(TITLE), /Handled.*Looks right/);
    assert.deepEqual(feed.asked.map((a) => [a.path, a.body.button]), [['/api/sessions/lead/suggestions/d1/answer', 'approve']]);
  });
});

test('each screen is approved on its own, and the review stays open for the next', async () => {
  await withFeed(async (feed) => {
    const card = design('d1', ['cart-light', 'receipt-light']);
    await show(feed, card);
    feed.server.answer = () => ({ body: { suggestion: card } });
    await feed.press(TITLE, 'Review design');
    await feed.pressOver('Approve screen');
    await settle();
    assert.ok(feed.over(), 'one screen decided does not end the review');
    assert.equal(feed.asked[0]!.body.button, 'screen');
    assert.equal(JSON.parse(feed.asked[0]!.body.text).approve, (card.payload.drawings as { key: string }[])[0]!.key);
    assert.ok(feed.post(TITLE), 'still there');
  });
});

test('sending back says what goes back; refused, the review is open again with the reason and the comment', async () => {
  await withFeed(async (feed) => {
    const card = design('d1');
    await show(feed, card);
    let refuse = true;
    feed.server.answer = () => (refuse ? { status: 409, body: { error: 'The designer cannot take a message now.' } } : answered(card, 'Sent back'));
    await feed.press(TITLE, 'Review design');
    await feed.type('', 'Larger total');
    await feed.pressOver('Post comment');
    await feed.pressOver('Ask for revision');
    await feed.pressOver(/^Send back/);
    await settle();
    assert.ok(feed.over(), 'open again');
    assert.match(feed.over()!.textContent!, /The designer cannot take a message now\./);
    assert.match(feed.over()!.textContent!, /Larger total/);
    assert.ok(feed.post(TITLE), 'still there');
    refuse = false;
    await feed.pressOver(/^Send back/);
    await settle();
    assert.equal(feed.over(), null);
    assert.match(feed.asked.at(-1)!.body.text, /Larger total/);
    assert.match(await feed.handled(TITLE), /Handled.*Sent back for revision/);
  });
});

test('a newer pass renews the review that is open, with the comment being written, and the answer goes to the new card', async () => {
  await withFeed(async (feed) => {
    await show(feed, design('d1'));
    await feed.press(TITLE, 'Review design');
    await feed.type('', 'Larger total');
    const renewed = design('d2');
    feed.conversations.lead = [asked, said('m-d1', { suggestion: { ...design('d1'), state: 'expired', line: RENEWED_LINE } as Suggestion }), said('m-d2', { suggestion: renewed })];
    await feed.push([holder(renewed, { updatedAt: now }), thin]);
    assert.ok(feed.over(), 'still open');
    assert.equal(document.querySelectorAll('dialog[open]').length, 1);
    feed.server.answer = () => answered(renewed, 'Sent back');
    await feed.pressOver('Post comment');
    await feed.pressOver('Ask for revision');
    await feed.pressOver(/^Send back/);
    await settle();
    assert.equal(feed.asked.at(-1)!.path, '/api/sessions/lead/suggestions/d2/answer');
    assert.match(feed.asked.at(-1)!.body.text, /Larger total/);
  });
});

test('a design held on another computer is reviewed here like any other', async () => {
  await withFeed(async (feed) => {
    const card = design('d1');
    await show(feed, card, { runsOn: { id: 'other', name: 'Studio' } } as unknown as Partial<SessionView>);
    feed.server.answer = () => answered(card, 'Looks right');
    await feed.press(TITLE, 'Review design');
    assert.ok(!/Studio|Open it on|Read only/.test(feed.over()!.textContent!));
    await feed.pressOver('Looks right');
    await settle();
    assert.equal(feed.asked[0]!.path, '/api/sessions/lead/suggestions/d1/answer');
    assert.match(await feed.handled(TITLE), /Handled/);
  });
});

test('findings open their own review over the feed; what is submitted there settles the post', async () => {
  await withFeed(async (feed) => {
    feed.conversations.lead = [asked, said('r1', { roundFindings: round }), ending];
    await feed.push([reviewed, thin]);
    assert.ok(feed.post(ENDED)!.textContent!.includes('The total can differ from the receipt.'), 'the reviewer’s own summary');
    const at = where();
    await feed.press(ENDED, 'Review findings');
    assert.ok(feed.over()!.classList.contains('review-lightbox'));
    assert.ok(feed.over()!.querySelector('.card-stoplights'), 'drawn as over the conversation, not as a card of the page');
    assert.equal(where(), at);
    await feed.pressOver('View first finding');
    let refuse = true;
    feed.server.answer = () => (refuse ? { status: 409, body: { error: 'Those findings were already answered.' } } : { body: {} });
    await feed.pressOver('Submit review');
    await settle();
    assert.ok(feed.over(), 'refused, it stays open');
    assert.match(feed.over()!.textContent!, /Those findings were already answered\./);
    assert.ok(feed.post(ENDED), 'still there');
    refuse = false;
    await feed.pressOver('Submit review');
    await settle();
    assert.equal(feed.over(), null);
    assert.match(await feed.handled(ENDED), /Handled.*Review submitted · 1 fix requested/);
  });
});

test('a card answered in its post leaves the card’s own line as the receipt', async () => {
  await withFeed(async (feed) => {
    await show(feed, gate);
    feed.server.answer = () => {
      feed.conversations.lead = holds({ ...gate, state: 'answered', line: 'Chose: Publish' } as Suggestion);
      return answered(gate, 'Chose: Publish');
    };
    await feed.press('Publish the notice?', 'Publish');
    await feed.push([session('lead', 'Checkout', { updatedAt: now + MIN }), thin]);
    assert.equal(feed.post('Publish the notice?'), undefined);
    assert.match(await feed.handled('Publish the notice?'), /Handled.*Chose: Publish/);
  });
});

test('a card put away leaves without a receipt; refused, it is the same card, still there to answer, with the reason', async () => {
  await withFeed(async (feed) => {
    await show(feed, gate);
    feed.server.answer = () => ({ status: 409, body: { error: 'The run is on another step.' } });
    const drawn = feed.post('Publish the notice?')!.querySelector('.card-bare');
    const cancel = () => [...feed.post('Publish the notice?')!.querySelectorAll('button')].find((b) => /^Cancel/.test(b.textContent!))!;
    await act(async () => { cancel().click(); });
    await settle();
    assert.equal(feed.post('Publish the notice?')!.querySelector('.card-bare'), drawn, 'never drawn anew, so what was typed in it is there');
    assert.equal(feed.post('Publish the notice?')!.querySelector('[role=alert]')!.textContent, 'The run is on another step.');
    feed.server.answer = () => ({ body: {} });
    await act(async () => { cancel().click(); });
    await settle();
    assert.equal(feed.post('Publish the notice?'), undefined);
    assert.deepEqual([feed.toasts(), /handled/i.test(feed.text())], [['Checkout · Cancelled'], false]);
  });
});

test('a foreman’s question is a post although its session is on no list, and nothing else of that session is', async () => {
  await withFeed(async (feed) => {
    const card = { ...gate, id: 'q1', sessionId: 'fore', kind: 'foreman-question', title: 'Where does this go?', buttons: [{ id: 'answer', label: 'Answer' }],
      payload: { arrival: 'a', factory: 'f', factoryName: 'Transit', question: 'Where does this go?', firstLines: 'The line closes.', from: 'you', choices: [], projects: [], proposed: null } } as unknown as Suggestion;
    feed.conversations.fore = holds(card);
    const foreman = (patch: Partial<SessionView>) => session('fore', 'Foreman · Transit', { purpose: 'foreman', state: 'attention', note: 'Needs you · Where does this go?', filing: { projectId: 'shop', status: 'hidden', discarded: false }, ...patch } as Partial<SessionView>);
    await feed.push([foreman({ openCards: { suggestions: [{ id: 'q1', kind: 'foreman-question' }] } } as Partial<SessionView>), thin]);
    assert.equal(document.querySelectorAll('.feed-post').length, 2, 'one post for the question, one result');
    assert.ok(feed.post('Where does this go?'));
    await feed.push([foreman({ state: 'done', note: 'Routed' }), thin]);
    assert.equal(document.querySelectorAll('.feed-post').length, 1);
  });
});

test('a session that asked in words, on no card, is answered in the post', async () => {
  await withFeed(async (feed) => {
    feed.conversations.lead = [asked, said('w', { text: 'Which export should I use?' })];
    await feed.push([session('lead', 'Checkout', { state: 'attention', note: 'Needs you · Which export?' }), thin]);
    assert.ok(feed.post('Which export?')!.querySelector('textarea'), 'its box is open');
    await feed.type('Which export?', 'The nightly one');
    await feed.press('Which export?', 'Send reply');
    await settle();
    assert.deepEqual([feed.asked[0]!.path, feed.asked[0]!.body.text], ['/api/sessions/lead/reply', 'The nightly one']);
    assert.match(await feed.handled('Which export?'), /You replied · The nightly one/);
  });
});

test('a post says once what its card says: the counts, the question, and that it waits', async () => {
  const times = (text: string, part: string) => text.split(part).length - 1;
  const logged: string[] = [];
  const error = console.error;
  console.error = (...args: unknown[]) => void logged.push(args.map(String).join(' '));
  try {
    await withFeed(async (feed) => {
      await show(feed, verify);
      const text = feed.post('One claim failed')!.textContent!;
      for (const part of ['18,400 tokens', 'Quality check', 'The total is right until a reload.', 'could not try']) assert.equal(times(text, part), 1, part);
      assert.ok(!text.includes('Tried by'));
      await show(feed, { ...gate, title: 'Publish the notice?\n\nIt goes to every rider.', payload: { ...gate.payload, question: 'Publish the notice?\n\nIt goes to every rider.' } });
      const asks = feed.post('Publish the notice?')!.textContent!;
      assert.equal(times(asks, 'It goes to every rider.'), 1);
      assert.equal(times(asks, 'Publish the notice?'), 1);
      assert.ok(asks.includes('Decision') && !asks.includes('Waiting on you'));
    });
  } finally {
    console.error = error;
  }
  assert.deepEqual(logged.filter((line) => line.includes('empty string')), [], 'a picture on its way has no src, not an empty one');
});
