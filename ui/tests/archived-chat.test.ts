// A run's archived chat is read on any computer of the account (account-sessions.md, "Archived sessions are held"):
// a session archived on another computer is reached as archived, never "available only on" that computer, and its
// page loads the conversation, saying why when it cannot instead of loading for ever.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { act, createElement as h } from 'react';
import { withDesktopDOM } from './desktop-dom.ts';

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

test('a session archived on another computer is reached as archived, and one not listed here opens as a session', async () => {
  await withDesktopDOM(async (vite) => {
    Object.assign(window, { __KESTREL__: { port: 1, token: 't' } });
    Object.assign(globalThis, { WebSocket: class { close() {} send() {} } });
    const { sessionReachOf } = await vite.ssrLoadModule('/src/components/RunReport.tsx');
    const owner = { name: 'Mac mini', here: false };
    assert.deepEqual(sessionReachOf({ archived: { runsOn: 'mini-1' }, live: false }, 's1', owner), { kind: 'archived', id: 's1' });
    assert.deepEqual(sessionReachOf({ archived: { runsOn: null }, live: false }, 's1', owner), { kind: 'archived', id: 's1' });
    assert.deepEqual(sessionReachOf({ live: true }, 's1', owner), { kind: 'live', id: 's1' });
    // Not listed here yet: opened in the normal session view, which reads it from the computer that holds it.
    assert.deepEqual(sessionReachOf({ live: false }, 's1', owner), { kind: 'live', id: 's1' });
  });
});

test('the archived chat of a session on another computer loads, says why a load failed, and says when that computer did not answer', async () => {
  const realFetch = globalThis.fetch;
  after(() => { globalThis.fetch = realFetch; });
  await withDesktopDOM(async (vite, root) => {
    Object.assign(window, { __KESTREL__: { port: 1, token: 't' } });
    // The store's socket, so the test pushes the workspace the way the server does.
    let socket: { onmessage: ((event: { data: unknown }) => void) | null } | null = null;
    Object.assign(globalThis, { WebSocket: class { onmessage = null; constructor() { socket = this; } close() {} send() {} } });
    const w = window as unknown as Record<string, unknown>;
    Object.assign(globalThis, { MouseEvent: w.MouseEvent ?? class {}, Element: w.Element, HTMLElement: w.HTMLElement });
    const asked: string[] = [];
    let answer: () => Response = () => Response.json({ error: 'Kestrel Connect is not connected.' }, { status: 409 });
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/sessions/s1')) { asked.push(url.replace(/^.*\/api/, '/api')); return answer(); }
      return Response.json({}, { status: 404 });
    }) as typeof fetch;
    const { ArchivedChat } = await vite.ssrLoadModule('/src/components/ArchivedChat.tsx');
    await vite.ssrLoadModule('/src/store.ts');
    const session = { id: 's1', title: 'Kestrel provider compatibility', runsOn: 'mini-1', state: 'done', filing: { projectId: null }, tags: [], updatedAt: 1 };
    const state = { projects: [], groups: [], sessions: [], links: [], trees: {}, archived: { sessions: [session], projects: [], groups: [] }, pins: [], workstreams: [], archivedWorkstreams: [], waits: [] };
    await act(async () => socket!.onmessage!({ data: JSON.stringify({ type: 'state', state }) }));
    await act(() => root.render(h(ArchivedChat, { sessionId: 's1', from: null, machine: 'Mac mini', back: { label: 'Run report', open: () => {} } })));
    await settle();

    // Asked of the server, which reads it from the account's copy and that computer; a refusal is shown, not "Loading".
    assert.deepEqual(asked, ['/api/sessions/s1']);
    assert.equal(document.body.textContent?.includes('Loading conversation'), false);
    const alert = document.querySelector('[role="alert"]')!;
    assert.match(alert.textContent!, /could not be loaded: Kestrel Connect is not connected\./);
    assert.equal(document.body.textContent?.includes('available only on'), false);

    // Try again asks that computer afresh; it did not answer and nothing is kept here: said so, with Try again.
    answer = () => Response.json({ session, messages: [], remote: { machine: { id: 'mini-1', name: 'Mac mini' }, current: false, reachable: false, asOf: null } });
    await act(async () => (alert.querySelector('button') as HTMLButtonElement).click());
    await settle();
    assert.equal(asked.at(-1), '/api/sessions/s1?again=1');
    assert.equal(document.querySelector('[role="alert"]'), null);
    assert.ok(document.querySelector('.remote-as-of[role="status"] button'));
    assert.match(document.querySelector('.archived-chat-body')!.textContent!, /No copy of this conversation is on this computer, and Mac mini did not answer\./);
  });
});
