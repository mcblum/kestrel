// A card cancelled, stopped or closed here leaves at the click, comes back with the reason when it is refused, and a late
// answer is settled from what the computer holding it shares, never shown as a failure of something that worked.
import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { reviewEndMark, type ReviewEnd } from '@kestrel/agent-contract/reviews';

class FakeSocket { onmessage!: (event: { data: string }) => void; }
interface Asked { path: string; body: Record<string, unknown>; answer: (status: number, body?: unknown) => Promise<void> }
const requests: Asked[] = [];
const g = globalThis as Record<string, unknown>;
g.window = { __KESTREL__: { port: 1, token: 't' }, location: { hash: '' }, addEventListener() {}, removeEventListener() {} };
g.WebSocket = FakeSocket;
/** Lets every promise that can go on do so; the timers stay where the test put them. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
g.fetch = (url: string, init?: { body?: string }) => new Promise((respond) => {
  requests.push({ path: new URL(url).pathname, body: init?.body ? JSON.parse(init.body) : {}, answer: (status, body = {}) => { respond({ ok: status < 300, status, json: async () => body }); return settle(); } });
});

const { appStore, setApp } = await import('../src/store.ts');
const { LATE_WAITS_MS, REFUSED_WAIT_MS } = await import('../src/cards/cardLeaving.ts');
const { cancelWorkflow, skipWorkflow, stopReview, workflowCancelledMark, reviewStoppedMark } = await import('../src/cards/workflowCancel.ts');
const { reviewEndActions } = await import('../src/reviewLinks.ts');
const { suggestionActions } = await import('../src/suggestionsApi.ts');
const { toasts } = await import('../src/toasts.ts');

const store = { set: setApp as unknown as (patch: object) => void };
const flow = { id: 'w1', reviewerId: 'rev', index: 0, status: 'working', line: '', choices: {} } as never;
const other = { id: 'w2', index: 0, status: 'working', line: '', choices: {} };
const flows = (...prWorkflows: unknown[]) => store.set({ sessionsById: new Map([['s', { id: 's', prWorkflows }]]) });
const reviewing = (on: boolean) => store.set({ live: new Map([['s', on ? { activeReview: { reviewerId: 'rev', round: 1, rounds: 3, phase: 'reviewing' } } : {}]]) });
const away = (mark: string) => appStore.get().putAway.has(mark);
const cancelled = workflowCancelledMark('s', flow);
const stopped = reviewStoppedMark('s', 'rev');
const late = (r: Asked) => r.answer(504, { error: 'Desk did not answer in time.' });

const timed = (name: string, body: () => Promise<void>) => test(name, async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try { await body(); } finally { mock.timers.reset(); }
});
beforeEach(() => { requests.length = 0; store.set({ putAway: new Set(), error: null, details: new Map(), cardSubmissions: new Map() }); flows(flow, other); reviewing(true); });

timed('a cancelled workflow and its review go at the click, and their marks once no copy shows them', async () => {
  const done = cancelWorkflow('s', flow);
  assert.deepEqual([away(cancelled), away(stopped)], [true, true], 'gone before anything answered');
  assert.equal(away(workflowCancelledMark('s', other as never)), false, 'its other workflow stays');
  assert.deepEqual(requests[0]!.body, { action: 'cancel', workflowId: 'w1' });
  await requests[0]!.answer(204);
  assert.equal(await done, true);
  mock.timers.tick(120_000);
  assert.equal(away(cancelled), true, 'the slow copy still lists it');
  flows(other);
  assert.equal(away(cancelled), false);
  assert.equal(away(stopped), true, 'its review is still ending');
  reviewing(false);
  assert.equal(away(stopped), false);
  assert.equal(appStore.get().error, null);
});

timed('a refused cancel brings the card and its review back with the reason, at once', async () => {
  const done = cancelWorkflow('s', flow);
  await requests[0]!.answer(409, { error: 'This workflow has already finished.' });
  assert.equal(await done, false);
  assert.deepEqual([away(cancelled), away(stopped)], [false, false]);
  assert.match(JSON.stringify(appStore.get().error), /already finished/);
});

timed('a late answer of a cancel that was saved is settled by the holder’s own state', async () => {
  const done = cancelWorkflow('s', flow);
  await late(requests[0]!);
  assert.equal(away(cancelled), true);
  flows(other);
  assert.equal(await done, true);
  assert.equal(requests.length, 1);
  assert.equal(appStore.get().error, null);
});

timed('a late answer is asked again, the same way, until it is answered', async () => {
  const done = cancelWorkflow('s', flow);
  await late(requests[0]!);
  mock.timers.tick(LATE_WAITS_MS[0]!);
  await settle();
  assert.deepEqual(requests[1]!.body, requests[0]!.body);
  await requests[1]!.answer(503, { error: 'Desk cannot be reached.' });
  mock.timers.tick(LATE_WAITS_MS[1]!);
  await settle();
  await requests[2]!.answer(204);
  assert.equal(await done, true);
  assert.equal(away(cancelled), true);
});

timed('one never answered, whose workflow is still there, comes back and says so', async () => {
  const done = cancelWorkflow('s', flow);
  for (const [i, wait] of LATE_WAITS_MS.entries()) {
    await late(requests[i]!);
    assert.equal(away(cancelled), true);
    mock.timers.tick(wait);
    await settle();
  }
  assert.equal(await done, false);
  assert.equal(requests.length, LATE_WAITS_MS.length);
  assert.equal(away(cancelled), false);
  assert.match(JSON.stringify(appStore.get().error), /did not answer in time/);
});

timed('a refusal after a late answer waits for the holder’s state before it is believed', async () => {
  const again = async () => {
    const done = stopReview('s', 'rev');
    await late(requests.at(-1)!);
    mock.timers.tick(LATE_WAITS_MS[0]!);
    await settle();
    await requests.at(-1)!.answer(409, { error: 'This review has ended.' });
    assert.equal(away(stopped), true);
    return done;
  };
  // It ended: the first asking had worked.
  const saved = again();
  await settle(); await settle(); await settle();
  reviewing(false);
  assert.equal(await saved, true);
  assert.equal(appStore.get().error, null);
  reviewing(true);
  const refused = again();
  await settle(); await settle(); await settle();
  mock.timers.tick(REFUSED_WAIT_MS);
  assert.equal(await refused, false);
  assert.equal(away(stopped), false);
  assert.match(JSON.stringify(appStore.get().error), /has ended/);
});

timed('cancelled before Start it leaves at the click, and Undo shows it at once', async () => {
  let undo: (() => void) | undefined;
  const show = mock.method(toasts, 'show', (_text: string, action?: () => void) => { undo = action; });
  try {
    const done = skipWorkflow('s', flow);
    assert.equal(away(cancelled), true);
    await requests[0]!.answer(200, { workflowId: 'w1' });
    assert.equal(await done, true);
    undo!();
    assert.equal(away(cancelled), false);
    assert.deepEqual(requests[1]!.body, { workflowId: 'w1', skip: false });
  } finally { show.mock.restore(); }
});

timed('closing findings and dismissing a card settle a late answer the same way', async () => {
  const end: ReviewEnd = { reviewer: 'Reviewer', reviewerId: 'rev', rounds: 1, card: 'round', at: 'v', state: 'open' };
  const mark = reviewEndMark('end', end);
  const messages = (open: boolean) => store.set({ details: new Map([['s', { messages: [
    { id: 'end', reviewEnd: { ...end, state: open ? 'open' : 'closed' } },
    { id: 'card', suggestion: { id: 'sug', kind: 'followup', state: open ? 'open' : 'dismissed', sessionId: 's' } }] }]]) });
  messages(true);
  const cancelling = reviewEndActions.cancel('s', 'end', end);
  const dismissing = suggestionActions.dismiss('s', 'sug');
  assert.equal(away(mark), true);
  const [sug] = [...appStore.get().putAway].filter((m) => m !== mark);
  await late(requests[0]!);
  await late(requests[1]!);
  assert.deepEqual([away(mark), away(sug!)], [true, true]);
  messages(false);
  assert.equal(await cancelling, true);
  await dismissing;
  assert.equal(away(sug!), true, 'never brought back');
  assert.equal(appStore.get().error, null);
  assert.equal(requests.length, 2);
});

timed('a refused dismissal comes back', async () => {
  const dismissing = suggestionActions.dismiss('s', 'sug');
  assert.equal(appStore.get().putAway.size, 1);
  await requests[0]!.answer(409, { error: 'No.' });
  await dismissing;
  assert.equal(appStore.get().putAway.size, 0);
});
