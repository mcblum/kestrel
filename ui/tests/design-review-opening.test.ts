// Which screen and version a design card opens on (designRounds.ts `cardShown`): the newest version of the first screen
// that changed (revised before waiting), docked and in full screen alike; a screen or version picked on this card is
// kept while the person stays on it, and one picked on an earlier pass's card does not carry over.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createRequire } from 'node:module';
import type { ViteDevServer } from 'vite';

const g = globalThis as Record<string, unknown>;
g.window ??= { __KESTREL__: { port: 1, token: 't' }, location: { hash: '' }, addEventListener() {}, removeEventListener() {} };
// Full screen is a portal, which a server render leaves out: drawn in place here (set before React DOM is first imported).
g.document ??= { body: {} };
(createRequire(import.meta.url)('react-dom') as { createPortal: unknown }).createPortal = (node: unknown) => node;

const variants = (name: string, pass: number) => [{ label: 'Light', url: `/${name}-${pass}-l.png` }, { label: 'Dark', url: `/${name}-${pass}-d.png` }];
const names = ['Job details', 'Jobs list', 'Schedule'];
const screens = names.map((name) => ({ name, variants: variants(name, name === 'Jobs list' ? 2 : 1) }));
// Job details was approved on the first pass; Jobs list was sent back and redrawn; Schedule is still waiting.
const drawings = [
  { key: 'job details', name: 'Job details', state: 'approved', approved: 1, versions: [{ pass: 1, variants: variants('Job details', 1) }] },
  { key: 'jobs list', name: 'Jobs list', state: 'revised', versions: [{ pass: 1, variants: variants('Jobs list', 1) }, { pass: 2, variants: variants('Jobs list', 2) }] },
  { key: 'schedule', name: 'Schedule', state: 'waiting', versions: [{ pass: 1, variants: variants('Schedule', 1) }] },
];
let vite: ViteDevServer;

before(async () => {
  const { createServer } = await import('vite');
  const { fileURLToPath } = await import('node:url');
  vite = await createServer({
    configFile: false,
    esbuild: { jsx: 'automatic' },
    root: fileURLToPath(new URL('..', import.meta.url)),
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
});
after(() => vite.close());

async function render(props: Record<string, unknown>): Promise<string> {
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { DesignReviewCard } = await vite.ssrLoadModule('/src/components/DesignReviewCard.tsx');
  const noop = () => {};
  return renderToStaticMarkup(createElement(DesignReviewCard, {
    title: 'Scheduled jobs', designer: 'Kestrel Design', model: 'Codex', tokens: 6100, screens, drawings, onAnswer: noop, openDesigner: noop, onCancel: noop, onScreen: noop, ...props,
  }));
}

test('a redrawn card opens on the newest version of the first screen that changed, not on Version 1 of an approved one', async () => {
  const html = await render({});
  assert.match(html, /<img src="\/Jobs list-2-l\.png" alt="Jobs list in Light"/);
  assert.match(html, /<figcaption>[\s\S]*Version 2/);
});

test('full screen opens on the same screen and version as the docked card', async () => {
  const html = await render({ initialLarge: true });
  const dialog = html.slice(html.indexOf('<dialog'));
  assert.match(dialog, /Jobs list · Version 2/);
  assert.match(dialog, /src="\/Jobs list-2-l\.png"/);
});

test('rules: a choice stamped with this card holds; one from another card, or kept before stamps, does not', async () => {
  const { cardShown, stampKept, versionKept } = await vite.ssrLoadModule('/src/designRounds.ts');
  const base = { names, drawings, card: 'card-2' };
  // Nothing picked: the first revised screen, newest version.
  assert.deepEqual(cardShown({ ...base, keptScreen: '', keptVersion: '' }), { index: 1, pass: 2 });
  // Picked on this card: the screen and the earlier version stay while the person stays on it.
  assert.deepEqual(cardShown({ ...base, keptScreen: stampKept('card-2', 'Jobs list'), keptVersion: versionKept('card-2', 'Jobs list', 1) }), { index: 1, pass: 1 });
  // A version picked on the screen the card opened on, without picking the screen, holds too; on another screen it does not.
  assert.deepEqual(cardShown({ ...base, keptScreen: '', keptVersion: versionKept('card-2', 'Jobs list', 1) }), { index: 1, pass: 1 });
  assert.deepEqual(cardShown({ ...base, keptScreen: stampKept('card-2', 'Schedule'), keptVersion: versionKept('card-2', 'Jobs list', 1) }), { index: 2, pass: 1 });
  assert.deepEqual(cardShown({ ...base, keptScreen: stampKept('card-2', 'Job details'), keptVersion: '' }), { index: 0, pass: 1 });
  // Picked on an earlier pass's card (the design's draft outlives it), or kept before choices were stamped: not carried over.
  assert.deepEqual(cardShown({ ...base, keptScreen: stampKept('card-1', 'Job details'), keptVersion: versionKept('card-1', 'Jobs list', 1) }), { index: 1, pass: 2 });
  assert.deepEqual(cardShown({ ...base, keptScreen: 'Job details', keptVersion: '1' }), { index: 1, pass: 2 });
  // No screen revised: the first open one; none open: the first.
  const waiting = drawings.map((d) => (d.state === 'revised' ? { ...d, state: 'waiting' } : d));
  assert.deepEqual(cardShown({ ...base, drawings: waiting, keptScreen: '', keptVersion: '' }), { index: 1, pass: 2 });
  const approved = drawings.map((d) => ({ ...d, state: 'approved' }));
  assert.equal(cardShown({ ...base, drawings: approved, keptScreen: '', keptVersion: '' }).index, 0);
});

// Matt, 2026-12-20 ("Keep my place"): a newer pass that renews the card while the person is reviewing keeps the screen and
// version they were on; the pass raised after they answered opens on what changed.
test('a renewal keeps the place picked in the review; the pass after an answer opens on what changed', async () => {
  const { cardShown, stampKept, versionKept } = await vite.ssrLoadModule('/src/designRounds.ts');
  const { reviewIdOf } = await vite.ssrLoadModule('/src/designDraft.ts');
  const card = (id: string, draft: string, state = 'open') => ({ id, sessionId: 's1', state, payload: { designerId: 'd1', draft } });
  const before = reviewIdOf(card('card-1', 's1.d1.aaaa'));
  const picked = { keptScreen: stampKept(before, 'Job details'), keptVersion: versionKept(before, 'Job details', 1) };
  // Renewed (a new card, the same draft): still on Job details, version 1.
  assert.deepEqual(cardShown({ names, drawings, card: reviewIdOf(card('card-2', 's1.d1.aaaa')), ...picked }), { index: 0, pass: 1 });
  // After an answer the next pass has a new draft: it opens on the first revised screen, newest version.
  assert.deepEqual(cardShown({ names, drawings, card: reviewIdOf(card('card-3', 's1.d1.bbbb')), ...picked }), { index: 1, pass: 2 });
  // An answered card is the record of its own pass.
  assert.equal(reviewIdOf(card('card-1', 's1.d1.aaaa', 'answered')), 'card-1');
});
