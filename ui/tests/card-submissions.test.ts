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

test('an Autopilot submission blocks answer and dismiss clicks, and its ticks can be retried on refusal', async () => {
  const send = () => suggestionActions.answer('remote', 'autopilot', 'on', undefined, ['merge', 'watch']);
  const sending = send();
  assert.deepEqual(submissions(), [{ optionId: 'on', sent: false }]);
  await send();
  await suggestionActions.dismiss('remote', 'autopilot');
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
