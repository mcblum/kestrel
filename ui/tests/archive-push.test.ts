// What a workspace push says about archives to the window (issue 123): an archive another computer set back shows once,
// as a toast that stays until dismissed and opens the session; a session this window archived comes back with it; and
// an archive this window made is never announced twice. The pure step (shared/archiving.ts, `archivePush`), then the
// store end to end through a fake socket: the real push path, the real actions, no timers, no network.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { archivePush } from '@kestrel/navigation';
import type { ArchiveRefused, SessionView, WorkspaceState } from '@kestrel/agent-contract/core';
import type { ArchiveRefusalNotice } from '@kestrel/agent-contract/sidebar';

const REASON = 'A session under it is still working.';
const refused = (at: number): ArchiveRefused => ({ reason: REASON, by: 'Mac mini', at });

const session = (id: string, archiveRefused?: ArchiveRefused): SessionView =>
  ({ id, title: `Session ${id}`, filing: { projectId: null }, tags: [], updatedAt: 1, ...(archiveRefused ? { archiveRefused } : {}) }) as unknown as SessionView;

/** A workspace with `inSight` in the sidebar and `archived` under Archived; `top` delegated `child`. */
function ws(inSight: SessionView[], archived: SessionView[] = []): WorkspaceState {
  const ids = new Set(inSight.map((s) => s.id));
  return {
    projects: [],
    groups: [],
    sessions: inSight,
    links: ids.has('top') && ids.has('child') ? [{ id: 'l1', parentId: 'top', childId: 'child', kind: 'delegate' }] : [],
    trees: {},
    archived: { sessions: archived, projects: [], groups: [] },
    pins: [],
    workstreams: [],
    archivedWorkstreams: [],
    waits: [],
  } as unknown as WorkspaceState;
}

const none: ReadonlySet<string> = new Set();

// ---- the pure step ----------------------------------------------------------------------------------------------

test('the first push after load shows no set-back: what was there when the window opened is not news', () => {
  const news = archivePush(null, ws([session('a', refused(5))]), none);
  assert.deepEqual(news.refused, []);
  assert.deepEqual(news.archived, []);
});

test('a set-back arriving in a push is one notice naming the session, and the same push again is none', () => {
  const before = ws([session('a')]);
  const arrived = ws([session('a', refused(5))]);
  assert.deepEqual(archivePush(before, arrived, none).refused, [{ sessionId: 'a', title: 'Session a', ...refused(5) }]);
  // A reconnect keeps the held copy, so the replayed state is compared with it: nothing new.
  assert.deepEqual(archivePush(arrived, ws([session('a', refused(5))]), none).refused, []);
  // A later set-back of the same session (a later stamp) is news again.
  assert.equal(archivePush(arrived, ws([session('a', refused(9))]), none).refused.length, 1);
});

test('a set-back of a session this window archived brings it and the sessions under it back, whether or not a push showed them archived first', () => {
  const going = new Set(['top', 'child']);
  const inSight = ws([session('top'), session('child'), session('other')]);
  const setBack = ws([session('top', refused(5)), session('child'), session('other')]);
  // Straight from in sight to set back: the slice would otherwise hold them out of the sidebar for good.
  const direct = archivePush(inSight, setBack, going);
  assert.deepEqual([...direct.archiving], []);
  assert.deepEqual(direct.refused.map((r) => r.sessionId), ['top']);
  // Archived first: they left the slice then, and the set-back brings them back by the server's state alone.
  const archived = ws([session('other')], [session('top'), session('child')]);
  const first = archivePush(inSight, archived, going);
  assert.deepEqual([...first.archiving], []);
  assert.deepEqual(first.archived, [], 'its own click had the toast');
  assert.deepEqual(archivePush(archived, setBack, first.archiving).refused.map((r) => r.sessionId), ['top']);
});

test('a set-back of another session leaves this window’s archive in the slice, the same set', () => {
  const going = new Set(['other']);
  const news = archivePush(ws([session('top'), session('other')]), ws([session('top', refused(5)), session('other')]), going);
  assert.equal(news.archiving, going);
});

// ---- the store, end to end --------------------------------------------------------------------------------------

