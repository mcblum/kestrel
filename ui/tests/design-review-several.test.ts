// One design review per conversation (Matt, 2026-12-21): a card showing several designs reads each design's screens on
// its own (src/designCard.ts), lists every screen by design, docked and in full screen alike (design/review-screens,
// 2026-12-21), and its credit line follows the screen on show (src/components/DesignReviewCard.tsx).
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ViteDevServer } from 'vite';
import { designButtons, passDrawings, type DesignResult, type DesignShot } from '@kestrel/agent-contract/reviews';
import { mergedPayload, type DesignSlice } from '@kestrel/agent-contract/reviews';
import type { Suggestion } from '@kestrel/agent-contract/core';

const g = globalThis as Record<string, unknown>;
g.window ??= { __KESTREL__: { port: 1, token: 't' }, location: { hash: '' }, addEventListener() {}, removeEventListener() {} };
g.WebSocket ??= class { close() {} send() {} };
g.fetch = () => new Promise(() => {});

const { designCardView } = await import('../src/designCard.ts');
const { byDesign, openIn, screenCount, soloProgress, statusLabel, screenStatus } = await import('../src/designRounds.ts');

const shots = (id: string, names: string[]): DesignShot[] => names.flatMap((n) => ['light', 'dark'].map((s) => ({ name: `${n.toLowerCase()}-${s}.png`, caption: `${n} · ${s}`, sessionId: 'home', kind: 'attachment' as const, ref: `${id}/${n}-${s}` })));
function slice(id: string, title: string, designer: string, names: string[]): DesignSlice {
  const all = shots(id, names);
  const facts: Omit<DesignResult, 'shots'> = { designerId: id, starterId: 'host', title, agent: 'codex', designer, model: `Codex · ${designer}`, live: null, spend: { pass: 100, total: 100 } };
  return { part: { ...facts, pass: 1 }, drawings: passDrawings(all, null).drawings, shots: all, decisions: {} };
}
const review = (): Suggestion => ({
  id: 'k1', sessionId: 'host', kind: 'design', title: 'Look at the design', buttons: designButtons('screenshots'), state: 'open', createdAt: 1,
  payload: { ...mergedPayload([slice('a', 'Draw the cart', 'Astra', ['Cart', 'Coupon']), slice('b', 'Draw the receipt', 'Nova', ['Receipt', 'Cart'])])!, draft: 'host.a.x' },
});

test('a review of several designs: each design’s screens read on their own, the title names the first and how many more', () => {
  const view = designCardView(review())!;
  assert.equal(view.title, 'Draw the cart and 1 more');
  assert.deepEqual(view.designs.map((d) => [d.id, d.title, d.designer]), [['a', 'Draw the cart', 'Astra'], ['b', 'Draw the receipt', 'Nova']]);
  // Both designs have a "Cart": the card tells them apart by the design, and each keeps its own key and pictures.
  assert.deepEqual(view.drawings.map((d) => [d.name, d.key, d.design]), [
    ['Cart (Draw the cart)', 'cart', 'a'], ['Coupon', 'coupon', 'a'], ['Receipt', 'receipt#b', 'b'], ['Cart (Draw the receipt)', 'cart#b', 'b'],
  ]);
  assert.deepEqual(view.screens.find((s) => s.name === 'Cart (Draw the receipt)')!.variants.map((v) => view.pictures[v.picture]!.name), ['b/Cart-light', 'b/Cart-dark']);
});

test('says on the open card that one design’s screenshots did not all arrive, whichever stands first', () => {
  const [a, b] = [slice('a', 'Draw the cart', 'Astra', ['Cart']), slice('b', 'Draw the receipt', 'Nova', ['Receipt'])];
  const short = { ...b, part: { ...b.part, shotsLeft: 1 } };
  const card = { ...review(), payload: { ...mergedPayload([a, short])! } };
  assert.equal(designCardView(card)!.notice, '1 more of “Draw the receipt” could not be brought here.');
  assert.equal(designCardView({ ...card, line: 'Answer again.' })!.notice, 'Answer again. 1 more of “Draw the receipt” could not be brought here.');
  assert.equal(designCardView({ ...card, payload: { ...mergedPayload([short])! } })!.notice, '1 more could not be brought here.');
  assert.equal(designCardView(review())!.notice, undefined);
});

