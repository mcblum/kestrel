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

test('a minimized card never starts bare: its marker, else its status dot, else its icon, else the window icon', async () => {
  const { createElement } = await import('react');
  const marker = (html: string) => /dock-row-marker minimized-status-marker" aria-hidden="true">(.*?)<\/span><span class="dock-row-main/.exec(html)?.[1] ?? '';
  const own = await card({ title: 'Workflow', attention: true, icon: createElement('i', { className: 'icon' }), minimizedStatus: { marker: createElement('i', { className: 'own' }), title: 'Workflow' }, children: 'x' });
  assert.equal(marker(own), '<i class="own"></i>');
  const waiting = await card({ title: 'Question', attention: true, icon: createElement('i', { className: 'icon' }), children: 'x' });
  assert.equal(marker(waiting), '<span class="account-attention-dot"></span>');
  const icon = await card({ title: 'Task list', icon: createElement('i', { className: 'icon' }), children: 'x' });
  assert.equal(marker(icon), '<i class="icon"></i>');
  const bare = await card({ title: 'Suggestion', children: 'x' });
  assert.match(marker(bare), /lucide-panel-top/);
});

const source = { title: 'Review: Sandbox permission checks', open: () => {} };

test('a compact card shown for another session draws the band: stoplights, then "From <session> ↗", then its type, the title below', async () => {
  const { createElement } = await import('react');
  const html = await card({
    title: 'Tag this session PROJ-482?', compact: 'wrap', minimized: false, source,
    label: 'Suggestion', headerAction: createElement('button', { className: 'probe-action' }, '…'), children: 'body',
  });
  assert.match(html, /class="interaction-card interaction-card-compact interaction-card-compact-wrap interaction-card-banded"/);
  // The source follows the stoplights and comes before the type and the header action, in reading and tab order.
  assert.match(html, /<div class="interaction-card-controls"><div class="card-stoplights[^"]*"[^>]*>.*?<\/div><button type="button" class="interaction-card-source" aria-label="Open session: Review: Sandbox permission checks">From <b>Review: Sandbox permission checks<\/b>.*?<\/button><div class="interaction-card-label">Suggestion<\/div><div class="interaction-card-header-action"><button class="probe-action">/s);
  // The title is below the band, outside the controls, and not clipped to a tooltip.
  assert.match(html, /<\/div><div class="interaction-card-title" role="heading" aria-level="2">Tag this session PROJ-482\?<\/div>/);
});

test('a compact card with no source keeps its one-line header (the hover card, the Needs you dock)', async () => {
  const html = await card({ title: 'Kestrel', compact: true, minimized: false, label: 'Project', children: 'body' });
  assert.doesNotMatch(html, /interaction-card-banded/);
  assert.doesNotMatch(html, /interaction-card-source/);
  assert.match(html, /class="interaction-card-title" role="heading" aria-level="2" title="Kestrel">Kestrel</);
});

test('a card can ask for the band without a source (the workflow dock): its type at the right, its heading below', async () => {
  const html = await card({ title: 'Pull request workflow', heading: 'PROJ-482: Tighten the sandbox', compact: true, band: true, minimized: false, label: 'Pull request workflow', children: 'body' });
  assert.match(html, /interaction-card-banded/);
  assert.match(html, /<div class="interaction-card-label">Pull request workflow<\/div><\/div><div class="interaction-card-title" role="heading" aria-level="2">PROJ-482: Tighten the sandbox<\/div>/);
});

test('minimized, a card for another session keeps its status mark at the left and the source link at the right', async () => {
  const { createElement } = await import('react');
  const html = await card({
    title: 'Pull request workflow', compact: true, band: true, source,
    minimizedStatus: { marker: createElement('i', { className: 'status-dot' }), title: 'Pull request workflow' },
    children: 'body',
  });
  assert.match(html, /<div class="minimized-card-controls dock-surface"><button type="button" class="review-minimized dock-row"[^>]*><span class="dock-row-marker minimized-status-marker" aria-hidden="true"><i class="status-dot"><\/i><\/span><span class="dock-row-main dock-row-summary"><b class="dock-row-title[^"]*">Pull request workflow<\/b><\/span>.*?<\/button><button type="button" class="interaction-card-source" aria-label="Open session: Review: Sandbox permission checks">/s);
  // No stoplights on a minimized row.
  assert.doesNotMatch(html.split('interaction-card-content')[0]!, /card-stoplights/);
});
