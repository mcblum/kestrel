// Comments on a design reviewed screen by screen (design/review-comments/revision, signed off 2026-12-20): a box always
// under the screen's history, a posted comment under "You" with its delete, and the decisions it leads to. Commenting
// decides nothing: an open screen with a comment offers Ask for revision and Approve with comments; an approved screen
// keeps its comment with Reopen screen; the receipt counts the screens and the comments.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ViteDevServer } from 'vite';

const g = globalThis as Record<string, unknown>;
g.window ??= { __KESTREL__: { port: 1, token: 't' }, location: { hash: '' }, addEventListener() {}, removeEventListener() {} };

const variants = (name: string) => [{ label: 'Light', url: `/${name}-l.png` }, { label: 'Dark', url: `/${name}-d.png` }];
const screens = ['Job details', 'Jobs list', 'Schedule'].map((name) => ({ name, variants: variants(name) }));
const drawing = (name: string, state: 'waiting' | 'approved' | 'revised', comments?: string[]) => ({
  key: name.toLowerCase(), name, state, ...(state === 'approved' ? { approved: 1 } : {}), ...(comments ? { comments } : {}),
  versions: [{ pass: 1, variants: variants(name) }],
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

async function render(props: Record<string, unknown>): Promise<string> {
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { DesignReviewCard } = await vite.ssrLoadModule('/src/components/DesignReviewCard.tsx');
  const noop = () => {};
  return renderToStaticMarkup(createElement(DesignReviewCard, {
    title: 'Scheduled jobs and runs', designer: 'Kestrel Design', model: 'Codex', tokens: 6100, screens, onAnswer: noop, openDesigner: noop, onCancel: noop, onScreen: noop, ...props,
  }));
}

const buttons = (html: string) => [...html.matchAll(/<button[^>]*class="(primary|secondary)-button"([^>]*)>(?:<svg.*?<\/svg>)?([^<]*)(?:<svg.*?<\/svg>)?<\/button>/g)].map((m) => `${m[1]}${/disabled/.test(m[2]!) ? '(disabled)' : ''}:${m[3]}`);
const history = (html: string) => html.slice(html.indexOf('aria-label="Screen history"'), html.indexOf('</section>', html.indexOf('aria-label="Screen history"')));

test('an open screen with no comment: the box under its history, no hint, no Add comment; Approve screen is the primary', async () => {
  const html = await render({ drawings: [drawing('Job details', 'revised'), drawing('Jobs list', 'waiting'), drawing('Schedule', 'approved')] });
  assert.match(html, /<textarea[^>]*placeholder="Add a comment…"[^>]*aria-label="Comment on Job details"/);
  assert.match(html, /aria-label="Post comment"[^>]*disabled/);
  assert.doesNotMatch(html, /Add comment|Add a comment<|Enter to post|Shift \+ Enter|sends comments to Build|unsent/);
  assert.deepEqual(buttons(html), ['secondary:Talk to the designer', 'secondary:Next open screen', 'primary:Approve screen']);
});

test('a posted comment shows under “You” with its delete; Ask for revision is the primary, Approve with comments beside it', async () => {
  const html = await render({
    drawings: [drawing('Job details', 'revised'), drawing('Jobs list', 'waiting'), drawing('Schedule', 'approved')],
    initialComments: [{ screen: 'Job details', body: 'Please make the run history text slightly larger.' }],
  });
  const h = history(html);
  assert.match(h, /<strong>You<\/strong><button[^>]*aria-label="Remove comment"/);
  assert.match(h, /<p>Please make the run history text slightly larger\.<\/p>/);
  assert.deepEqual(buttons(html), ['secondary:Talk to the designer', 'secondary:Next open screen', 'secondary:Approve with comments', 'primary:Ask for revision']);
});

test('an approved screen keeps its comment, with Reopen screen; Next open screen is the primary while a screen is open', async () => {
  const html = await render({
    drawings: [drawing('Job details', 'approved', ['Please make the run history text slightly larger.']), drawing('Jobs list', 'waiting'), drawing('Schedule', 'approved')],
    // A card opens on what is still open (designRounds.ts `cardShown`): the approved screen is picked.
    initialScreen: 'Job details',
  });
  assert.match(history(html), /<strong>You<\/strong><button[^>]*aria-label="Remove comment"[\s\S]*Please make the run history text slightly larger\./);
  assert.match(html, /aria-label="Comment on Job details"/);
  assert.deepEqual(buttons(html), ['secondary:Talk to the designer', 'secondary:Reopen screen', 'primary:Next open screen']);
});

test('every screen approved: Looks right; answered, the receipt counts the screens and comments, with Done, and the comment stays without its delete', async () => {
  const all = [drawing('Job details', 'approved', ['Please make the run history text slightly larger.']), drawing('Jobs list', 'approved'), drawing('Schedule', 'approved')];
  const open = await render({ drawings: all });
  assert.deepEqual(buttons(open), ['secondary:Talk to the designer', 'secondary:Reopen screen', 'primary:Looks right']);
  const receipt = await render({ drawings: all, answer: { kind: 'approved' } });
  assert.match(receipt, /<b>All screens approved<\/b><p>3 screens · 1 comment<\/p>/);
  assert.match(receipt, />Done<\/button>/);
  assert.doesNotMatch(receipt, /textarea|Remove comment|Looks right<\/button>/);
  assert.match(history(receipt), /<strong>You<\/strong><\/div><p>Please make the run history text slightly larger\.<\/p>/);
});

test('sent back: the receipt names the screens asked to be revised', async () => {
  const html = await render({ drawings: [{ ...drawing('Job details', 'revised'), sentBack: true }, drawing('Jobs list', 'approved'), drawing('Schedule', 'approved')], answer: { kind: 'returned', note: 'x' } });
  assert.match(html, /<b>Sent back for revision<\/b><p>Job details<\/p>/);
});

// Review round 1, finding 2: a comment posted on an approved screen goes to the server at once; the box keeps the text
// until the server takes it, so a refusal (a 21st comment, say) or a failed request never loses what was typed.
test('posting on an approved screen empties the box only once the server took it', async () => {
  const { roundsModel } = await vite.ssrLoadModule('/src/components/DesignReviewCard.tsx');
  const noop = () => {};
  const model = (onScreen: () => Promise<boolean>, cleared: [string, string][], typed: Record<string, string>) => roundsModel({
    p: { title: 't', designer: 'd', model: 'm', tokens: 0, screens, onAnswer: noop, openDesigner: noop, onScreen,
      drawings: [drawing('Job details', 'approved', ['Earlier.']), drawing('Jobs list', 'waiting'), drawing('Schedule', 'waiting')] },
    screen: screens[0], chosen: '', comments: [], setComments: noop, typed, setTyped: noop,
    clearTyped: (name: string, was: string) => cleared.push([name, was]), marks: [], setMarks: noop, busy: false, approvalLabel: 'Looks right',
    talk: noop, cancel: undefined, outcome: null, shownPass: undefined, keepVersion: noop, approvedOpen: false, openApproved: noop, selectName: noop,
  });
  const sent: unknown[][] = [];
  const refusedClears: [string, string][] = [];
  model(async (...args: unknown[]) => { sent.push(args); return false; }, refusedClears, { 'Job details': 'Bigger labels.' }).post();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sent, [['job details', 'approve', ['Earlier.', 'Bigger labels.']]]);
  assert.deepEqual(refusedClears, [], 'a refused comment stays in the box');
  const savedClears: [string, string][] = [];
  model(async () => true, savedClears, { 'Job details': 'Bigger labels.' }).post();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(savedClears, [['Job details', 'Bigger labels.']], 'a saved comment empties the box it was posted from, if unchanged');
});
