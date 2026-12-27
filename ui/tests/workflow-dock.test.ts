// The parent pull request workflows dock (design/workflow-dock/): its green light opens the workflow in front in the
// column, by its id, so a session with several workflows shows the one chosen there and not merely its newest.
import assert from 'node:assert/strict';
import { test } from 'node:test';

async function withModules<T>(work: (mod: (path: string) => Promise<Record<string, unknown>>) => Promise<T>, store = new Map<string, string>()): Promise<T> {
  const { createServer } = await import('vite');
  const { fileURLToPath } = await import('node:url');
  Object.assign(globalThis, {
    window: { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) }, addEventListener() {}, removeEventListener() {}, location: { hash: '' } },
  });
  const vite = await createServer({
    configFile: false,
    esbuild: { jsx: 'automatic' },
    root: fileURLToPath(new URL('..', import.meta.url)),
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    return await work((path) => vite.ssrLoadModule(path));
  } finally {
    await vite.close();
  }
}

test('the green light opens the selected workflow of its session in the column, keeping other sessions’ choices', async () => {
  const storage = new Map<string, string>();
  await withModules(async (mod) => {
    const { setWorkflowSidebar } = await mod('/src/components/PRWorkflowCard.tsx') as { setWorkflowSidebar: (open?: boolean, show?: { id: string; front: string | null; workflowId?: string }) => void };
    const { appStore, setApp } = await mod('/src/store.ts') as { appStore: { get: () => Record<string, unknown> }; setApp: (patch: Record<string, unknown>) => void };
    setWorkflowSidebar(true, { id: 'other', front: 'lead', workflowId: 'w-other' });
    setWorkflowSidebar(true, { id: 'child', front: 'lead', workflowId: 'w-2' });
    let state = appStore.get();
    assert.equal(state.workflowSidebar, true);
    assert.deepEqual(state.workflowChosen, { id: 'child', front: 'lead' });
    assert.deepEqual([...(state.workflowFlows as Map<string, string>)], [['other', 'w-other'], ['child', 'w-2']]);
    // A pinned column moves its pin to the session, and shows the workflow asked for there.
    setApp({ workflowPinned: 'other' });
    setWorkflowSidebar(true, { id: 'child', front: 'lead', workflowId: 'w-3' });
    state = appStore.get();
    assert.equal(state.workflowPinned, 'child');
    assert.equal((state.workflowFlows as Map<string, string>).get('child'), 'w-3');
    // Asked for without a workflow (an older caller), the choice made before stands.
    setWorkflowSidebar(true, { id: 'child', front: 'lead' });
    assert.equal((appStore.get().workflowFlows as Map<string, string>).get('child'), 'w-3');
  }, storage);
  await withModules(async (mod) => {
    const { appStore } = await mod('/src/store.ts') as { appStore: { get: () => Record<string, unknown> } };
    const state = appStore.get();
    assert.equal(state.workflowSidebar, true);
    assert.equal(state.workflowPinned, 'child');
    assert.deepEqual(state.workflowChosen, { id: 'child', front: 'lead' });
    assert.deepEqual([...(state.workflowFlows as Map<string, string>)], [['other', 'w-other'], ['child', 'w-3']]);
  }, storage);
});

