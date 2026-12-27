// "Waiting for you" (design/waiting-rows): the title of a row that waits on the user takes `waits-title`, from the
// row's state (status.ts, `rowWaits`), and nothing else does. Folded, a waiting session under a row lights it;
// unfolded, only a row's own waiting counts. Rendered in a DOM with the real store fed by a workspace push.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { act, createElement as h } from 'react';
import type { SessionView, TreeNode, WorkspaceState } from '@kestrel/agent-contract/core';
import { withDesktopDOM } from './desktop-dom.ts';

const now = Date.now();
const session = (id: string, title: string, patch: Partial<SessionView> = {}): SessionView => ({
  id, title, agent: 'codex', state: 'done', note: '', startedIn: 'kestrel', startedFolderId: null, landedIn: null,
  worktreePath: null, branch: null, worktreeDiscarded: false, groupId: null, createdAt: now, updatedAt: now,
  filing: { projectId: 'kestrel', status: 'started', discarded: false }, folderId: null, tags: [], request: null,
  ...patch,
}) as SessionView;
const node = (s: SessionView, children: TreeNode[] = []): TreeNode => ({ sessionId: s.id, via: children.length || s.id === 'lead' ? null : 'delegate', movedFrom: null, children });

const lead = session('lead', 'Prepare the release');
const notes = session('notes', 'Review the release notes', { state: 'attention', note: 'Which changes?' });
const docs = session('docs', 'Update the setup guide');
const screens = session('screens', 'Choose screenshots', { state: 'attention', note: 'Keep both?' });
const busy = session('busy', 'Index project files', { state: 'running', note: 'Working…' });
const alone = session('alone', 'Approve the migration plan', { state: 'attention', note: 'Approve?' });
const grouped = session('grouped', 'Draft the changelog', { state: 'attention', note: 'Which?', groupId: 'g1' });
const failed = session('failed', 'Sign the build', { state: 'attention', note: 'Failed · it broke' });

function workspace(): WorkspaceState {
  return {
    machines: [],
    projects: [{ id: 'kestrel', name: 'Kestrel', folders: [] }],
    groups: [{ id: 'g1', name: 'Release work', projectId: 'kestrel' }],
    sessions: [lead, notes, docs, screens, busy, alone, grouped, failed],
    links: [
      { id: 'l1', parentId: 'lead', childId: 'notes', kind: 'delegate' },
      { id: 'l2', parentId: 'lead', childId: 'docs', kind: 'delegate' },
      { id: 'l3', parentId: 'docs', childId: 'screens', kind: 'delegate' },
    ],
    trees: { ungrouped: [node(lead, [{ ...node(notes), via: 'delegate' }, { ...node(docs, [{ ...node(screens), via: 'delegate' }]), via: 'delegate' }]), node(busy), node(alone), node(failed)], g1: [node(grouped)] },
    pins: [],
    archived: { projects: [], sessions: [], groups: [] },
    workstreams: [],
    archivedWorkstreams: [],
    waits: [],
  } as unknown as WorkspaceState;
}

class FakeSocket {
  static last: FakeSocket | null = null;
  readyState = 1;
  binaryType = '';
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() { FakeSocket.last = this; }
  send(): void {}
  close(): void {}
}

/** The titles, by text, that carry the sweep. */
const sweeping = () => [...document.querySelectorAll('.waits-title')].map((el) => el.textContent?.trim()).sort();
/** The sweep on a sidebar session row's title, if any. */
const rowTitle = (name: string) => [...document.querySelectorAll('.tree-row')]
  .find((row) => row.querySelector('.sidebar-row-target')?.getAttribute('aria-label') === name)
  ?.querySelector('.waits-title') ?? null;