class FakeSocket {
  static last: FakeSocket | null = null;
  binaryType = '';
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    FakeSocket.last = this;
  }
  send(): void {}
  close(): void {}
}

const sent: { path: string; body: unknown }[] = [];
const g = globalThis as Record<string, unknown>;
g.window = { __KESTREL__: { port: 1, token: 't' }, location: { hash: '' }, addEventListener() {}, removeEventListener() {} };
g.WebSocket = FakeSocket;
let removedLeadPin = false;
g.fetch = async (url: string, init?: RequestInit) => {
  sent.push({ path: new URL(url).pathname, body: init?.body ? JSON.parse(String(init.body)) : null });
  if (new URL(url).pathname === '/api/workstreams/w') return { ok: true, status: 200, json: async () => ({ changed: true, unpinned: removedLeadPin }) };
  if (new URL(url).pathname.endsWith('/completion')) return { ok: true, status: 200, json: async () => ({ changed: ['top', 'child'] }) };
  return { ok: true, status: 204, json: async () => undefined };
};

const { appStore, actions, setApp, sidebarWorkspace } = await import('../src/store.ts');
const { toasts } = await import('../src/toasts.ts');

const shown: { id: number; message: string; undo?: () => unknown }[] = [];
const refusals: ArchiveRefusalNotice[] = [];
const dismissed: number[] = [];
let nextId = 100;
toasts.show = (message, undo) => {
  const id = nextId++;
  shown.push({ id, message, ...(undo ? { undo } : {}) });
  return id;
};
toasts.showArchiveRefusal = (notice) => void refusals.push(notice);
toasts.dismiss = (id) => void dismissed.push(id);

const push = (state: WorkspaceState) => FakeSocket.last!.onmessage!({ data: JSON.stringify({ type: 'state', state }) });
const reset = () => {
  shown.length = 0;
  refusals.length = 0;
  dismissed.length = 0;
  sent.length = 0;
};
const inSidebar = () => sidebarWorkspace(appStore.get())!.sessions.map((s) => s.id);

test('the store: no toast on the first push, one per set-back, and none when the same push comes twice', () => {
  reset();
  push(ws([session('a', refused(1)), session('b')]));
  assert.deepEqual(refusals, [], 'a set-back already there when the window opened');
  push(ws([session('a', refused(1)), session('b', refused(2))]));
  push(ws([session('a', refused(1)), session('b', refused(2))]));
  assert.deepEqual(refusals, [{ sessionId: 'b', title: 'Session b', ...refused(2) }]);
  assert.deepEqual(shown, []);
});

test('the store: a session this window archived on another computer leaves at the click, comes back with the set-back, and its toast goes', async () => {
  push(ws([session('top'), session('child'), session('other')]));
  reset();
  await actions.archive('session', 'top');
  assert.deepEqual(sent, [{ path: '/api/archive', body: { kind: 'session', id: 'top', archived: true } }]);
  assert.deepEqual(inSidebar(), ['other'], 'out of the sidebar at once, with the one under it');
  assert.equal(shown.length, 1);
  const own = shown[0]!;
  assert.match(own.message, /^Archived “Session top” and the session under it/);
  // The account draws it archived: not announced a second time.
  push(ws([session('other')], [session('top'), session('child')]));
  assert.equal(shown.length, 1);
  assert.deepEqual([...appStore.get().archiving], []);
  // Its computer set it back: back in the sidebar, the reason said once, and the "Archived" toast taken away.
  push(ws([session('top', refused(7)), session('child'), session('other')]));
  assert.deepEqual(inSidebar(), ['top', 'child', 'other']);
  assert.deepEqual(refusals.map((r) => [r.sessionId, r.reason, r.by]), [['top', REASON, 'Mac mini']]);
  assert.deepEqual(dismissed, [own.id]);
});

test('the store: a set-back arriving before any push showed the archive still brings the session back', async () => {
  push(ws([session('solo'), session('other')]));
  reset();
  await actions.archive('session', 'solo');
  assert.deepEqual(inSidebar(), ['other']);
  push(ws([session('solo', refused(8)), session('other')]));
  assert.deepEqual(inSidebar(), ['solo', 'other']);
  assert.deepEqual(refusals.map((r) => r.sessionId), ['solo']);
});

