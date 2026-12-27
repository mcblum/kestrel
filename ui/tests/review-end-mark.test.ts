// A findings card submitted here stays away until every copy this window holds of it is closed, however long another
// computer's copy takes, and one shown again is drawn (reviewLinks.ts `settleMark`, asides.ts `askToFixFindings`).
import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { reviewEndMark, shownReviewEnd, type ReviewEnd } from '@kestrel/agent-contract/reviews';

class FakeSocket {
  static last: FakeSocket;
  onmessage!: (event: { data: string }) => void;
  constructor() { FakeSocket.last = this; }
  push(data: unknown) { this.onmessage({ data: JSON.stringify(data) }); }
}
const requests: { path: string; respond: (response: unknown) => void }[] = [];
const g = globalThis as Record<string, unknown>;
g.window = { __KESTREL__: { port: 1, token: 't' }, location: { hash: '' }, addEventListener() {}, removeEventListener() {} };
g.WebSocket = FakeSocket;
g.fetch = (url: string) => new Promise((respond) => { requests.push({ path: new URL(url).pathname, respond }); });

const { appStore, setApp } = await import('../src/store.ts');
const { askToFixFindings } = await import('../src/asides.ts');

const round = { reviewer: 'Reviewer', reviewerId: 'rev', round: 1, rounds: 1, verdict: 'findings', final: true, summary: '',
  findings: [{ id: 'f1', priority: 'high', blocking: true, brief: 'One', refs: [] }, { id: 'f2', priority: 'low', brief: 'Two', refs: [] }] };
const open: ReviewEnd = { reviewer: 'Reviewer', reviewerId: 'rev', rounds: 1, card: 'round', at: 'v', state: 'open' };
const mark = reviewEndMark('end', open);
const messages = (end: ReviewEnd) => [{ id: 'round', roundFindings: round }, { id: 'end', reviewEnd: end }];
// The copies as the store holds them, laid in directly.
const store = { set: setApp as unknown as (patch: object) => void };
const details = (end: ReviewEnd) => store.set({ details: new Map([['s', { messages: messages(end) }]]) });
const row = (still: boolean) => store.set({ sessionsById: new Map([['s', { id: 's', openCards: still ? { reviews: [{ reviewerId: 'rev', cardId: 'round', endMark: mark }] } : {} }]]) });
const live = (end: ReviewEnd) => FakeSocket.last.push({ type: 'live', sessionId: 's', patch: { messages: messages(end) } });
const drawn = (end: ReviewEnd) => shownReviewEnd(messages(end) as never, appStore.get().putAway) !== null;
const submit = async (ids: string[], ok = true, end = open) => {
  const sending = askToFixFindings('s', 'round', ids);
  assert.equal(drawn(end), false, 'gone at the click');
  requests.shift()!.respond(ok ? { ok: true, status: 200, json: async () => ({ findings: [] }) } : { ok: false, status: 409, json: async () => ({ error: 'No.' }) });
  await sending;
};

beforeEach(() => { store.set({ putAway: new Set(), live: new Map() }); details(open); row(true); });

test('submitted findings stay away for as long as any copy still shows them open', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    live(open);
    await submit(['f1', 'f2']);
    mock.timers.tick(60_000);
    assert.equal(drawn(open), false, 'a slow copy never brings the card back');
    details({ ...open, state: 'closed' });
    assert.equal(drawn(open), false, 'the live copy is still open');
    live({ ...open, state: 'closed' });
    assert.equal(drawn(open), false, 'the row still lists it');
    row(false);
    assert.equal(appStore.get().putAway.has(mark), false, 'the mark goes once all of them say closed');
  } finally {
    mock.timers.reset();
  }
});

test('submitting some of the findings puts the card away too, and a refusal brings it back', async () => {
  await submit(['f1']);
  assert.equal(drawn(open), false);
  store.set({ putAway: new Set() });
  await submit(['f1'], false);
  assert.equal(drawn(open), true);
});

test('a card shown again a second time on another device is drawn, though this window never saw it closed', async () => {
  const once: ReviewEnd = { ...open, reopened: true, restores: 1 };
  details(once);
  await submit(['f1', 'f2'], true, once);
  assert.equal(drawn(once), false);
  const twice: ReviewEnd = { ...once, restores: 2 };
  details(twice);
  assert.equal(drawn(twice), true);
});

test('a card shown again on another device is drawn, though this window never saw it closed', async () => {
  await submit(['f1', 'f2']);
  const again: ReviewEnd = { ...open, reopened: true };
  details(again);
  assert.equal(drawn(again), true);
});
