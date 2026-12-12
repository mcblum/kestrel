// The full-screen design review (design/design-review-fullscreen): comments on the whole design or one screen, sent
// back as one note with each comment's scope before it, and the sidebar's decisions as drawn.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { composeReturnNote, readComments, readEditor, saveComment, type DesignComment } from '../src/designComments.ts';

const g = globalThis as Record<string, unknown>;
g.window ??= { __KESTREL__: { port: 1, token: 't' }, location: { hash: '' }, addEventListener() {}, removeEventListener() {} };

test('the note sent back has every comment, in order, each after its scope', () => {
  const comments: DesignComment[] = [
    { screen: null, body: 'Use the same label for Followups throughout.' },
    { screen: 'Bearings', body: '  Give the list more width.\nLonger names wrap less.  ' },
  ];
  assert.equal(composeReturnNote(comments), 'Whole design: Use the same label for Followups throughout.\n\nBearings: Give the list more width.\nLonger names wrap less.');
});

test('saving the editor adds a new comment at the end or replaces the one it edits, and ignores an empty one', () => {
  const one: DesignComment[] = [{ screen: null, body: 'First' }];
  assert.deepEqual(saveComment(one, { index: -1, screen: 'Composer', body: ' Second ' }), [...one, { screen: 'Composer', body: 'Second' }]);
  assert.deepEqual(saveComment(one, { index: 0, screen: 'Composer', body: 'Changed' }), [{ screen: 'Composer', body: 'Changed' }]);
  assert.deepEqual(saveComment(one, { index: -1, screen: null, body: '   ' }), one);
  assert.equal(one[0]!.body, 'First');
});

test('a kept draft that cannot be read is no comments and no editor', () => {
  assert.deepEqual(readComments('not json'), []);
  assert.deepEqual(readComments(JSON.stringify([{ screen: 3, body: 'x' }, { screen: null, body: '' }, { screen: 'A', body: 'ok' }])), [{ screen: 'A', body: 'ok' }]);
  assert.equal(readEditor(''), null);
  assert.deepEqual(readEditor(JSON.stringify({ index: -1, screen: null, body: 'hi' })), { index: -1, screen: null, body: 'hi' });
});

const screens = ['Bearings', 'Followup list', 'Composer'].map((name) => ({ name, variants: [{ label: 'Light', url: `/${name}-l.png` }, { label: 'Dark', url: `/${name}-d.png` }] }));