test('the store: Undo of an archive of a session elsewhere sends the same archive the other way, and is not announced', async () => {
  push(ws([session('far'), session('other')]));
  reset();
  await actions.archive('session', 'far');
  const own = shown[0]!;
  await own.undo!();
  assert.deepEqual(inSidebar(), ['far', 'other'], 'back at once');
  assert.deepEqual(sent.map((s) => s.body), [
    { kind: 'session', id: 'far', archived: true },
    { kind: 'session', id: 'far', archived: false },
  ]);
  // The account draws it in sight again: nothing more is said.
  push(ws([session('far'), session('other')]));
  assert.equal(shown.length, 1);
  assert.deepEqual(refusals, []);
});

test('the store: an archive another device made says so once, with Undo, and its set-back takes that toast away', () => {
  push(ws([session('x'), session('other')]));
  reset();
  push(ws([session('other')], [session('x')]));
  assert.deepEqual(shown.map((t) => t.message), ['Archived “Session x”']);
  push(ws([session('x', refused(9)), session('other')]));
  assert.deepEqual(dismissed, [shown[0]!.id]);
  assert.deepEqual(refusals.map((r) => r.sessionId), ['x']);
});

test('a sibling update keeps an unchanged review session, and a new reviewed commit replaces it', () => {
  const review = { key: 'pr-1', host: 'github' as const, number: 1, sha: 'first', url: 'https://example.com/pr/1' };
  const reviewing = { ...session('reviewer'), review };
  const sibling = session('sibling');
  push(ws([reviewing, sibling]));
  const held = appStore.get().sessionsById.get(reviewing.id);
  push(ws([reviewing, { ...sibling, note: 'Reading files' }]));
  assert.equal(appStore.get().sessionsById.get(reviewing.id), held);
  push(ws([{ ...reviewing, review: { ...review, sha: 'second' } }, sibling]));
  assert.notEqual(appStore.get().sessionsById.get(reviewing.id), held);
});


test('Undo reopens exactly the sessions marked by the completion action', async () => {
  push(ws([session('top'), session('child')]));
  reset();
  await actions.setSessionComplete('top', true);
  assert.equal(shown[0]?.message, 'Marked “Session top” and 1 sub-session complete');
  await shown[0]!.undo!();
  const bodies = sent.map(s => s.body as { requestId: string });
  assert.ok(bodies.every(b => b.requestId));
  assert.notEqual(bodies[0]!.requestId, bodies[1]!.requestId);
  assert.deepEqual(bodies.map(({ requestId, ...body }) => body), [{ complete: true }, { complete: false, only: ['top', 'child'] }]);
  assert.equal(shown.length, 1);
});

test('completion feedback follows workstream visibility and explains a pinned lead', async () => {
  const state = ws([session('top')]);
  state.workstreams.push({ id: 'w', name: 'Delivery', objective: '', createdAt: 0, sessionIds: ['top'] });
  push(state);
  reset();
  await actions.setWorkstreamStatus('w', 'complete');
  assert.equal(shown[0]?.message, 'Marked “Delivery” complete');
  await shown[0]!.undo!();
  assert.equal(shown.length, 1);
  reset();
  await actions.setWorkstreamStatus('w', 'active');
  assert.equal(shown.length, 0);
  const tabs = appStore.get().tabs;
  try {
    setApp({ tabs: { ...tabs, sidebar: { ...tabs.sidebar, showCompleted: true } } });
    await actions.setWorkstreamStatus('w', 'complete');
    assert.equal(shown.length, 0);
  } finally {
    setApp({ tabs });
  }
  push({ ...state, pins: [{ kind: 'session', id: 'top', pinnedAt: 1 }] });
  push({ ...state, workstreams: state.workstreams.map(w => ({ ...w, status: 'complete' })) });
  assert.equal(shown.length, 0, 'a workspace push does not announce another actor’s completion');
  removedLeadPin = true;
  try {
    await actions.setWorkstreamStatus('w', 'complete');
  } finally { removedLeadPin = false; }
  assert.match(shown[0]!.message, /removed it from Pinned/);
  assert.ok(shown[0]?.undo);
});

