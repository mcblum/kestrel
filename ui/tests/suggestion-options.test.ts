// The tag suggestion shows each tag once. Dismiss sits apart from Options and Tag.
// Always tag… and Don't ask again are available through the Options menu.
import { parseHTML } from 'linkedom';
import assert from 'node:assert/strict';
import { test } from 'node:test';

async function withModules<T>(work: (mod: (path: string) => Promise<Record<string, unknown>>) => Promise<T>): Promise<T> {
  const { createServer } = await import('vite');
  const { fileURLToPath } = await import('node:url');
  const store = new Map<string, string>();
  Object.assign(globalThis, {
    window: { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) }, addEventListener() {}, removeEventListener() {}, location: { hash: '' } },
  });
  const vite = await createServer({
    configFile: false,
    esbuild: { jsx: 'automatic' },
    root: fileURLToPath(new URL('..', import.meta.url)),
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    return await work((path) => vite.ssrLoadModule(path));
  } finally {
    await vite.close();
  }
}

const tagCard = {
  id: 's1', sessionId: 'a', kind: 'tag', title: 'Tag this session PROJ-482?', reason: 'The reviewed commit is for PROJ-482.',
  picks: { of: 'tag', chosen: ['PROJ-482'], offered: ['PROJ-501', 'PROJ-317'], buttons: ['tag', 'always'] },
  payload: {}, dismiss: 'not-now', state: 'open',
  buttons: [
    { id: 'tag', label: 'Tag', primary: true },
    { id: 'always', label: 'Always tag sessions with tickets', options: true },
    { id: 'not-now', label: 'Not right now' },
    { id: 'never', label: "Don't ask again", options: true },
  ],
};

function checkTagFooter(html: string) {
  const { document } = parseHTML(html);
  const footer = document.querySelector('.interaction-card-footer')!;
  const labels = (selector: string) => Array.from(footer.querySelectorAll(selector), b => b.textContent?.trim());
  assert.deepEqual(labels('button'), ['Dismiss', 'Options', 'Tag']);
  assert.deepEqual(labels('.card-cancel'), ['Dismiss']);
  assert.deepEqual(labels('.suggestion-buttons button'), ['Options', 'Tag']);
  assert.deepEqual(labels('.suggestion-options[aria-haspopup="menu"]'), ['Options']);
  assert.deepEqual(labels('.primary-button'), ['Tag']);
  assert.doesNotMatch(document.documentElement.textContent ?? '', /Always tag sessions with tickets|Don't ask again/);
}

test('the tag card separates Dismiss from the Options menu and the primary Tag button', async () => {
  await withModules(async (mod) => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { SuggestionCard, optionButtons } = await mod('/src/components/SuggestionCard.tsx') as { SuggestionCard: never; optionButtons: (s: typeof tagCard) => { id: string }[] };
    assert.deepEqual(optionButtons(tagCard).map((b) => b.id), ['always', 'never']);
    const html = renderToStaticMarkup(createElement(SuggestionCard, { sessionId: 'a', suggestion: tagCard, waiting: 0 } as never));
    checkTagFooter(html);
  });
});

test('a tag card saved before the Options flag still keeps Always tag… and Don’t ask again under Options', async () => {
  await withModules(async (mod) => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { SuggestionCard, optionButtons } = await mod('/src/components/SuggestionCard.tsx') as { SuggestionCard: never; optionButtons: (s: unknown) => { id: string }[] };
    const { dismiss: _dismiss, ...legacy } = tagCard;
    const saved = { ...legacy, buttons: tagCard.buttons.map(({ options: _flag, ...b }) => b) };
    assert.deepEqual(optionButtons(saved).map((b) => b.id), ['always', 'never']);
    // Another kind's buttons with those ids stay buttons.
    assert.deepEqual(optionButtons({ ...saved, kind: 'ticket' }), []);
    const html = renderToStaticMarkup(createElement(SuggestionCard, { sessionId: 'a', suggestion: saved, waiting: 0 } as never));
    checkTagFooter(html);
  });
});

test('a “+ TAG” adds from the first click, keeping the suggested tag, and focus stays in the picker', async () => {
  await withModules(async (mod) => {
    const { withOffered, focusAfterOffer } = await mod('/src/components/SuggestionPicks.tsx') as { withOffered: (c: string[], t: string) => string[]; focusAfterOffer: (i: number, n: number) => number | 'field' };
    assert.deepEqual(withOffered(['PROJ-482'], 'PROJ-501'), ['PROJ-482', 'PROJ-501']);
    assert.deepEqual(withOffered([], 'PROJ-501'), ['PROJ-501']);
    // The offer that took the pressed one's place, the last one when the last was pressed, the field when none is left.
    assert.equal(focusAfterOffer(0, 2), 0);
    assert.equal(focusAfterOffer(2, 2), 1);
    assert.equal(focusAfterOffer(0, 0), 'field');
  });
});

test('each tag is shown once: the suggested one in the field, the others as “+ TAG” under it', async () => {
  await withModules(async (mod) => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { SuggestionCard } = await mod('/src/components/SuggestionCard.tsx') as { SuggestionCard: never };
    const html = renderToStaticMarkup(createElement(SuggestionCard, { sessionId: 'a', suggestion: tagCard, waiting: 0 } as never));
    assert.equal(html.match(/PROJ-482<\/span>/g)?.length, 1);
    assert.match(html, /<label class="suggestion-field">.*PROJ-482.*<\/label><div class="suggestion-offered" role="group" aria-label="Tags to choose"><button[^>]*class="suggestion-pick"[^>]*>\+ <span>PROJ-501<\/span><\/button><button[^>]*>\+ <span>PROJ-317<\/span>/s);
  });
});

test('an answer on its way turns an icon in the pressed button, and a card opened again says why', async () => {
  const { act, createElement } = await import('react');
  const { withDesktopDOM } = await import('./desktop-dom.ts');
  await withDesktopDOM(async (vite, root) => {
    const { SuggestionCard } = await vite.ssrLoadModule('/src/components/SuggestionCard.tsx') as { SuggestionCard: never };
    const store = await vite.ssrLoadModule('/src/store.ts') as { submitCard: (...args: unknown[]) => Promise<unknown> };
    const card = { id: 'k1', sessionId: 'a', kind: 'knowledge', title: 'Add this?', payload: {}, dismiss: 'deny', state: 'open', line: 'The pull request was not opened: no access',
      buttons: [{ id: 'open', label: 'Open and merge', primary: true }, { id: 'deny', label: 'Not now' }, { id: 'never', label: 'Don’t ask again' }] };
    await act(async () => root.render(createElement(SuggestionCard, { sessionId: 'a', suggestion: card, waiting: 0 } as never)));
    assert.equal(document.querySelector('[role="alert"]')?.textContent, card.line);
    let done = () => {};
    let sending: Promise<unknown> | undefined;
    await act(async () => { sending = store.submitCard('a', 'suggestion', 'k1', 'open', () => new Promise<void>((resolve) => { done = resolve; })); });
    assert.doesNotMatch(document.body.textContent ?? '', /Sending|Sent/);
    const turning = [...document.querySelectorAll('button')].filter((b) => b.querySelector('.is-running'));
    assert.deepEqual(turning.map((b) => [b.textContent, b.getAttribute('aria-busy'), b.disabled]), [['Open and merge', 'true', true]]);
    await act(async () => { done(); await sending; });
  });
});
