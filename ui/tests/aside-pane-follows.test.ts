// A sidebar's pane follows the sidebar when it is made again (components/AsidePane.tsx, asides.ts `paneAside`): on a
// session another computer runs, the window may open a sidebar from its answer before the feed brings the one another
// desktop made in its place. When the row it shows is replaced, the pane shows the replacement, never "no longer here".
import assert from 'node:assert/strict';
import { test } from 'node:test';

const g = globalThis as Record<string, unknown>;
g.WebSocket ??= class { close() {} };
g.fetch = () => new Promise(() => {});
g.requestAnimationFrame ??= (callback: () => void) => setTimeout(callback, 0);
g.cancelAnimationFrame ??= (id: number) => clearTimeout(id);

const of = (key: string, order: number) => ({ sessionId: 'main', at: 'm1', key, summary: 'Drafts are deleted after a week.', name: 'Finding #1', order });
const row = (id: string, agent: string, order: number, key = 'round-1/f1') => ({ id, title: 'Sidebar: Finding #1', agent, state: 'done', createdAt: order, startedIn: null, aside: of(key, order) });

test('the pane chosen on one sidebar shows the one that replaced it when the feed brings it, and keeps following', async () => {
  const { withDesktopDOM } = await import('./desktop-dom.ts');
  const { act, createElement, useState } = await import('react');
  await withDesktopDOM(async (vite, root) => {
    Object.assign(globalThis.window as object, { __KESTREL__: { port: 1, token: 't' } });
    const { actions, setApp } = await vite.ssrLoadModule('/src/store.ts');
    const { AsidePane } = await vite.ssrLoadModule('/src/components/AsidePane.tsx');
    actions.loadDetail = () => {};
    actions.watch = () => () => {};
    const shown: { id: string; key: string | null }[] = [];
    // As the session page holds it: the choice and its key, which the pane may move on.
    const Page = ({ start }: { start: { id: string; key: string | null } }) => {
      const [choice, setChoice] = useState(start);
      shown.push(choice);
      return createElement(AsidePane, { sessionId: 'main', asideId: choice.id, asideKey: choice.key, onUse() {}, onShow: (id: string, key?: string | null) => setChoice({ id, key: key ?? null }), onClose() {} });
    };
    const list = (sessions: ReturnType<typeof row>[]) => setApp({ workspace: { sessions }, sessionsById: new Map(sessions.map((s) => [s.id, s])), details: new Map(sessions.map((s) => [s.id, { messages: [] }])) });
    const main = { id: 'main', title: 'Build it', agent: 'claude', state: 'done', createdAt: 0, startedIn: null };

    // The window's open was answered first: its pane shows that sidebar, its key not given by the caller.
    await act(() => {
      list([main as never, row('A', 'claude', 1)]);
      root.render(createElement(Page, { start: { id: 'A', key: null } }));
    });
    const text = () => document.body.textContent ?? '';
    assert.match(text(), /Ask any questions you have about Finding #1/);
    // The pane learns the key from the row it shows.
    assert.deepEqual(shown.at(-1), { id: 'A', key: 'round-1/f1' });

    // Then the feed: another desktop made it again with another agent there, and A is gone.
    await act(() => list([main as never, row('B', 'codex', 2)]));
    assert.doesNotMatch(text(), /no longer here/);
    assert.match(text(), /Ask any questions you have about Finding #1/);
    assert.deepEqual(shown.at(-1), { id: 'B', key: 'round-1/f1' });

    // And again: still followed.
    await act(() => list([main as never, row('C', 'claude', 3)]));
    assert.deepEqual(shown.at(-1), { id: 'C', key: 'round-1/f1' });

    // A sidebar of another key is not taken for it: with none of its key left, the pane says so.
    await act(() => list([main as never, row('D', 'claude', 4, 'round-1/f2')]));
    assert.match(text(), /no longer here/);
    assert.equal(shown.at(-1)!.id, 'C');
  });
});

test('newest of a key is by the order the computer gave them, before when made', async () => {
  const { createServer } = await import('vite');
  const { fileURLToPath } = await import('node:url');
  const vite = await createServer({ configFile: false, root: fileURLToPath(new URL('..', import.meta.url)), server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } });
  try {
    const { newestAside, paneAside } = await vite.ssrLoadModule('/src/asides.ts');
    // The newer one's clock read earlier: its order still says it is the newer.
    const sessions = [{ ...row('A', 'claude', 1), createdAt: 9 }, { ...row('B', 'codex', 2), createdAt: 5 }];
    assert.equal(newestAside(sessions, 'main', 'round-1/f1'), 'B');
    assert.equal(paneAside(sessions, 'main', 'A', 'round-1/f1'), 'A');
    assert.equal(paneAside(sessions.slice(1), 'main', 'A', 'round-1/f1'), 'B');
    assert.equal(paneAside(sessions.slice(1), 'main', 'A', null), 'A');
  } finally {
    await vite.close();
  }
});