test('session completion explains a pin and reopening is silent', async () => {
  const state = ws([session('top')]);
  state.pins.push({ kind: 'session', id: 'top', pinnedAt: 1 });
  push(state);
  reset();
  await actions.setSessionComplete('top', true);
  assert.match(shown[0]!.message, /stays in Pinned/);
  assert.ok(shown[0]?.undo);
  reset();
  await actions.setSessionComplete('top', false);
  assert.equal(shown.length, 0);
});

test('completion stays quiet when the Sessions completed list keeps a projectless row visible', async () => {
  const tabs = appStore.get().tabs;
  try {
    setApp({ tabs: { ...tabs, sidebar: { ...tabs.sidebar, showCompletedSessions: true } } });
    push(ws([session('top')]));
    reset();
    await actions.setSessionComplete('top', true);
    assert.equal(shown.length, 0);
  } finally {
    setApp({ tabs });
  }
});

test('bulk archive Undo covers a descendant and skips a refused or previously archived member', async () => {
  const state = ws([session('top'), session('child'), session('refused')], [session('prior')]);
  state.workstreams.push({ id: 'w', name: 'Delivery', objective: '', createdAt: 0, sessionIds: ['top', 'prior', 'refused'] });
  push(state);
  reset();
  const previous = g.fetch;
  try {
    g.fetch = async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      sent.push({ path: new URL(url).pathname, body });
      if (body.id === 'refused') return { ok: false, status: 409, json: async () => ({ error: 'Still working' }) };
      if (body.receipt) return { ok: true, status: 200, json: async () => ({ changed: ['top', 'child'] }) };
      return { ok: true, status: 204 };
    };
    await actions.archiveWorkstreamAndSessions('w');
    assert.match(shown.at(-1)!.message, /2 sessions/);
    sent.length = 0;
    await shown.at(-1)!.undo!();
    assert.deepEqual(sent.map(s => s.body), [
      { archived: false },
      { kind: 'session', id: 'top', archived: false, exactRestore: true },
      { kind: 'session', id: 'child', archived: false, exactRestore: true },
    ]);
  } finally {
    g.fetch = previous;
  }
});

test('only the automatic retry reuses the completion request ID', async () => {
  const previous = g.fetch;
  const ids: string[] = [];
  try {
    g.fetch = async (_url: string, init: RequestInit) => {
      ids.push(JSON.parse(String(init.body)).requestId);
      if (ids.length < 3) throw new TypeError('Connection closed');
      return { ok: true, status: 200, json: async () => ({ changed: ['top'] }) };
    };
    reset();
    await actions.setSessionComplete('top', true);
    assert.equal(shown.length, 0);
    await actions.setSessionComplete('top', true);
    assert.equal(ids.length, 3);
    assert.equal(ids[0], ids[1]);
    assert.notEqual(ids[1], ids[2]);
    assert.ok(shown[0]?.undo);
  } finally {
    g.fetch = previous;
  }
});

test('archiving a session selection offers one Undo for all successful writes', async () => {
  push(ws([session('a'), session('b'), session('blocked')]));
  reset();
  const previous = g.fetch;
  try {
    g.fetch = async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      if (url.endsWith('/api/archive/plan')) return { ok: true, status: 200, json: async () => ({ plans: Object.fromEntries(body.ids.map((id: string) => [id, [id]])) }) };
      sent.push({ path: new URL(url).pathname, body });
      if (body.id === 'blocked') return { ok: false, status: 409, json: async () => ({ error: 'Still working' }) };
      return { ok: true, status: 200, json: async () => ({ changed: [body.id] }) };
    };
    await actions.archiveSelectedSessions(['a', 'blocked', 'b']);
    const undoable = shown.filter(toast => toast.undo);
    assert.equal(undoable.length, 1);
    assert.equal(undoable[0]!.message, 'Archived 2 sessions');
    sent.length = 0;
    await undoable[0]!.undo!();
    assert.deepEqual(sent.map(request => request.body), ['a', 'b'].map(id => ({ kind: 'session', id, archived: false, exactRestore: true })));
  } finally {
    g.fetch = previous;
  }
});
