// An artifact's public link control (design/artifacts/PublicLink.tsx; kestrel-artifacts.md, section 15): Share or a
// globe and Public on the trigger, the expiry choice with Never first, the live link's address, expiry, Copy and End,
// and the reason in place when it cannot be shared.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

async function render(share: unknown): Promise<string> {
  // The store the actions come from reads the window when it loads.
  const { parseHTML } = await import('linkedom');
  const { window, document } = parseHTML('<html><body><main></main></body></html>');
  const values = new Map<string, string>();
  Object.assign(globalThis, { window, document, localStorage: { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => values.set(k, v), removeItem: (k: string) => values.delete(k) } });
  const { createServer } = await import('vite');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { createElement } = await import('react');
  const { fileURLToPath } = await import('node:url');
  const vite = await createServer({
    configFile: false,
    esbuild: { jsx: 'automatic' },
    root: fileURLToPath(new URL('..', import.meta.url)),
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const mod = await vite.ssrLoadModule('/src/components/ArtifactShare.tsx');
    return renderToStaticMarkup(createElement(mod.ArtifactShare as never, { artifactId: 'a1', share, onChanged: () => undefined } as never));
  } finally {
    await vite.close();
  }
}

test('with no link it offers Share and an expiry that is Never unless chosen', async () => {
  const html = await render({ link: null, blocked: null });
  assert.match(html, /Share<\/button>/);
  assert.match(html, /Create a public link/);
  assert.match(html, /every kept version/);
  assert.match(html, /What someone already downloaded stays with them\./);
  assert.match(html, /<option value="0" selected="">Never<\/option><option value="1">After 1 day<\/option><option value="7">After 7 days<\/option><option value="30">After 30 days<\/option>/);
  assert.match(html, /Cancel<\/button><button type="button" class="primary-button">Create link<\/button>/);
});

test('a live link shows Public, opens its page in a new tab, says when it ends and offers End link and Copy link', async () => {
  const address = 'https://share.example.test/a/AAAAAAAAAAAAAAAAAAAAAA#key';
  const html = await render({ link: { address, until: null }, blocked: null });
  assert.match(html, /Public<\/button>/);
  assert.match(html, new RegExp(`href="${address.replace(/[.?#/]/g, '\\$&')}" target="_blank" rel="noreferrer">Open public page`));
  assert.match(html, /Never expires/);
  assert.match(html, /End link<\/button>.*Copy link<\/button>/);
});

test('what cannot be shared says why in place, with no way to make a link', async () => {
  const html = await render({ link: null, blocked: 'Only here · Project kept off Kestrel Connect' });
  assert.match(html, /Only here · Project kept off Kestrel Connect/);
  assert.doesNotMatch(html, /Create link/);
});

test('the document view offers it before Changes, and not on a removed file', () => {
  const view = readFileSync(new URL('../src/components/ArtifactDocumentView.tsx', import.meta.url), 'utf8');
  assert.match(view, /\{!view\.removed && view\.share && <ArtifactShare[^\n]*\n\s*\{others\.length > 0 && \(/);
});

test('with public links off, a live link can still be ended, with the reason in place and nothing to open or copy', async () => {
  const html = await render({ link: { address: null, until: null }, blocked: 'Public links are not available on this Kestrel Connect yet.' });
  assert.match(html, /Public links are not available on this Kestrel Connect yet\./);
  assert.match(html, /End link<\/button>/);
  assert.doesNotMatch(html, /Copy link|Open public page|Create link/);
});

test('with public links off and no link, it says so and offers no way to make one', async () => {
  const html = await render({ link: null, blocked: 'Public links are not available on this Kestrel Connect yet.' });
  assert.match(html, /Public links are not available on this Kestrel Connect yet\./);
  assert.doesNotMatch(html, /Create link/);
});