test('the followup sidebar follows the active session until pinned and restores the pin on restart', async () => {
  const storage = new Map<string, string>();
  const view = { pinned: 'one', rows: [
    { id: 'archived', sessionId: 'b', followupArchived: true },
    { id: 'two', sessionId: 'b' },
    { id: 'older', sessionId: 'b' },
    { id: 'one', sessionId: 'a' },
  ] };
  const front = (sessionId: string) => ({ tabs: { state: { activeId: 'same-tab', tabs: [{ id: 'same-tab', kind: 'session', sessionId }] } } });
  interface Store {
    appStore: { get(): { followupShown: string | null; followupLocked: boolean; followups: typeof view } };
    setApp(patch: ReturnType<typeof front>): void;
    applyFollowups(value: { pinned: string | null; rows: typeof view.rows }, announce?: boolean, selection?: 'manual'): void;
    toggleFollowupLock(): void;
  }
  await withModules(async mod => {
    const { appStore, setApp, applyFollowups, toggleFollowupLock } = await mod('/src/store.ts') as unknown as Store;
    setApp(front('a'));
    applyFollowups(view);
    setApp(front('b'));
    assert.equal(appStore.get().followupShown, 'two');
    assert.equal(appStore.get().followups.pinned, 'one');
    setApp(front('no-list'));
    assert.equal(appStore.get().followupShown, 'two');
    toggleFollowupLock();
    setApp(front('a'));
    assert.equal(appStore.get().followupShown, 'two');
  }, storage);
  await withModules(async mod => {
    const { appStore, setApp, applyFollowups, toggleFollowupLock } = await mod('/src/store.ts') as unknown as Store;
    setApp(front('a'));
    applyFollowups(view);
    assert.equal(appStore.get().followupShown, 'two');
    assert.equal(appStore.get().followupLocked, true);
    toggleFollowupLock();
    assert.equal(appStore.get().followupShown, 'one');
    setApp(front('b'));
    applyFollowups(view, false, 'manual');
    assert.equal(appStore.get().followupShown, 'one');
    applyFollowups({ ...view, rows: [{ id: 'new', sessionId: 'b' }, ...view.rows] });
    assert.equal(appStore.get().followupShown, 'new');
    // Archiving the pinned followup passes the pin on: the column shows the next, and one shown instead of it stays.
    const archivedOne = view.rows.map(row => row.id === 'one' ? { ...row, followupArchived: true } : row);
    applyFollowups(view, false, 'manual');
    applyFollowups({ pinned: 'older', rows: archivedOne });
    assert.equal(appStore.get().followupShown, 'older');
    applyFollowups(view, false, 'manual');
    setApp(front('a'));
    setApp(front('b'));
    assert.equal(appStore.get().followupShown, 'two');
    applyFollowups({ pinned: 'older', rows: archivedOne });
    assert.equal(appStore.get().followupShown, 'two');
    applyFollowups(view, false, 'manual');
    toggleFollowupLock();
    applyFollowups({ ...view, pinned: null });
    setApp(front('a'));
    assert.equal(appStore.get().followupShown, null);
    assert.equal(appStore.get().followupLocked, false);
  }, storage);
});

test('a workflow cancelled here is not drawn, nor its running review, while a copy still lists it; both are drawn again without the marks', async () => {
  await withModules(async mod => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { PRWorkflowCards } = await mod('/src/components/PRWorkflowCard.tsx') as { PRWorkflowCards: never };
    const { workflowCancelledMark, reviewStoppedMark } = await mod('/src/cards/workflowCancel.ts') as Record<string, (...args: unknown[]) => string>;
    const { appStore } = await mod('/src/store.ts') as { appStore: { get: () => Record<string, unknown> } };
    // Rendered to a string, a component reads the store's first state: that object is the one laid in.
    const first = appStore.get();
    const flow = { id: 'w1', number: 7, title: 'Add the average', reviewerId: 'rev', index: 0, status: 'working', line: 'Adversarial review', choices: { order: 'review', ci: false, merge: false, pipeline: false, complete: false } };
    const session = { id: 's', title: 'Average', agent: 'claude', state: 'running', note: '', prWorkflow: flow, prWorkflows: [flow] };
    const base = { workspace: { sessions: [session], links: [], workstreams: [], groups: [], projects: [], machines: [] }, sessionsById: new Map([['s', session]]), live: new Map([['s', { activeReview: { reviewerId: 'rev', round: 1, rounds: 3, phase: 'reviewing' } }]]) };
    const drawn = (...putAway: string[]) => {
      Object.assign(first, base, { putAway: new Set(putAway) });
      return renderToStaticMarkup(createElement(PRWorkflowCards, { sessionId: 's' } as never));
    };
    assert.match(drawn(), /Add the average/);
    assert.match(drawn(workflowCancelledMark!('s', flow)), /Review in progress/, 'its review alone would show as a card of its own');
    assert.equal(drawn(workflowCancelledMark!('s', flow), reviewStoppedMark!('s', 'rev')), '');
    assert.match(drawn(), /Add the average/);
  });
});
