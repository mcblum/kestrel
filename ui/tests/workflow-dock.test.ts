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
