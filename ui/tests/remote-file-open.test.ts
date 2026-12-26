// Show in Finder and Open in for one file of a session (store.ts `revealFile`, `openInApp`): for a session another
// computer runs, in sight or archived, the server is asked for a copy and a toast says so; for one here nothing changes.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { SessionView, WorkspaceState } from '@kestrel/agent-contract/core';

const sent: { path: string; body: unknown }[] = [];
const revealed: string[] = [];
let refusal: string | null = null;
const g = globalThis as Record<string, unknown>;
g.window = { __KESTREL__: { port: 1, token: 't' }, kestrelShell: { reveal: async (path: string) => void revealed.push(path) }, location: { hash: '' }, addEventListener() {}, removeEventListener() {} };
g.WebSocket = class {};
g.fetch = async (url: string, init?: RequestInit) => {
  sent.push({ path: new URL(url).pathname, body: JSON.parse(String(init?.body)) });
  return refusal ? { ok: false, status: 409, json: async () => ({ error: refusal }) } : { ok: true, status: 204, json: async () => undefined };
};

const { actions, setApp } = await import('../src/store.ts');
const { toasts } = await import('../src/toasts.ts');
const shown: string[] = [];
toasts.show = (message) => shown.push(message);

const session = (id: string, runsOn?: string) => ({ id, title: id, ...(runsOn ? { runsOn } : {}) }) as unknown as SessionView;
beforeEach(() => {
  sent.length = revealed.length = shown.length = 0;
  refusal = null;
  setApp({
    sessionsById: new Map([['here', session('here')], ['there', session('there', 'mini')]]),
    workspace: { machines: [{ id: 'mini', name: 'Mac mini' }], archived: { sessions: [session('old', 'mini')], projects: [], groups: [] } } as unknown as WorkspaceState,
  });
});

for (const id of ['there', 'old']) {
  test(`a file of the session “${id}” on another computer is shown from a copy, which a toast says it is`, async () => {
    await actions.revealFile('/work/usage.csv', id);
    assert.deepEqual(sent, [{ path: `/api/sessions/${id}/reveal-file`, body: { path: '/work/usage.csv' } }]);
    assert.deepEqual(revealed, [], 'never whatever this computer has at that path');
    assert.deepEqual(shown, ['This is a read-only copy. The file itself is on Mac mini.']);
  });
}

test('a refusal there is not announced as a copy', async () => {
  refusal = 'That path is outside this session’s folder.';
  await actions.openInApp('there', 'open-file', { path: 'a.txt', editor: 'zed' });
  assert.equal(shown.some((m) => m.includes('read-only copy')), false);
});

test('a file of a session here is shown where it is, with no toast', async () => {
  await actions.revealFile('/work/usage.csv', 'here');
  assert.deepEqual([revealed, sent, shown], [['/work/usage.csv'], [], []]);
  await actions.openInApp('here', 'open-file', { path: 'a.txt', editor: 'zed' });
  assert.deepEqual([sent.length, shown], [1, []]);
});
