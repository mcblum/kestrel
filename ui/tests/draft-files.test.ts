// Files attached in a composer (components/attachments/draftStore.ts): an upload finishes on the draft wherever its
// key moved meanwhile (a sidebar made again with another agent, AsidePane.tsx).
import assert from 'node:assert/strict';
import { test } from 'node:test';

test('an upload started under one key and finished after the draft moved to another lands on the moved tile', async () => {
  Object.assign(globalThis, { window: globalThis });
  const { createServer } = await import('vite');
  const { fileURLToPath } = await import('node:url');
  const vite = await createServer({
    configFile: false,
    root: fileURLToPath(new URL('..', import.meta.url)),
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const store = await vite.ssrLoadModule('/src/components/attachments/draftStore.ts');
    let finish: (value: unknown) => void = () => {};
    store.uploadWith(() => new Promise((resolve) => { finish = resolve; }));
    store.draftFiles.add('a1', [new File(['hello'], 'notes.txt', { type: 'text/plain' })]);
    store.draftFiles.rekey('a1', 'a2');
    finish({ id: 'up-1', kind: 'file' });
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(store.draftFiles.refs('a2')?.attachments, ['up-1']);
    assert.equal(store.draftFiles.refs('a1'), null);
  } finally {
    await vite.close();
  }
});