test('waiting titles in the sidebar and the session table follow the row state and its fold', async () => {
  await withDesktopDOM(async (vite, root) => {
    Object.assign(window, { __KESTREL__: { port: 1, token: 't' } });
    Object.assign(globalThis, {
      WebSocket: FakeSocket,
      ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
      fetch: async () => ({ ok: false, status: 404, json: async () => ({ error: 'not here' }), text: async () => '' }),
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    });
    const { appStore } = await vite.ssrLoadModule('/src/store.ts');
    const { tabActions } = await vite.ssrLoadModule('/src/tabsStore.ts');
    const { Sidebar } = await vite.ssrLoadModule('/src/components/Sidebar.tsx');
    const { SessionTable } = await vite.ssrLoadModule('/src/pages/SessionTable.tsx');
    assert.ok(FakeSocket.last, 'the store connected');
    const push = (state: WorkspaceState) => act(() => {
      FakeSocket.last!.onmessage!({ data: JSON.stringify({ type: 'state', state }) });
      FakeSocket.last!.onmessage!({ data: JSON.stringify({ type: 'seen', seen: Object.fromEntries(state.sessions.map((s) => [s.id, now])) }) });
    });
    await push(workspace());

    // The project starts folded: its name carries the sweep for the sessions waiting in it, its letter does not.
    await act(() => root.render(h(Sidebar, { route: null, activeId: null, onSwitch: () => {} })));
    assert.deepEqual(sweeping(), ['Kestrel']);
    assert.ok(document.querySelector('.fold-label.waits-title'));
    assert.equal(document.querySelector('.repo-icon.waits-title, .waits-title .repo-icon'), null);

    // Open: the project carries none and each row says its own; the lead is open, so its children say theirs.
    await act(() => tabActions.toggleCollapsed('open:kestrel'));
    assert.deepEqual(sweeping(), ['Approve the migration plan', 'Choose screenshots', 'Draft the changelog', 'Review the release notes', 'Sign the build']);
    assert.equal(rowTitle('Prepare the release'), null, 'an open lead that does not wait carries none');
    assert.equal(rowTitle('Index project files'), null, 'working is not waiting');

    // Folded, the lead answers for the waiting sessions under it, however deep; its children are not drawn.
    await act(() => tabActions.toggleCollapsed('session:lead'));
    assert.ok(rowTitle('Prepare the release'));
    assert.equal(rowTitle('Review the release notes'), null);
    // A folded group's name answers for its sessions; the icon and chevron stay outside the clip.
    await act(() => tabActions.toggleCollapsed('g1'));
    const group = document.querySelector('.folder-name .waits-title');
    assert.equal(group?.textContent, 'Release work');
    assert.equal(group?.querySelector('svg'), null);

    // Unfolded again, the lead's inherited waiting clears; a lead that waits itself keeps it either way.
    await act(() => tabActions.toggleCollapsed('session:lead'));
    assert.equal(rowTitle('Prepare the release'), null);
    await push({ ...workspace(), sessions: workspace().sessions.map((s) => (s.id === 'lead' ? { ...s, state: 'attention', note: 'Ship it?' } : s)) });
    assert.ok(rowTitle('Prepare the release'), 'its own waiting, unfolded');
    await act(() => tabActions.toggleCollapsed('session:lead'));
    assert.ok(rowTitle('Prepare the release'), 'its own waiting, folded');
    // When the waiting ends, the sweep goes at once.
    await push(workspace());
    assert.ok(rowTitle('Prepare the release'), 'still folded over waiting children');
    await push({ ...workspace(), sessions: workspace().sessions.map((s) => (s.state === 'attention' ? { ...s, state: 'done', note: '' } : s)) });
    assert.deepEqual(sweeping(), []);
    // A sub-session whose turn is over but whose pull request card waits lights its folded parent in yellow. Everything
    // here has been looked at (`push`), which clears a green dot and never this one; settling the card does.
    const offered = { choices: { order: 'draft', ci: true, merge: false, pipeline: false, complete: false }, index: 0, status: 'working', line: '', awaitingStart: true };
    const settled = workspace().sessions.map((s) => (s.state === 'attention' ? { ...s, state: 'done', note: '' } : s)) as SessionView[];
    const leadDots = () => [...[...document.querySelectorAll('.tree-row')].find((row) => row.querySelector('.sidebar-row-target')?.getAttribute('aria-label') === 'Prepare the release')!.querySelectorAll('.status-dot')].map((el) => el.className);
    await push({ ...workspace(), sessions: settled.map((s) => (s.id === 'screens' ? { ...s, prWorkflows: [offered] } : s)) } as WorkspaceState);
    assert.deepEqual(leadDots(), ['status-dot amber']);
    assert.ok(rowTitle('Prepare the release'));
    await push({ ...workspace(), sessions: settled });
    assert.deepEqual(leadDots(), []);
    await push(workspace());

    // The class is on the title text only, never the row, the dot, the button that names it, or a rename box.
    for (const el of document.querySelectorAll('.waits-title')) {
      assert.ok(!el.classList.contains('tree-row') && !el.classList.contains('status-dot') && !el.classList.contains('sidebar-row-target'));
      assert.equal(el.querySelector('input'), null);
    }

    // A workstream's row is its lead's: folded, it answers for every session in it; open, for the lead alone.
    const stream = { id: 'w', name: 'Desktop release', objective: 'Ship it', createdAt: now, sessionIds: ['lead', 'notes', 'docs', 'screens'] };
    await push({ ...workspace(), workstreams: [stream] } as WorkspaceState);
    const streamTitle = () => document.querySelector('.workstream-label .tree-main.waits-title');
    assert.equal(streamTitle(), null, 'open, and the lead does not wait');
    await act(() => tabActions.toggleCollapsed('workstream:w'));
    assert.equal(streamTitle()?.textContent, 'Prepare the release', 'folded over waiting sessions');
    assert.equal(document.querySelector('.workstream-label > .waits-title, .tree-where.waits-title'), null, 'the second line stays plain');
    await act(() => tabActions.toggleCollapsed('workstream:w'));
    await push({ ...workspace(), workstreams: [stream], sessions: workspace().sessions.map((s) => (s.id === 'lead' ? { ...s, state: 'attention', note: 'Ship it?' } : s)) } as WorkspaceState);
    assert.ok(streamTitle(), 'open, the lead\'s own waiting stays');
    await push(workspace());

    // The session table: waiting titles only, in the bare (compact) form too.
    for (const bare of [false, true]) {
      await act(() => root.render(h(SessionTable, { sessions: appStore.get().workspace!.sessions, workspace: appStore.get().workspace!, showProject: true, bare })));
      assert.deepEqual(sweeping(), ['Approve the migration plan', 'Choose screenshots', 'Draft the changelog', 'Review the release notes', 'Sign the build']);
      for (const el of document.querySelectorAll('.waits-title')) assert.ok(el.classList.contains('trow-title-button'));
    }

    // A review request with no session: one Kestrel could not start waits on the user (its amber dot), one only unread does not.
    const { ReviewRequestRow } = await vite.ssrLoadModule('/src/components/SidebarReviews.tsx');
    const request = (key: string, title: string, patch: Record<string, unknown> = {}) => ({
      key, title, host: 'github', hostName: 'github.com', repository: 'o/r', number: 1, author: 'dana', url: '', updatedAt: now, projectId: null, ...patch,
    });
    const stuck = request('r1', 'Could not start', { notStarted: 'no project' });
    const fresh = request('r2', 'Only new');
    await act(() => FakeSocket.last!.onmessage!({ data: JSON.stringify({ type: 'review-requests', view: { requests: [stuck, fresh], approved: [], unread: ['r2'], dismissed: [], problems: [], order: [] } }) }));
    await act(() => root.render(h('div', null, h(ReviewRequestRow, { request: stuck, active: false }), h(ReviewRequestRow, { request: fresh, active: false }))));
    assert.deepEqual(sweeping(), ['Could not start']);

    // A ticket row whose lead is drawn elsewhere (under PINNED) carries the lead's waiting, and lets go when it resumes.
    const { TicketRow } = await vite.ssrLoadModule('/src/components/SidebarTickets.tsx');
    const ticket = { key: 'fake:T-1', source: 'fake', tracker: 'Fake', ref: 'T-1', title: 'Ship the installer', status: { name: 'Doing', category: 'started' }, project: 'App', url: '', openedAt: now, updatedAt: now };
    const tickets = { tickets: [ticket], unread: [], dismissed: [], closed: [], attached: [], links: [{ ticketKey: 'fake:T-1', attachedTo: 'session', id: 'alone', role: 'lead', at: now }], details: {}, problems: [], sources: [], settings: appStore.get().tickets.settings };
    await act(() => FakeSocket.last!.onmessage!({ data: JSON.stringify({ type: 'tickets', view: tickets }) }));
    await act(() => root.render(h(TicketRow, { ticket, active: false })));
    assert.deepEqual(sweeping(), ['Ship the installer']);
    assert.ok(document.querySelector('.status-dot.amber'));
    await push({ ...workspace(), sessions: workspace().sessions.map((s) => (s.id === 'alone' ? { ...s, state: 'running', note: 'Working…' } : s)) });
    assert.deepEqual(sweeping(), []);

    // Unread, the ticket keeps its New while its lead works; the lead's waiting still wins over it.
    await act(() => FakeSocket.last!.onmessage!({ data: JSON.stringify({ type: 'tickets', view: { ...tickets, unread: ['fake:T-1'] } }) }));
    assert.ok(document.querySelector('.status-dot.green'), 'New, while the lead works');
    assert.equal(document.querySelector('.status-dot.working'), null);
    await push(workspace());
    assert.ok(document.querySelector('.status-dot.amber'), 'the lead waits: amber over New');
    assert.deepEqual(sweeping(), ['Ship the installer']);
    await push({ ...workspace(), sessions: workspace().sessions.map((s) => (s.id === 'alone' ? { ...s, state: 'running', note: 'Working…' } : s)) });
    assert.ok(document.querySelector('.status-dot.green'), 'resumed: New again');
    assert.deepEqual(sweeping(), []);
  });
});