async function render(props: Record<string, unknown>, decisions: Record<string, unknown> = {}): Promise<string> {
  const { createServer } = await import('vite');
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { fileURLToPath } = await import('node:url');
  const vite = await createServer({
    configFile: false,
    esbuild: { jsx: 'automatic' },
    root: fileURLToPath(new URL('..', import.meta.url)),
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const { DesignReviewSidebar } = await vite.ssrLoadModule('/src/components/DesignReviewFull.tsx');
    const noop = () => {};
    return renderToStaticMarkup(createElement(DesignReviewSidebar, {
      title: 'Followup Navigation', screens, index: 0, select: noop, choose: noop,
      shotOf: (s: (typeof screens)[number]) => s.variants[0], comments: [], setComments: noop, editor: null, setEditor: noop, close: noop,
      ...props,
      decisions: {
        approvalLabel: 'Looks right', talkLabel: 'Talk to the designer', status: { text: 'Awaiting review', waiting: true },
        canApprove: true, seen: true, finalPass: false, busy: false, approve: noop, talk: noop, sendBack: noop, ...decisions,
      },
    }));
  } finally {
    await vite.close();
  }
}

const buttons = (html: string) => [...html.matchAll(/<button[^>]*class="(primary|secondary)-button"[^>]*>(?:<svg.*?<\/svg>)?([^<]*)<\/button>/g)].map((m) => `${m[1]}:${m[2]}`);

test('with no comments, Looks right is the primary and there is no Send back; the current screen is marked', async () => {
  const html = await render({});
  assert.deepEqual(buttons(html), ['secondary:Talk to the designer', 'primary:Looks right']);
  assert.match(html, /Comments<\/h3>/);
  assert.match(html, /No saved comments\./);
  assert.match(html, /<button type="button" class="dr-screen" aria-pressed="true">.*Bearings/);
  assert.match(html, /role="separator" aria-orientation="horizontal" aria-label="Resize the screens and the comments"/);
});

test('with comments, Send back with comments is the primary, last, and each comment says its scope', async () => {
  const html = await render({ comments: [{ screen: null, body: 'Same label.' }, { screen: 'Bearings', body: 'Wider.' }] });
  assert.deepEqual(buttons(html), ['secondary:Talk to the designer', 'secondary:Looks right', 'primary:Send back with comments']);
  assert.match(html, /Comments · 2/);
  assert.match(html, /<strong>Whole design<\/strong><button type="button" class="icon-button dr-comment-edit" title="Edit comment" aria-label="Edit comment on Whole design"><svg/);
  assert.match(html, /<strong>Bearings<\/strong>/);
});

test('while a comment is edited it takes the bottom pane in place of the decisions, and offers the whole design or a screen', async () => {
  const html = await render({ comments: [{ screen: 'Bearings', body: 'Wider.' }], editor: { index: 0, screen: 'Bearings', body: 'Wider.' } });
  assert.doesNotMatch(html, /Send back with comments|Looks right|Talk to the designer/);
  assert.match(html, /<footer class="dr-rail-foot"><form class="dr-comment-form">/);
  assert.match(html, /<article class="dr-comment editing">/);
  assert.deepEqual(buttons(html), ['secondary:Cancel', 'primary:Save comment']);
  assert.match(html, /<label for="dr-comment-scope">Comment on<\/label>/);
  assert.match(html, /<option value="">Whole design<\/option>/);
  assert.match(html, /Save comment/);
});

test('one screen: no picker, no scope choice', async () => {
  const html = await render({ screens: screens.slice(0, 1), editor: { index: -1, screen: null, body: '' } });
  assert.match(html, /<h3>Screen<\/h3><div class="dr-screen">/);
  assert.doesNotMatch(html, /Comment on|aria-pressed="true"><img/);
});

test('answered: the outcome stands where the decisions were, and no comments are taken', async () => {
  const { createElement } = await import('react');
  const html = await render({}, { outcome: createElement('b', null, 'Sent back with your note') });
  assert.match(html, /Sent back with your note/);
  assert.doesNotMatch(html, /Looks right|Add comment|Awaiting review/);
});

test('the last pass takes no comments and offers Looks good', async () => {
  const html = await render({}, { finalPass: true, approvalLabel: 'Looks good', talkLabel: 'Chat with designer' });
  assert.deepEqual(buttons(html), ['secondary:Chat with designer', 'primary:Looks good']);
  assert.doesNotMatch(html, /Add comment/);
});

test('comments too long together for one send-back say by how much, and Send back with comments waits', async () => {
  const { noteOverBy } = await import('../src/designComments.ts');
  const long = [{ screen: null, body: 'a'.repeat(2000) }, { screen: 'Bearings', body: 'b'.repeat(2000) }];
  assert.equal(noteOverBy(long), 2000 + 2000 + 'Whole design: '.length + 'Bearings: '.length + 2 - 4000);
  assert.equal(noteOverBy(long.slice(0, 1)), 0);
  const html = await render({ comments: long });
  assert.match(html, /role="alert">Your comments are 26 characters over the 4,000 one send-back can carry\./);
  assert.match(html, /<button type="button" class="primary-button" disabled="">.*Send back with comments/);
});

test('the sidebar keeps the screenshot its room in a window narrower than the saved width, and gives it back when wider', async () => {
  const { createServer } = await import('vite');
  const { fileURLToPath } = await import('node:url');
  const vite = await createServer({ configFile: false, esbuild: { jsx: 'automatic' }, root: fileURLToPath(new URL('..', import.meta.url)), server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true } });
  const { sidebarWidth } = await vite.ssrLoadModule('/src/components/DesignReviewFull.tsx').finally(() => vite.close());
  assert.equal(sidebarWidth(1280, 900), 900 - 320);
  assert.equal(sidebarWidth(1280, 1800), 1280);
  assert.equal(sidebarWidth(null, 1400), 316);
  assert.equal(sidebarWidth(1280, 400), 260);
});
