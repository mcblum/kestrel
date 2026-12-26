// A push of the workspace keeps a project's copy only while the whole of it is the same: which other computers have it
// changes on its own, and what may run there is judged by it (ui/src/followups/plan/usePlanComputers.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Project } from '@kestrel/agent-contract/core';
import { withDesktopDOM } from './desktop-dom.ts';

const state = (project: Partial<Project>) => ({
  machines: [], projects: [{ id: 'shop', name: 'Shop', folders: [], ...project }], groups: [], sessions: [], links: [], trees: { ungrouped: [] }, pins: [],
  archived: { sessions: [], projects: [], groups: [] }, workstreams: [], archivedWorkstreams: [], waits: [],
});

class FakeSocket {
  static last: FakeSocket | null = null;
  readyState = 1;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  constructor() { FakeSocket.last = this; }
  send(): void {}
  close(): void {}
}

test('a project another computer now has is taken from the push, and an equal one keeps its copy', async () => {
  await withDesktopDOM(async (vite) => {
    Object.assign(window, { __KESTREL__: { port: 1, token: 't' } });
    Object.assign(globalThis, { WebSocket: FakeSocket, fetch: async () => ({ ok: false, status: 404, json: async () => ({}), text: async () => '' }) });
    const { appStore } = await vite.ssrLoadModule('/src/store.ts');
    const push = (project: Partial<Project>) => FakeSocket.last!.onmessage!({ data: JSON.stringify({ type: 'state', state: state(project) }) });
    const shop = () => appStore.get().workspace!.projects[0]!;
    push({});
    const first = shop();
    push({});
    assert.equal(shop(), first);
    const alsoOn = [{ id: 'n1', name: 'Atlas', projectId: 'shop' }];
    push({ alsoOn });
    assert.deepEqual(shop().alsoOn, alsoOn);
  });
});
