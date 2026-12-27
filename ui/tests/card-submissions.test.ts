import assert from 'node:assert/strict';
import { test } from 'node:test';

class FakeSocket {
  static last: FakeSocket;
  onmessage!: (event: { data: string }) => void;

  constructor() {
    FakeSocket.last = this;
  }

  push(messages: unknown[]) {
    this.onmessage({ data: JSON.stringify({ type: 'live', sessionId: 'remote', patch: { messages } }) });
  }
}

const requests: { path: string; body: unknown; respond: (response: Partial<Response>) => void }[] = [];
const g = globalThis as Record<string, unknown>;
g.window = { __KESTREL__: { port: 1, token: 't' }, location: { hash: '' }, addEventListener() {}, removeEventListener() {} };
g.WebSocket = FakeSocket;
g.fetch = (url: string, init?: RequestInit) => new Promise<Partial<Response>>((respond) => {
  requests.push({ path: new URL(url).pathname, body: init?.body ? JSON.parse(String(init.body)) : null, respond });
});

const { actions, appStore } = await import('../src/store.ts');
const { suggestionActions } = await import('../src/suggestionsApi.ts');
const submissions = () => [...appStore.get().cardSubmissions.values()];
const refusal = { ok: false, status: 409, json: async () => ({ error: 'Try again.' }) };

test('an input decision locks both entry points until the remote card updates', async () => {
  const answer = { optionId: 'allow' };
  const sending = actions.answer('remote', 'approval', answer);
  assert.deepEqual(submissions(), [{ optionId: 'allow', sent: false }]);
  await actions.answerHere('remote', 'approval', { optionId: 'deny' });
  assert.equal(requests.length, 1);
  const request = requests.shift()!;
  assert.equal(request.path, '/api/sessions/remote/answer');
  assert.deepEqual(request.body, { requestId: 'approval', ...answer });
  request.respond({ ok: true, status: 204 });
  await sending;
  assert.deepEqual(submissions(), [{ optionId: 'allow', sent: true }]);
  await actions.answer('remote', 'approval', answer);
  assert.equal(requests.length, 0);

  FakeSocket.last.push([{ id: 'message', input: { id: 'approval' } }]);
  assert.equal(submissions().length, 1);
  FakeSocket.last.push([{ id: 'message', input: { id: 'approval', resolved: 'Allowed' } }]);
  assert.deepEqual(submissions(), []);
});

test('a refused question unlocks the card, and a retry can settle before its HTTP response', async () => {
  const answer = { text: 'My answer', answers: { Question: 'My answer' } };
  const sending = actions.answer('remote', 'question', answer);
  requests.shift()!.respond(refusal);
  await sending;
  assert.deepEqual(submissions(), []);
  assert.equal(appStore.get().error, 'Try again.');

  const retry = actions.answer('remote', 'question', answer);
  const request = requests.shift()!;
  assert.deepEqual(request.body, { requestId: 'question', ...answer });
  FakeSocket.last.push([{ id: 'question-message', input: { id: 'question', resolved: 'My answer' } }]);
  request.respond({ ok: true, status: 204 });
  await retry;
  assert.deepEqual(submissions(), []);
});

test('an Autopilot submission blocks repeat answers, and its ticks can be retried on refusal', async () => {
  const send = () => suggestionActions.answer('remote', 'autopilot', 'on', undefined, ['merge', 'watch']);
  const sending = send();
  assert.deepEqual(submissions(), [{ optionId: 'on', sent: false }]);
  await send();
  assert.equal(appStore.get().putAway.has('autopilot'), false);
  assert.equal(requests.length, 1);
  requests.shift()!.respond(refusal);
  await sending;
  assert.deepEqual(submissions(), []);

  const retry = send();
  const request = requests.shift()!;
  assert.equal(request.path, '/api/sessions/remote/suggestions/autopilot/answer');
  assert.deepEqual(request.body, { button: 'on', toggles: ['merge', 'watch'] });
  const suggestion = { id: 'autopilot', state: 'answered' };
  request.respond({ ok: true, status: 200, json: async () => ({ suggestion }) });
  await retry;
  assert.equal(appStore.get().putAway.has('autopilot'), true);
  assert.deepEqual(submissions(), [{ optionId: 'on', sent: true }]);
  FakeSocket.last.push([{ id: 'suggestion-message', suggestion }]);
  assert.deepEqual(submissions(), []);
});

test('a dismiss puts the suggestion away immediately and brings it back on delivery failure', async () => {
  const dismissing = suggestionActions.dismiss('remote', 'dismissible');
  assert.equal(appStore.get().putAway.has('dismissible'), true);
  await suggestionActions.answer('remote', 'dismissible', 'on');
  assert.equal(requests.length, 1);
  requests.shift()!.respond(refusal);
  await dismissing;
  assert.equal(appStore.get().putAway.has('dismissible'), false);
  assert.deepEqual(submissions(), []);
});

test('a server response that leaves a suggestion open releases its controls', async () => {
  const sending = suggestionActions.answer('remote', 'design', 'talk');
  assert.equal(submissions().length, 1);
  requests.shift()!.respond({ ok: true, status: 200, json: async () => ({ suggestion: { id: 'design', state: 'open' } }) });
  await sending;
  assert.deepEqual(submissions(), []);
});

test('close puts away a pending fix without sending a competing answer', async () => {
  const sending = suggestionActions.answer('remote', 'checks', 'fix');
  await suggestionActions.dismiss('remote', 'checks');
  assert.equal(appStore.get().putAway.has('checks'), true);
  assert.equal(requests.length, 1);
  const request = requests.shift()!;
  assert.deepEqual(request.body, { button: 'fix' });
  const suggestion = { id: 'checks', state: 'answered' };
  FakeSocket.last.push([{ id: 'checks-message', suggestion }]);
  request.respond({ ok: true, status: 200, json: async () => ({ suggestion }) });
  await sending;
  assert.deepEqual(submissions(), []);
});

