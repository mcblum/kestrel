// A finding's discussion (a sidebar about it) is offered wherever the finding is acted on, also where the finding is
// another session's (a session under the lead, in the lead's PR workflows card): it opens in the finding's own session.
import assert from 'node:assert/strict';
import { test } from 'node:test';

const g = globalThis as Record<string, unknown>;
g.window ??= { __KESTREL__: { port: 1, token: 't' }, location: { hash: '' }, addEventListener() {}, removeEventListener() {} };
g.WebSocket ??= class { close() {} };
g.fetch = () => new Promise(() => {});

const finding = { id: 'f1', brief: 'The header width differs between views.', priority: 'medium', blocking: false, refs: [] };

async function withVite<T>(work: (load: (path: string) => Promise<Record<string, unknown>>) => Promise<T>): Promise<T> {
  const { createServer } = await import('vite');
  const { fileURLToPath } = await import('node:url');
  const vite = await createServer({
    configFile: false, esbuild: { jsx: 'automatic' }, root: fileURLToPath(new URL('..', import.meta.url)),
    server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true },
  });
  try { return await work(path => vite.ssrLoadModule(path)); } finally { await vite.close(); }
}

async function row(hostSession: string | null, props: Record<string, unknown> = {}): Promise<string> {
  return withVite(async load => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { FindingActionRow } = await load('/src/components/FindingCard.tsx');
    const { AsideContext } = await load('/src/asides.ts');
    const host = hostSession && { sessionId: hostSession, openId: null, show() {}, putInMessageBox() {} };
    const element = createElement(FindingActionRow as never, { finding, number: 1, sessionId: 'child', cardId: 'round-1', kind: 'rounds', ...props } as never);
    return renderToStaticMarkup(createElement((AsideContext as { Provider: never }).Provider, { value: host } as never, element));
  });
}

test('a finding of the session on the page offers its discussion', async () => {
  assert.match(await row('child'), /Start sidebar about this finding/);
});

test('a finding of another session, in the lead’s card, still offers its discussion', async () => {
  assert.match(await row('lead'), /Start sidebar about this finding/);
});

test('a read-only finding offers none', async () => {
  assert.doesNotMatch(await row('lead', { readOnly: true }), /Start sidebar about this finding/);
});

test('the finding’s session opens with the sidebar in its pane', async () => {
  const html = await withVite(async load => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { presetAside, usePanes } = await load('/src/paneState.ts') as { presetAside: (o: string, s: string, a: string) => void; usePanes: (k: string) => { state: { asideId: string | null; open: { aside: boolean } } } };
    presetAside('primary', 'child', 'aside-7');
    const Probe = () => { const { state } = usePanes('child'); return createElement('i', null, `${state.open.aside} ${state.asideId}`); };
    const Other = () => { const { state } = usePanes('lead'); return createElement('b', null, `${state.open.aside} ${state.asideId}`); };
    return renderToStaticMarkup(createElement('div', null, createElement(Probe), createElement(Other)));
  });
  assert.match(html, /<i>true aside-7<\/i>/);
  assert.match(html, /<b>false null<\/b>/);
});

test('the newest sidebar with a key is the one a control opens: one made again with another agent replaces the old', async () => {
  await withVite(async load => {
    const { newestAside } = await load('/src/asides.ts') as { newestAside: (sessions: unknown[], sessionId: string, key: string) => string | null };
    const aside = (id: string, createdAt: number, key = 'point:m1', sessionId = 'main') => ({ id, createdAt, aside: { sessionId, at: 'm1', key, summary: '' } });
    // A session another computer runs is drawn here from its head, as one of this computer's is: the same rule.
    const sessions = [aside('old', 1), aside('new', 2), aside('other-key', 3, 'point:m2'), aside('other-parent', 4, 'point:m1', 'else'), { id: 'main', createdAt: 0 }];
    assert.equal(newestAside(sessions, 'main', 'point:m1'), 'new');
    assert.equal(newestAside(sessions, 'main', 'point:m9'), null);
  });
});