test('a card of one design has no designs to group', () => {
  const one = review();
  const view = designCardView({ ...one, payload: { ...mergedPayload([slice('a', 'Draw the cart', 'Astra', ['Cart'])])! } })!;
  assert.deepEqual(view.designs, []);
  assert.equal(view.drawings[0]!.design, undefined);
  assert.equal(view.title, 'Draw the cart');
});

test('screens grouped by design, in the order the designs first appear, approved ones in place', () => {
  const list = [{ k: 1, design: 'A' }, { k: 2, design: 'B' }, { k: 3, design: 'A' }];
  assert.deepEqual(byDesign(list).map((x) => [x.design, x.drawings.map((d) => d.k)]), [['A', [1, 3]], ['B', [2]]]);
  assert.deepEqual(byDesign([{ k: 1 }]).map((x) => x.design), [undefined]);
});

test('two designs of one title stay apart: the list groups by the design’s id', () => {
  const list = [{ k: 1, design: 'Draw it', designId: 'a' }, { k: 2, design: 'Draw it', designId: 'b' }, { k: 3, design: 'Draw it', designId: 'a' }];
  assert.deepEqual(byDesign(list).map((x) => [x.id, x.design, x.drawings.map((d) => d.k)]), [['a', 'Draw it', [1, 3]], ['b', 'Draw it', [2]]]);
});

test('a row’s status, a group’s open count and the heading’s count', () => {
  const d = (key: string, state: 'waiting' | 'revised' | 'approved') => ({ key, name: key, state });
  assert.deepEqual([d('a', 'waiting'), d('b', 'revised'), d('c', 'approved')].map((x) => statusLabel(screenStatus(x, []))), ['Open', 'Revised', 'Approved']);
  assert.equal(statusLabel(screenStatus(d('a', 'waiting'), ['a'])), 'To revise');
  // Revised counts toward open.
  assert.equal(openIn([d('a', 'waiting'), d('b', 'revised'), d('c', 'approved')]), 2);
  assert.deepEqual([screenCount(1), screenCount(48)], ['1 screen', '48 screens']);
  assert.equal(soloProgress(d('a', 'revised'), []), '1 screen · Revised');
  assert.equal(soloProgress(undefined, []), undefined);
});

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

/** The card as DesignReview.tsx gives it: each screen known by its drawing's key, its name only shown (`label`). */
async function render(initialScreen: string, card: Suggestion = review()): Promise<string> {
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { DesignReviewCard } = await vite.ssrLoadModule('/src/components/DesignReviewCard.tsx');
  const view = designCardView(card)!;
  const url = (n: number) => `/p/${n}.png`;
  const screens = view.screens.map((s) => ({ name: s.id, label: s.name, variants: s.variants.map((v) => ({ label: v.label, url: url(v.picture) })) }));
  const drawings = view.drawings.map((d) => ({ key: d.id, name: d.id, label: d.name, state: d.state, design: d.design, versions: d.versions.map((v) => ({ pass: v.pass, variants: v.variants.map((x) => ({ label: x.label, url: url(x.picture) })) })) }));
  const noop = () => {};
  return renderToStaticMarkup(createElement(DesignReviewCard, {
    title: view.title, designer: view.designer, model: view.model, tokens: view.tokens, spend: view.spend, screens, drawings, designs: view.designs,
    initialScreen, onAnswer: noop, openDesigner: noop, onScreen: noop,
  }));
}

