// The inline shell of a card in the conversation (design/transcript-cards): chosen by where the card is drawn,
// type and status above the subject, the owner's cancel as a labelled command first, and no stoplights; the
// same card docked or floating keeps its window controls.
import assert from 'node:assert/strict';
import { test } from 'node:test';

async function render(inline: boolean | 'page', props: Record<string, unknown>): Promise<string> {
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
    const { InteractionCard } = await vite.ssrLoadModule('/src/components/InteractionCard.tsx');
    const { PageCards, TranscriptCards } = await vite.ssrLoadModule('/src/components/InlineCard.tsx');
    const card = createElement(InteractionCard, props);
    return renderToStaticMarkup(inline === 'page' ? createElement(PageCards, null, card) : inline ? createElement(TranscriptCards, { scope: 's1:m1' }, card) : card);
  } finally {
    await vite.close();
  }
}

const pending = {
  title: 'Run a command',
  label: 'Approval needed',
  status: { text: 'Awaiting answer', waiting: true },
  exitLabel: 'Cancel request',
  onExit: () => {},
  footer: 'ALLOW',
  children: 'body',
};

test('a card in the transcript draws the inline shell: caption, subject, cancel first, no stoplights', async () => {
  const html = await render(true, pending);
  assert.match(html, /class="interaction-card interaction-card-inline"/);
  assert.doesNotMatch(html, /card-stoplights/);
  assert.match(html, /card-caption-type">Approval needed<.*card-caption-status waiting"><i class="card-caption-dot"[^>]*><\/i>Awaiting answer</s);
  assert.match(html, /role="heading" aria-level="2">Run a command</);
  // The owner's cancel is a labelled command, before the card's own actions.
  assert.match(html, /<footer class="interaction-card-footer"><button type="button" class="secondary-button">Cancel request<\/button>ALLOW<\/footer>/);
  assert.match(html, /aria-label="Fold Run a command"/);
});

test('a card whose own options already decline it draws no second cancel in its footer', async () => {
  const html = await render(true, { ...pending, exitButton: false });
  assert.doesNotMatch(html, /Cancel request/);
  assert.match(html, /<footer class="interaction-card-footer">ALLOW<\/footer>/);
});

test('the same card outside the transcript keeps its window controls and no inline status', async () => {
  const html = await render(false, pending);
  assert.match(html, /card-stoplights/);
  assert.doesNotMatch(html, /interaction-card-inline/);
  assert.doesNotMatch(html, /Awaiting answer/);
});

test('a read-only card in the transcript ends with Done at the right, and no dismiss (design/card-style-guide/inline.md)', async () => {
  const html = await render(true, { title: 'Import summary', acknowledge: true, children: 'body' });
  assert.match(html, /<footer class="interaction-card-footer"><div class="interaction-card-actions"><button type="button" class="secondary-button">Done<\/button><\/div><\/footer>/);
  assert.doesNotMatch(html, /Dismiss/);
  assert.match(html, /aria-label="Fold Import summary"/);
});

test('folding keeps the same caption and heading visible and leaves the body mounted', async () => {
  const props = { title: 'Report', label: 'Delegation report', status: { text: 'Complete' }, children: 'kept' };
  const expanded = await render(true, props);
  const html = await render(true, { ...props, defaultFolded: true });
  const headerText = (markup: string) => markup.match(/card-caption-type">([^<]+).*card-caption-status">([^<]+).*role="heading" aria-level="2">([^<]+)/s)?.slice(1);
  assert.deepEqual(headerText(expanded), ['Delegation report', 'Complete', 'Report']);
  assert.deepEqual(headerText(html), headerText(expanded));
  assert.match(html, /class="card-fold" aria-expanded="false"[^>]*aria-label="Show Report"/);
  assert.match(html, /hidden="">.*kept/s);
});

test('page approvals use a section heading and keep their labelled commands in order', async () => {
  const html = await render('page', { ...pending, acknowledge: true });
  assert.match(html, /<h2[^>]*>Run a command<\/h2>/);
  assert.match(html, /Cancel request<\/button>ALLOW/);
  assert.match(html, /role="status">Awaiting answer<.*?<\/header>/s);
  assert.match(html, /ALLOW<button[^>]*>Done<\/button>/);
  assert.doesNotMatch(html, /card-stoplights|card-fold/);
});

test('own and child windows share the control band and put the subject after the label', async () => {
  const own = await render(false, pending);
  const child = await render(false, { ...pending, source: { title: 'Sidebar review', open() {} } });
  assert.match(own, /interaction-card-banded/);
  assert.doesNotMatch(own, /interaction-card-source/);
  assert.match(child, /class="card-stoplights".*Open session: Sidebar review.*Approval needed.*role="heading" aria-level="2">Run a command/s);
});
