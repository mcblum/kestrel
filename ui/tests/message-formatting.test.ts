import assert from 'node:assert/strict';
import { test } from 'node:test';
import { messageHeading, messageLine, messagePieces, type MessagePiece } from '../src/components/messageFormatting.ts';

const sourceOf = (pieces: MessagePiece[]): string => pieces.map(piece =>
  'children' in piece ? piece.open + sourceOf(piece.children) + piece.close : piece.text,
).join('');

test('ATX headings use one to six hashes and preserve source delimiters', () => {
  for (let level = 1; level <= 6; level++) {
    const heading = messageHeading(`${'#'.repeat(level)} **title** ###`)!;
    assert.equal(heading.tag, `h${level}`);
    assert.equal(heading.body, '**title**');
    assert.equal(heading.open + heading.body + heading.close, `${'#'.repeat(level)} **title** ###`);
  }
  for (const line of ['####### title', '#hashtag', '    # code', '\\# escaped']) assert.equal(messageHeading(line), null);
});

test('bold and underline can nest and surround inline code while preserving exact Markdown', () => {
  const source = '**<u>bold underline</u> and `**<u>literal</u>**`**';
  const pieces = messagePieces(source);
  const bold = pieces[0]!;
  assert.equal(bold.kind, 'strong');
  assert.ok('children' in bold);
  assert.deepEqual(bold.children.map(piece => piece.kind), ['u', 'text', 'code']);
  assert.equal(sourceOf(pieces), source);
});

test('unfinished, escaped and unrelated HTML markup stays literal', () => {
  for (const source of ['**unfinished', '<u>unfinished', '\\**escaped**', '** spaced **', '<u class="x">plain</u>', '<b>literal</b>']) {
    const pieces = messagePieces(source);
    assert.ok(pieces.every(piece => piece.kind === 'text'), source);
    assert.equal(sourceOf(pieces), source);
  }
});

test('draft and transcript lines preserve quote content and nested list layout', () => {
  const quote = messageLine('> **<u>quoted</u>**');
  assert.equal(quote.className, 'mi-line mi-quote');
  assert.equal(quote.prefix, '> ');
  assert.equal(quote.pieces[0]?.kind, 'strong');
  assert.equal(sourceOf(quote.pieces), '**<u>quoted</u>**');
  const nested = messageLine('  - child');
  assert.equal(nested.prefix, '  - ');
  assert.ok(parseFloat(nested.width!) > parseFloat(messageLine('- parent').width!));
  assert.equal(messageLine('compare a > b').className, 'mi-line');
});

test('the sent transcript renders the composer’s quote, nested list and heading markup', async () => {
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
    // CodeFrame owns interactive code tabs and loads the desktop store. This test renders prose.
    plugins: [{ name: 'stub-code-frame', enforce: 'pre',
      resolveId(id) { if (id === './CodeBlock.tsx') return '\0code-frame'; },
      load(id) { if (id === '\0code-frame') return 'export const CodeFrame = () => null'; },
    }],
  });
  try {
    assert.equal(vite.config.server.watch, null);
    const { UserText } = await vite.ssrLoadModule('/src/components/UserText.tsx');
    const html = renderToStaticMarkup(createElement(UserText, { text: '> **<u>quoted</u>**\n  - nested\n# Heading' }));
    assert.match(html, /class="mi-line mi-quote".*<strong><u>quoted<\/u><\/strong>/);
    assert.ok(html.includes(`--mi-marker:${messageLine('  - nested').width}`));
    assert.match(html, /<h1 class="mi-line">Heading<\/h1>/);
  } finally {
    await vite.close();
  }
});