test('the credit line follows the screen on show; the list counts progress across every design', async () => {
  const cart = await render('coupon#a');
  assert.match(cart, /Drawn by Astra <span>· Codex · Astra<\/span>/);
  assert.match(cart, /<div class="dr-screen-total"><strong>4 screens<\/strong><span>4 open · 0 approved<\/span><\/div>/);
  // With a list on show the credit line does not repeat the count.
  assert.doesNotMatch(cart, /dr-cost">[^<]*open/);
  const receipt = await render('receipt#b');
  assert.match(receipt, /Drawn by Nova <span>· Codex · Nova<\/span>/);
});

const rowsOf = (html: string) => [...html.matchAll(/<h3>([^<]+)<span>(\d+)<\/span><\/h3>|<button type="button" class="dr-screen" aria-pressed="(true|false)" title="[^"]+">.*?<span>([^<]+)<\/span><small data-status="[^"]+">.*?<\/svg>([^<]+)<\/small><\/button>/g)]
  .map((x) => (x[1] ? `# ${x[1]} (${x[2]})` : `${x[3] === 'true' ? '>' : ' '} ${x[4]} · ${x[5]}`));

test('the docked card lists every screen beside the screenshot, grouped by design, the one on show pressed; no dropdown', async () => {
  const html = await render('coupon#a');
  assert.doesNotMatch(html, /<select/);
  assert.match(html, /<section class="dr-pair-list" aria-label="Screens">/);
  assert.deepEqual(rowsOf(html), ['# Draw the cart (2)', '  Cart (Draw the cart) · Open', '> Coupon · Open', '# Draw the receipt (2)', '  Receipt · Open', '  Cart (Draw the receipt) · Open']);
  // A name cut to one line is whole in the row's tooltip.
  assert.match(html, /aria-pressed="false" title="Cart \(Draw the cart\)">/);
  // Under the screenshot: its name and version.
  assert.match(html, /<figcaption><strong>Coupon<\/strong><span>Version 1<\/span>/);
});

test('the full-screen list is the same component: approved screens in place, statuses and selection from the model', async () => {
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { ScreenList } = await vite.ssrLoadModule('/src/components/DesignRounds.tsx');
  const row = (name: string, design: string, state = 'waiting') => ({ key: name, name, state, design, designId: design, versions: [], thumb: '' });
  const drawings = [row('Cart', 'Draw the cart'), row('Receipt', 'Draw the receipt', 'approved'), row('Coupon', 'Draw the cart', 'revised'), row('Tip', 'Draw the receipt')];
  const list = renderToStaticMarkup(createElement(ScreenList, { m: { drawings, current: drawings[2], marked: ['Tip'], select() {} } }));
  assert.match(list, /<strong>4 screens<\/strong><span>3 open · 1 approved<\/span>/);
  assert.deepEqual(rowsOf(list), ['# Draw the cart (2)', '  Cart · Open', '> Coupon · Revised', '# Draw the receipt (2)', '  Receipt · Approved', '  Tip · To revise']);
});

test('a card of one screen has no list: the credit line says where it stands', async () => {
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { DesignReviewCard } = await vite.ssrLoadModule('/src/components/DesignReviewCard.tsx');
  const variants = [{ label: 'Light', url: '/p/1.png' }, { label: 'Dark', url: '/p/2.png' }];
  const html = renderToStaticMarkup(createElement(DesignReviewCard, {
    title: 'One', designer: 'Astra', model: 'Codex', tokens: 10, screens: [{ name: 'Cart', variants }],
    drawings: [{ key: 'cart', name: 'Cart', state: 'waiting', versions: [{ pass: 1, variants }] }], onAnswer() {}, openDesigner() {}, onScreen() {},
  }));
  assert.doesNotMatch(html, /dr-screen-list/);
  assert.match(html, /10 tokens · 1 screen · Open/);
});

test('two designs of one title with a screen of one name: each is its own row, picked and shown by its key', async () => {
  const twin = review();
  const card = { ...twin, payload: { ...mergedPayload([slice('a', 'Draw the cart', 'Astra', ['Cart']), slice('b', 'Draw the cart', 'Nova', ['Cart'])])!, draft: 'host.a.x' } };
  const view = designCardView(card)!;
  assert.deepEqual(view.drawings.map((d) => [d.key, d.name]), [['cart', 'Cart (Draw the cart, 1)'], ['cart#b', 'Cart (Draw the cart, 2)']]);
  const html = await render('cart#b', card);
  assert.match(html, /<figcaption><strong>Cart \(Draw the cart, 2\)<\/strong>/);
  assert.match(html, /Drawn by Nova/);
  assert.deepEqual(rowsOf(html).filter((r) => !r.startsWith('#')), ['  Cart (Draw the cart, 1) · Open', '> Cart (Draw the cart, 2) · Open']);
});

test('a legacy draft moves only onto the screens of the designer it was made for: names and bare keys', async () => {
  const { draftToKeys } = await import('../src/designDraft.ts');
  const screens = [
    { key: 'cart#a', label: 'Cart (Draw the cart)', owner: 'a' }, { key: 'tip#a', label: 'Tip', owner: 'a' },
    { key: 'cart#b', label: 'Cart (Draw the receipt)', owner: 'b' },
  ];
  const stored: Record<string, string> = {
    comments: JSON.stringify([{ screen: 'Cart (Draw the cart)', body: 'Wider.' }, { screen: null, body: 'All good.' }, { screen: 'Cart (Draw the receipt)', body: 'B’s, by name' }]),
    commentEditor: JSON.stringify({ index: -1, screen: 'tip', body: 'Hm' }),
    typed: JSON.stringify({ cart: 'half', 'cart#b': 'kept' }),
    screen: 'host.a.x|Tip',
    version: 'host.a.x|cart@2',
    revise: JSON.stringify(['cart']),
  };
  // The draft was made for A (`host.a.x`): its names and bare keys are A's.
  const moved = draftToKeys((part) => stored[part] ?? '', screens, 'a');
  assert.deepEqual(JSON.parse(moved.comments!), [{ screen: 'cart#a', label: 'Cart (Draw the cart)', body: 'Wider.' }, { screen: null, body: 'All good.' }, { screen: 'Cart (Draw the receipt)', body: 'B’s, by name' }]);
  assert.deepEqual(JSON.parse(moved.commentEditor!), { index: -1, screen: 'tip#a', label: 'tip', body: 'Hm' });
  assert.deepEqual(JSON.parse(moved.typed!), { 'cart#a': 'half', 'cart#b': 'kept' });
  assert.equal(moved.screen, 'host.a.x|tip#a');
  assert.equal(moved.version, 'host.a.x|cart#a@2');
  assert.deepEqual(JSON.parse(moved.revise!), ['cart#a']);
  assert.deepEqual(draftToKeys((part) => (moved as Record<string, string>)[part] ?? stored[part] ?? '', screens, 'a'), {});
  // With no designer to name, nothing legacy moves.
  assert.deepEqual(draftToKeys((part) => stored[part] ?? '', screens, null), {});
});

test('each design’s own live preview: linked for the design on show or beside the screens when it has none, never another’s', async () => {
  const a = slice('a', 'Draw the cart', 'Astra', ['Cart']);
  const live = slice('m', 'Draw the map', 'Nova', []);
  const card = { ...review(), payload: { ...mergedPayload([{ ...a, part: { ...a.part, live: { kind: 'browser', url: 'http://localhost:5173/cart' } } }, { ...live, part: { ...live.part, live: { kind: 'browser', url: 'http://localhost:5174/map' } } }])!, draft: 'host.a.x' } };
  const view = designCardView(card)!;
  assert.deepEqual(view.designs.map((d) => [d.id, d.previewUrl]), [['a', 'http://localhost:5173/cart'], ['m', 'http://localhost:5174/map']]);
  assert.equal(view.canApprove, true);
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { DesignReviewCard } = await vite.ssrLoadModule('/src/components/DesignReviewCard.tsx');
  const screens = view.screens.map((s) => ({ name: s.id, label: s.name, variants: s.variants.map((v) => ({ label: v.label, url: `/p/${v.picture}.png` })) }));
  const drawings = view.drawings.map((d) => ({ key: d.id, name: d.id, label: d.name, state: d.state, design: d.design, versions: d.versions.map((v) => ({ pass: v.pass, variants: v.variants.map((x) => ({ label: x.label, url: `/p/${x.picture}.png` })) })) }));
  const html = renderToStaticMarkup(createElement(DesignReviewCard, { title: view.title, designer: view.designer, model: view.model, tokens: 0, screens, drawings, designs: view.designs, previewUrl: view.previewUrl, initialScreen: 'cart#a', onAnswer() {}, openDesigner() {}, onScreen() {} }));
  assert.match(html, /href="http:\/\/localhost:5173\/cart\?theme=light"[^>]*>Live preview </);
  assert.match(html, /href="http:\/\/localhost:5174\/map\?theme=light"[^>]*>Live preview of Draw the map/);
});

test('Looks right is not offered while a design of the review has nothing to show, by the server’s one rule', () => {
  const nothing = slice('n', 'Draw the map', 'Nova', []);
  const card = { ...review(), payload: { ...mergedPayload([slice('a', 'Draw the cart', 'Astra', ['Cart']), nothing])!, draft: 'host.a.x' } };
  assert.equal(designCardView(card)!.looksRight, false);
  // Each screen's decision and Send back stay open (finding 7).
  assert.equal(designCardView(card)!.canApprove, true);
});

test('taking the first design off the review moves no screen’s identity: B’s drafts still match, A’s land on nothing', async () => {
  const { withoutDesigner } = await import('@kestrel/agent-contract/reviews');
  const { draftToKeys } = await import('../src/designDraft.ts');
  const both = { ...review(), payload: { ...mergedPayload([slice('a', 'Draw the cart', 'Astra', ['Screen 0']), slice('b', 'Draw the receipt', 'Nova', ['Screen 0'])])!, draft: 'host.a.x' } };
  const before = designCardView(both)!;
  assert.deepEqual(before.drawings.map((d) => [d.key, d.id]), [['screen 0', 'screen 0#a'], ['screen 0#b', 'screen 0#b']]);
  const after = designCardView({ ...both, payload: withoutDesigner(both.payload, 'a')! })!;
  // The card re-keys B's drawing (it is first now); its identity in the window stays.
  assert.deepEqual(after.drawings.map((d) => [d.key, d.id]), [['screen 0', 'screen 0#b']]);
  const screens = after.screens.map((s) => ({ key: s.id, label: s.name, owner: s.owner }));
  const stored: Record<string, string> = {
    comments: JSON.stringify([{ screen: 'screen 0#a', body: 'A’s note' }, { screen: 'screen 0#b', body: 'B’s note' }]),
    revise: JSON.stringify(['screen 0#a']),
    screen: 'host.a.x|screen 0#b',
  };
  // Nothing moves: A's identity names no screen now, so its drafts never land on B's, and B's already match.
  assert.deepEqual(draftToKeys((part) => stored[part] ?? '', screens, 'a'), {});
  assert.equal(after.drawings.some((d) => d.id === 'screen 0#a'), false);
  // The reviewer's case: A's draft from before (`host.a.x`) under the bare key `cart`, first migrated after A was taken off.
  const legacy = { comments: JSON.stringify([{ screen: 'screen 0', body: 'A’s, from before' }]) } as Record<string, string>;
  assert.deepEqual(draftToKeys((part) => legacy[part] ?? '', after.screens.map((s) => ({ key: s.id, label: s.name, owner: s.owner })), 'a'), {});
  // Before A left, the same entry was A's, and moved onto A's screen, not B's.
  const old = draftToKeys((part) => legacy[part] ?? '', before.screens.map((s) => ({ key: s.id, label: s.name, owner: s.owner })), 'a');
  assert.deepEqual(JSON.parse(old.comments!).map((c: { screen: string }) => c.screen), ['screen 0#a']);
});

test('the plain layout of a review of preview-only designs (final pass) links every design’s own preview', async () => {
  const a = slice('a', 'Draw the cart', 'Astra', []);
  const m = slice('m', 'Draw the map', 'Nova', []);
  const card = { ...review(), payload: { ...mergedPayload([{ ...a, part: { ...a.part, live: { kind: 'browser', url: 'http://localhost:5173/cart' } } }, { ...m, part: { ...m.part, live: { kind: 'browser', url: 'http://localhost:5174/map' } } }])!, finalPass: true, draft: 'host.a.x' } };
  const view = designCardView(card)!;
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { DesignReviewCard } = await vite.ssrLoadModule('/src/components/DesignReviewCard.tsx');
  for (const extra of [{ finalPass: true }, { paused: true }]) {
    const html = renderToStaticMarkup(createElement(DesignReviewCard, { title: view.title, designer: view.designer, model: view.model, tokens: 0, screens: [], drawings: [], designs: view.designs, previewUrl: view.previewUrl, ...extra, onAnswer() {}, openDesigner() {} }));
    assert.match(html, /href="http:\/\/localhost:5173\/cart"[^>]*>Live preview of Draw the cart/);
    assert.match(html, /href="http:\/\/localhost:5174\/map"[^>]*>Live preview of Draw the map/);
  }
});

test('with another design unseen, the visible one can still be commented on, approved screen by screen and sent back; only Looks right waits', async () => {
  const nothing = slice('n', 'Draw the map', 'Nova', []);
  const card = { ...review(), payload: { ...mergedPayload([slice('a', 'Draw the cart', 'Astra', ['Cart', 'Coupon']), nothing])!, draft: 'host.a.x' } };
  const view = designCardView(card)!;
  assert.deepEqual([view.canApprove, view.looksRight], [true, false]);
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { DesignReviewCard } = await vite.ssrLoadModule('/src/components/DesignReviewCard.tsx');
  const screens = view.screens.map((s) => ({ name: s.id, label: s.name, variants: s.variants.map((v) => ({ label: v.label, url: `/p/${v.picture}.png` })) }));
  const drawings = view.drawings.map((d) => ({ key: d.id, name: d.id, label: d.name, state: d.state, design: d.design, versions: d.versions.map((v) => ({ pass: v.pass, variants: v.variants.map((x) => ({ label: x.label, url: `/p/${x.picture}.png` })) })) }));
  const html = renderToStaticMarkup(createElement(DesignReviewCard, { title: view.title, designer: view.designer, model: view.model, tokens: 0, screens, drawings, designs: view.designs, canApprove: view.canApprove, canLooksRight: view.looksRight, initialScreen: 'cart#a', onAnswer() {}, openDesigner() {}, onScreen() {} }));
  assert.match(html, /aria-label="Comment on Cart"/);
  assert.match(html, />Approve screen<\/button>/);
  // A send-back of Cart, the Coupon approved, goes as the server reads it, by the card's keys.
  const { decisionsText } = await import('../src/designCard.ts');
  const approvedCoupon = { ...view, drawings: view.drawings.map((d) => (d.name === 'Coupon' ? { ...d, state: 'approved' as const } : d)) };
  assert.deepEqual(JSON.parse(decisionsText(approvedCoupon, [{ screen: 'cart#a', label: 'Cart', body: 'Wider.' }])!), { revise: { cart: 'Wider.' }, approve: ['coupon'] });
});

test('the reviewer’s fixture: A’s legacy draft under the bare key `cart`, first migrated after A was removed, never lands on B’s `cart#B`', async () => {
  const { withoutDesigner } = await import('@kestrel/agent-contract/reviews');
  const { draftToKeys } = await import('../src/designDraft.ts');
  const both = { ...review(), payload: { ...mergedPayload([slice('A', 'Draw the cart', 'Astra', ['Cart']), slice('B', 'Draw the receipt', 'Nova', ['Cart'])])!, draft: 'host.A.x1' } };
  const onlyB = designCardView({ ...both, payload: withoutDesigner(both.payload, 'A')! })!;
  assert.deepEqual(onlyB.screens.map((s) => [s.key, s.id]), [['cart', 'cart#B']]);
  const stored = { comments: JSON.stringify([{ screen: 'cart', body: 'A’s note' }]), typed: JSON.stringify({ cart: 'A typing' }) } as Record<string, string>;
  const { draftDesignerOf } = await import('@kestrel/agent-contract/reviews');
  assert.equal(draftDesignerOf('host.A.x1'), 'A');
  assert.deepEqual(draftToKeys((part) => stored[part] ?? '', onlyB.screens.map((s) => ({ key: s.id, label: s.name, owner: s.owner })), draftDesignerOf('host.A.x1')), {});
});

for (const layout of ['rounds', 'plain'] as const) {
  test(`a widget-only design gets its own Open link (${layout} layout), which opens its designer, and so counts as seen`, async () => {
    const a = slice('a', 'Draw the cart', 'Astra', layout === 'rounds' ? ['Cart'] : []);
    const w = slice('w', 'Draw the map', 'Nova', []);
    const card = { ...review(), payload: { ...mergedPayload([{ ...a, part: { ...a.part, live: { kind: 'browser', url: 'http://localhost:5173/cart' } } }, { ...w, part: { ...w.part, live: { kind: 'widget', title: 'Map' } } }])!, draft: 'host.a.x' } };
    const view = designCardView(card)!;
    assert.equal(view.looksRight, true);
    assert.deepEqual(view.designs.map((d) => [d.id, d.previewUrl ?? null, d.widget ?? null]), [['a', 'http://localhost:5173/cart', null], ['w', null, 'Map']]);
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { DesignReviewCard } = await vite.ssrLoadModule('/src/components/DesignReviewCard.tsx');
    const screens = view.screens.map((s) => ({ name: s.id, label: s.name, variants: s.variants.map((v) => ({ label: v.label, url: `/p/${v.picture}.png` })) }));
    const drawings = view.drawings.map((d) => ({ key: d.id, name: d.id, label: d.name, state: d.state, design: d.design, versions: d.versions.map((v) => ({ pass: v.pass, variants: v.variants.map((x) => ({ label: x.label, url: `/p/${x.picture}.png` })) })) }));
    const html = renderToStaticMarkup(createElement(DesignReviewCard, { title: view.title, designer: view.designer, model: view.model, tokens: 0, screens, drawings, designs: view.designs, previewUrl: view.previewUrl, ...(layout === 'rounds' ? { initialScreen: 'cart#a' } : { finalPass: true }), onAnswer() {}, openDesigner() {}, onScreen() {} }));
    assert.match(html, /<button type="button" class="link-button"[^>]*>Open Draw the map<\/button>/);
  });
}