test('Dismissing a next step sends only the card id and cancellation and waits for the owner', async () => {
  const cancel = () => actions.cancelNextStep('remote', 'next-1');
  const first = cancel();
  const request = requests.shift()!;
  assert.equal(request.path, '/api/sessions/remote/answer');
  assert.deepEqual(request.body, { requestId: 'next-1', cancelled: true });
  request.respond(refusal);
  await first;
  assert.deepEqual(submissions(), []);
  const second = cancel();
  requests.shift()!.respond({ ok: true, status: 204 });
  await second;
  await cancel();
  assert.equal(requests.length, 0);
  assert.equal(submissions()[0]?.sent, true);
  FakeSocket.last.push([{ id: 'next-1', next: { done: true, cancelled: true, replies: ['Go'] } }]);
  assert.deepEqual(submissions(), []);
});

test('each pending reply lasts through unrelated updates until its own user message arrives', async () => {
  const pending = () => appStore.get().pendingReplies.get('remote')?.map(r => r.text) ?? [];
  const previous = { id: 'earlier', author: 'you', text: 'Again' };
  FakeSocket.last.push([previous]);
  const first = actions.reply('remote', 'Again');
  const second = actions.reply('remote', 'Again');
  const refused = actions.reply('remote', 'No');
  assert.deepEqual(pending(), ['Again', 'Again', 'No']);
  FakeSocket.last.push([previous, { id: 'agent', author: 'agent', text: 'Again' }]);
  const accepted = { ok: true, status: 200, json: async () => ({ outcome: 'sent' }) };
  requests.shift()!.respond(accepted);
  assert.equal(await first, true);
  assert.deepEqual(pending(), ['Again', 'Again', 'No']);
  const echo = { ...previous, id: 'first' };
  FakeSocket.last.push([echo]);
  FakeSocket.last.push([previous, echo]);
  assert.deepEqual(pending(), ['Again', 'No']);
  FakeSocket.last.push([{ ...previous, id: 'second' }]);
  requests.shift()!.respond(accepted);
  requests.shift()!.respond(refusal);
  assert.equal(await second, true);
  assert.equal(await refused, false);
  assert.deepEqual(pending(), []);
});

test('a queued reply hands off to the queue, even if the queue arrives after the response', async () => {
  const reply = actions.reply('remote', '', {}, { draftId: 'draft', attachments: ['photo'] });
  requests.shift()!.respond({ ok: true, status: 200, json: async () => ({ outcome: 'queued' }) });
  assert.equal(await reply, 'queued');
  assert.equal(appStore.get().pendingReplies.get('remote')?.[0]?.files, 1);
  FakeSocket.last.onmessage({ data: JSON.stringify({ type: 'live', sessionId: 'remote',
    patch: { queue: { held: true, items: [{ id: 'one', text: '', attachments: [{ name: 'photo' }] }] } } }) });
  assert.equal(appStore.get().pendingReplies.has('remote'), false);
});

test('an imported claude.ai reply stays visible until accepted, then clears without an echo in the original chat', async () => {
  const pushChat = (continuedAt?: number) => FakeSocket.last.onmessage({ data: JSON.stringify({
    type: 'state', state: { projects: [], groups: [], trees: {}, links: [],
      sessions: [{ id: 'chat', importedFrom: { origin: 'Claude', at: 1, continuedAt } }] },
  }) });
  pushChat();
  const reply = actions.reply('chat', 'Carry this on');
  assert.equal(appStore.get().pendingReplies.get('chat')?.[0]?.text, 'Carry this on');
  // The linked session can be announced before the HTTP request resolves.
  pushChat(2);
  requests.shift()!.respond({ ok: true, status: 200, json: async () => ({ outcome: 'sent' }) });
  assert.equal(await reply, true);
  assert.equal(appStore.get().pendingReplies.has('chat'), false);
});

test('a suggestion whose work failed is drawn again and can be answered again, though it was put away at the answer', async () => {
  const { suggestionMark } = await import('@kestrel/agent-contract/core');
  const shown = (suggestion: { id: string; reopened?: number }) => !appStore.get().putAway.has(suggestionMark(suggestion));
  const card = { id: 'entry', state: 'open' };
  FakeSocket.last.push([{ id: 'suggestion-entry', suggestion: card }]);
  const answer = async () => {
    const sending = suggestionActions.answer('remote', 'entry', 'open');
    requests.shift()!.respond({ ok: true, status: 200, json: async () => ({ suggestion: { id: 'entry', state: 'answered', working: true } }) });
    await sending;
  };
  await answer();
  assert.equal(shown(card), false);
  // The window never saw it answered: only open, then open again.
  const again = { ...card, line: 'The pull request was not opened: no access', reopened: 5 };
  FakeSocket.last.push([{ id: 'suggestion-entry', suggestion: again }]);
  assert.equal(shown(again), true);
  assert.deepEqual(submissions(), []);
  await answer();
  assert.equal(shown(again), false);
  FakeSocket.last.push([{ id: 'suggestion-entry', suggestion: again }]);
  assert.equal(shown(again), false, 'an old copy of that opening does not bring it back');
  assert.equal(submissions().length, 1);
  const third = { ...again, reopened: 9 };
  FakeSocket.last.push([{ id: 'suggestion-entry', suggestion: third }]);
  assert.equal(shown(third), true);
  assert.deepEqual(submissions(), []);
});
