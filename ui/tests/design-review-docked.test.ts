// The docked design review card (design/design-review-docked): one comments row under the screenshot, the editor in the
// footer in place of the decisions, and the same comments and open editor the full-screen view reads and writes.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ViteDevServer } from 'vite';
import { commentCount, commentSummary } from '../src/designComments.ts';

const g = globalThis as Record<string, unknown>;
g.window ??= { __KESTREL__: { port: 1, token: 't' }, location: { hash: '' }, addEventListener() {}, removeEventListener() {} };

test('the row names how many comments and each screen they are on once, in the order first commented on', () => {
  const comments = [{ screen: 'Bearings', body: 'a' }, { screen: 'Composer', body: 'b' }, { screen: 'Bearings', body: 'c' }, { screen: null, body: 'd' }];
  assert.equal(commentSummary(comments), 'Bearings · Composer · Whole design');
  assert.equal(commentCount(comments), '4 comments');
  assert.equal(commentCount(comments.slice(0, 1)), '1 comment');
});

const screens = ['Bearings', 'Followup list', 'Composer'].map((name) => ({ name, variants: [{ label: 'Light', url: `/${name}-l.png` }, { label: 'Dark', url: `/${name}-d.png` }] }));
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
    title: 'Followup Navigation', designer: 'Design and Visual+', model: 'Codex', tokens: 18420, screens, onAnswer: noop, openDesigner: noop, ...props,
  }));
}

const footer = (html: string) => html.slice(html.indexOf('class="dr-footer"'));
const buttons = (html: string) => [...html.matchAll(/<button[^>]*class="(primary|secondary)-button"[^>]*>(?:<svg.*?<\/svg>)?([^<]*)<\/button>/g)].map((m) => `${m[1]}:${m[2]}`);
const seed = [{ screen: 'Bearings', body: 'More room.' }, { screen: 'Composer', body: 'Keep the project.' }, { screen: null, body: 'One label.' }];

test('no comments: the row says so with Add a comment, and Looks right is the primary', async () => {
  const html = await render({});
  assert.match(html, /<section class="dr-notes" aria-label="Comments">/);
  assert.match(html, /No comments yet/);
  assert.deepEqual(buttons(html), ['secondary:Add a comment', 'secondary:Talk to the designer', 'primary:Looks right']);
  assert.doesNotMatch(html, /textarea|Send back/);
});

test('saved comments: the folded row counts them and names their screens; Send back with comments is the primary, last', async () => {
  const html = await render({ initialComments: seed });
  assert.match(html, /aria-expanded="false"><svg[^]*?<\/svg><strong>3 comments<\/strong><span>Bearings · Composer · Whole design<\/span>/);
  assert.doesNotMatch(html, /dr-notes-list/);
  assert.deepEqual(buttons(footer(html)), ['secondary:Talk to the designer', 'secondary:Looks right', 'primary:Send back with comments']);
});

test('unfolded, each comment shows its scope and body with a pencil to edit it', async () => {
  const { saveCardSetting } = await vite.ssrLoadModule('/src/cardMinimized.ts');
  saveCardSetting('unfold.commentsOpen', '1');
  saveCardSetting('unfold.comments', JSON.stringify(seed));
  const html = await render({ stateKey: 'unfold' });
  assert.match(html, /aria-expanded="true"/);
  assert.match(html, /<strong>Whole design<\/strong><p>One label\.<\/p><\/div><button type="button" class="icon-button dr-comment-edit" title="Edit comment" aria-label="Edit comment on Whole design">/);
});

test('editing: the editor takes the footer in place of the decisions, on the screen or the whole design, and Add waits', async () => {
  const html = await render({ initialComments: seed, initialEditor: { index: 0, screen: 'Bearings', body: 'More room.' } });
  const foot = footer(html);
  assert.match(foot, /<form class="dr-comment-form"><h3>Edit comment<\/h3><label for="dr-docked-comment-scope">Comment on<\/label>/);
  assert.match(foot, /<option value="">Whole design<\/option><option value="Bearings" selected="">Bearings<\/option>/);
  assert.deepEqual(buttons(foot), ['secondary:Cancel', 'primary:Save comment']);
  assert.doesNotMatch(foot, /Looks right|Talk to the designer|Send back/);
  assert.match(html, /class="secondary-button" disabled=""><svg[^]*?<\/svg>Add a comment/);
});

test('a single screen leaves the scope out', async () => {
  const html = await render({ screens: screens.slice(0, 1), initialEditor: { index: -1, screen: null, body: '' } });
  assert.match(footer(html), /<h3>New comment<\/h3><textarea/);
  assert.doesNotMatch(html, /Comment on/);
});

test('the final pass takes no comments', async () => {
  const html = await render({ finalPass: true, initialComments: seed, initialEditor: { index: -1, screen: null, body: 'x' } });
  assert.doesNotMatch(html, /dr-notes|Add a comment|textarea|Send back/);
  assert.deepEqual(buttons(footer(html)), ['secondary:Chat with designer', 'primary:Looks good']);
});

test('paused: no comments, only talking it through', async () => {
  const html = await render({ paused: true, canApprove: false, initialComments: seed });
  assert.doesNotMatch(html, /dr-notes|Send back with comments|Looks right/);
  assert.deepEqual(buttons(footer(html)), ['primary:Talk to the designer']);
});

test('answered: the outcome, as before', async () => {
  const html = await render({ answer: { kind: 'returned', note: 'Bearings: More room.' } });
  assert.match(html, /Sent back with your note<\/b><blockquote>Bearings: More room\.<\/blockquote>/);
  assert.doesNotMatch(html, /dr-notes|Add a comment/);
});

test('a named card reads the comments and the unfinished edit kept for it, the very ones full screen reads and writes', async () => {
  const { saveCardSetting } = await vite.ssrLoadModule('/src/cardMinimized.ts');
  saveCardSetting('shared.comments', JSON.stringify(seed.slice(0, 1)));
  saveCardSetting('shared.commentEditor', JSON.stringify({ index: -1, screen: 'Composer', body: 'Half written' }));
  const html = await render({ stateKey: 'shared' });
  assert.match(html, /<strong>1 comment<\/strong><span>Bearings<\/span>/);
  assert.match(footer(html), /<h3>New comment<\/h3>[^]*<option value="Composer" selected="">[^]*>Half written<\/textarea>/);
});

test('no screenshot but Looks right allowed: Talk to the designer stays the primary, last (designButtons)', async () => {
  const html = await render({ screens: [], previewUrl: '/preview', unavailable: 'No screenshot.' });
  assert.deepEqual(buttons(footer(html)), ['secondary:Looks right', 'primary:Talk to the designer']);
});

test('the screenshot area is as tall as the tallest screenshot for its width, whichever is on show', async () => {
  const { stageRatio } = await import('../src/designStage.ts');
  assert.equal(stageRatio([]), null);
  assert.equal(stageRatio([{ width: 1600, height: 900 }, { width: 1200, height: 900 }, { width: 0, height: 0 }]), 0.75);
});
