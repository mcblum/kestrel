// The compact composer dock (design/compact-dock/): a minimized card and the background work share one row
// layout, a marker column (empty when there is no marker, so titles still line up), the title with its preview,
// and the trailing controls, which stay outside the text so a long command never pushes them away.
import assert from 'node:assert/strict';
import { test } from 'node:test';

async function render(load: (mod: (path: string) => Promise<Record<string, unknown>>) => Promise<unknown>): Promise<string> {
  const { createServer } = await import('vite');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { fileURLToPath } = await import('node:url');
  const vite = await createServer({
    configFile: false,
    esbuild: { jsx: 'automatic' },
    root: fileURLToPath(new URL('..', import.meta.url)),
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    return renderToStaticMarkup(await load((path) => vite.ssrLoadModule(path)) as never);
  } finally {
    await vite.close();
  }
}

async function card(props: Record<string, unknown>): Promise<string> {
  return render(async (mod) => {
    const { createElement } = await import('react');
    const { InteractionCard } = await mod('/src/components/InteractionCard.tsx');
    return createElement(InteractionCard as never, { onExit: () => {}, minimized: true, onMinimize: () => {}, ...props } as never);
  });
}

test('a minimized card is one disclosure button laid out as a dock row: marker, title and preview, chevron', async () => {
  const { createElement } = await import('react');
  const html = await card({
    title: 'Pull request workflow',
    minimizedStatus: { marker: createElement('i', { className: 'probe' }), title: 'Pull request workflows', preview: 'DVS Upgrades · Review' },
    children: 'body',
  });
  assert.match(html, /<div class="minimized-card-controls dock-surface">\s*<button type="button" class="review-minimized dock-row" aria-expanded="false"/);
  assert.match(html, /dock-row-marker[^>]*><i class="probe"><\/i><\/span><span class="dock-row-main dock-row-summary"><b class="dock-row-title[^"]*">Pull request workflows<\/b><span class="dock-row-meta dock-row-clip[^"]*">DVS Upgrades · Review<\/span><\/span><span class="dock-row-end"><svg/);
  // Only one control in the row: nothing else is inside its click target.
  assert.equal(html.match(/<button/g)?.length, 1);
  assert.match(html, /hidden="">.*body/s);
});

test('a minimized card without a marker keeps the marker column so its title lines up', async () => {
  const html = await card({ title: 'Suggestion', children: 'x' });
  assert.match(html, /<span class="dock-row-marker minimized-status-marker" aria-hidden="true"><\/span><span class="dock-row-main dock-row-summary"><b class="dock-row-title[^"]*">Suggestion<\/b><\/span>/);
});
