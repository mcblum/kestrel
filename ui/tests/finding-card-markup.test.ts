// The paged finding card as drawn (design/review-finding/paged.html): the fix in its own panel under a "Suggested fix"
// label, the explanation and the code references as folds marked by a solid triangle with the paths whole; the list of
// findings in a read-only round keeps its chevrons and its shortened paths.
import assert from 'node:assert/strict';
import { test } from 'node:test';

// The card reads the store, which wants a page: the least of one, with nothing ever answering.
const g = globalThis as Record<string, unknown>;
g.window ??= { __KESTREL__: { port: 1, token: 't' }, location: { hash: '' }, addEventListener() {}, removeEventListener() {} };
g.WebSocket ??= class { close() {} };
g.fetch = () => new Promise(() => {});

const finding = {
  id: 'f1', brief: 'The sticky header covers the first row.', priority: 'high', blocking: true,
  detail: 'The table uses the page header offset.', fix: 'Read the offset from the scroll parent.',
  refs: [{ path: 'ui/src/Table.tsx', line: 42 }],
};

async function render(props: Record<string, unknown>): Promise<string> {
  const { createServer } = await import('vite');
  const { createElement } = await import('react');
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
    const { FindingCard } = await vite.ssrLoadModule('/src/components/FindingCard.tsx');
    return renderToStaticMarkup(createElement(FindingCard, { finding, number: 1, sessionId: 's1', cardId: 'c1', ...props }));
  } finally {
    await vite.close();
  }
}

test('a paged finding draws the fix panel, then triangle folds with whole paths, and no actions of its own', async () => {
  const html = await render({ kind: 'review', titleInHeader: true, actionsInFooter: true });
  assert.match(html, /<div class="finding-fix"><div class="finding-fix-label">Suggested fix<\/div>/);
  assert.equal(html.match(/class="finding-fold-triangle"/g)?.length, 2);
  assert.doesNotMatch(html, /<svg/);
  assert.match(html, /Technical explanation/);
  assert.match(html, /<span class="finding-reference">ui\/src\/Table.tsx:42<\/span>/);
  // The title is the card's header, and the commands are the card's action row: neither is drawn in the finding.
  assert.doesNotMatch(html, /finding-brief|finding-foot/);
  assert.ok(html.indexOf('finding-fix') < html.indexOf('finding-fold'));
});

test('a finding in a read-only round keeps its title, chevrons and shortened paths', async () => {
  const html = await render({ kind: 'rounds', readOnly: true });
  assert.match(html, /finding-brief/);
  assert.doesNotMatch(html, /finding-fold-triangle/);
  assert.match(html, /<svg[^>]*lucide-chevron-right/);
  assert.match(html, /finding-reference-file">Table.tsx:42</);
});
