// A window's own archive leaves the sidebar at the click (Matt, 2026-11-30): the sidebar is drawn from the server's
// workspace less the sessions being archived (shared/archiving.ts, the store's `archiving` and `sidebarWorkspace`).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inCompletedSessions, stillArchiving, withArchiving, createCompletionProjection } from '@kestrel/server/archiving';
import type { SessionView, TreeNode, WorkspaceState } from '@kestrel/agent-contract/model';

const session = (id: string) => ({ id, title: id }) as SessionView;
const node = (sessionId: string, children: TreeNode[] = []): TreeNode => ({ sessionId, via: children.length ? null : 'delegate', movedFrom: null, children });

function workspace(): WorkspaceState {
  const other = node('other');
  return {
    projects: [],
    groups: [],
    sessions: [session('top'), session('child'), session('other')],
    links: [{ id: 'l1', parentId: 'top', childId: 'child', kind: 'delegate' }],
    trees: { ungrouped: [node('top', [node('child')])], g1: [other] },
    archived: { sessions: [], projects: [], groups: [] },
    pins: [{ kind: 'session', id: 'top', pinnedAt: 1 }, { kind: 'session', id: 'other', pinnedAt: 2 }],
    workstreams: [],
    archivedWorkstreams: [],
    waits: [],
  } as unknown as WorkspaceState;
}

test('the sessions being archived leave every list at once, and are listed under Archived', () => {
  const ws = workspace();
  const shown = withArchiving(ws, new Set(['top', 'child']));
  assert.deepEqual(shown.sessions.map((s) => s.id), ['other']);
  assert.deepEqual(shown.trees.ungrouped, []);
  assert.deepEqual(shown.pins.map((p) => p.id), ['other']);
  assert.deepEqual(shown.links, []);
  assert.deepEqual(shown.archived.sessions.map((s) => s.id), ['top', 'child']);
  // What nothing left keeps its identity, so its rows are not drawn again.
  assert.equal(shown.trees.g1, ws.trees.g1);
  assert.equal(shown.projects, ws.projects);
});

test('with nothing being archived, or nothing of it in sight, the sidebar draws the server’s own workspace', () => {
  const ws = workspace();
  assert.equal(withArchiving(ws, new Set()), ws);
  assert.equal(withArchiving(ws, new Set(['gone'])), ws);
});

test('a session leaves the slice once the server no longer lists it in sight', () => {
  const ids = new Set(['top', 'child']);
  assert.equal(stillArchiving(ids, { sessions: [session('top'), session('child')] }), ids);
  assert.deepEqual([...stillArchiving(ids, { sessions: [session('child')] })], ['child']);
  assert.deepEqual([...stillArchiving(ids, { sessions: [] })], []);
});

test('completion hides an unpinned parent while its reopened child and completed pin stay visible', () => {
  const ws = workspace();
  ws.pins = ws.pins.filter((p) => p.id === 'other');
  ws.sessions = ws.sessions.map((s) => ({ ...s, markedComplete: s.id !== 'child' }));
  ws.workstreams = [{ id: 'work', name: 'Work', sessionIds: ['top', 'child'] } as WorkspaceState['workstreams'][number]];
  const project = createCompletionProjection();
  const shown = project(ws);
  assert.deepEqual(shown.sessions.map((s) => s.id), ['child', 'other']);
  assert.deepEqual(shown.trees.ungrouped.map((n) => n.sessionId), ['child']);
  assert.equal(shown.archived, ws.archived);
  assert.equal(ws.sessions.length, 3);
  assert.deepEqual(shown.workstreams[0]?.sessionIds, ['top', 'child']);
  const next = project({ ...ws, sessions: ws.sessions.map((s) => s.id === 'top' ? { ...s, title: 'New title' } : s) });
  assert.equal(next.sessions, shown.sessions);
  assert.equal(next.trees, shown.trees);
  assert.equal(next.workstreams, shown.workstreams);
});

test('a completed session resurfaces during work and pending input, then leaves when quiet', () => {
  const ws = workspace();
  const project = createCompletionProjection();
  for (const state of ['done', 'running', 'attention', 'done'] as const) {
    const sessions = ws.sessions.map((s) => s.id === 'child' ? { ...s, markedComplete: true, state } : s);
    const shown = project({ ...ws, sessions });
    assert.equal(shown.sessions.some((s) => s.id === 'child'), state !== 'done');
    assert.equal(shown.trees.ungrouped[0].children.length, state === 'done' ? 0 : 1);
  }
});

test('the Sessions heading lists finished projectless sessions and excludes hidden, active and project sessions', () => {
  const row = { ...session('loose'), markedComplete: true, filing: { status: 'unscoped', projectId: null } } as SessionView;
  assert.ok(inCompletedSessions(row));
  assert.ok(!inCompletedSessions({ ...row, state: 'attention' }));
  assert.ok(!inCompletedSessions({ ...row, markedComplete: false }));
  assert.ok(!inCompletedSessions({ ...row, filing: { ...row.filing, status: 'hidden' } }));
  assert.ok(!inCompletedSessions({ ...row, filing: { ...row.filing, projectId: 'p' } }));
});
