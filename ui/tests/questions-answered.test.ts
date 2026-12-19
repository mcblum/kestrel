// An answered question card in the transcript (design/transcript-cards/answered): one header that folds it, each
// question an outlined prompt with its saved reply under it, a long question cut at its first paragraph, and the
// cancelled, unanswered and other resolved cards left as they were.
import assert from 'node:assert/strict';
import { test } from 'node:test';

// Decisions.tsx reads the store, which wants a page: a quiet one is enough to draw markup.
const g = globalThis as Record<string, unknown>;
g.window = { __KESTREL__: { port: 1, token: 't' }, location: { hash: '' }, addEventListener() {}, removeEventListener() {} };
g.WebSocket = class { close() {} send() {} };
g.fetch = () => new Promise(() => {});

async function render(card: Record<string, unknown>, inline = true): Promise<string> {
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
    css: { postcss: { plugins: [] } },
  });
  try {
    const { InputCardView } = await vite.ssrLoadModule('/src/components/Decisions.tsx');
    const { TranscriptCards } = await vite.ssrLoadModule('/src/components/InlineCard.tsx');
    const view = createElement(InputCardView, { card, sessionId: 's1' });
    return renderToStaticMarkup(inline ? createElement(TranscriptCards, { scope: 's1:m1' }, view) : view);
  } finally {
    await vite.close();
  }
}

const who = { question: 'Who should we write for? It affects both readers.\n\nFor readers I would show how to return to a decision.', options: [{ label: 'People' }] };
const which = { question: 'Which example opens?', multi: true, options: [{ label: 'Returning' }, { label: 'Folding' }] };
const base = { id: 'q1', kind: 'question', title: 'Two questions', detail: '', tool: 'AskUserQuestion', options: [], questions: [who, which] };

test('pairs each question with its saved reply under one folding header', async () => {
  const html = await render({ ...base, resolved: 'x', answers: { [who.question]: 'Write for people.', [which.question]: 'Returning, my own' } });
  assert.match(html, /<button type="button" class="qa-head" aria-expanded="true"[^>]*>.*Questions &amp; answers.*2 questions/s);
  const pairs = [...html.matchAll(/<div class="qa-pair">(.*?)<\/dd><\/div>/gs)].map((m) => m[1]!);
  assert.equal(pairs.length, 2);
  assert.match(pairs[0]!, /Who should we write for\?.*Read full question.*Write for people\./s);
  assert.match(pairs[1]!, /Which example opens\?.*Returning, my own/s);
  assert.doesNotMatch(pairs[1]!, /Read full question/);
  // The rest of a long question is folded away until asked for.
  assert.match(html, /class="prose qa-more"[^>]*hidden=""/);
});

test('an older card is read from its saved line; a question with no saved reply says so', async () => {
  const html = await render({ ...base, questions: [which, { question: 'And then?', options: [] }], resolved: 'Which example opens? → Folding; And…' });
  assert.match(html, /Which example opens\?.*<dd class="qa-reply">.*Folding<\/dd>/s);
  assert.match(html, /And then\?.*<dd class="qa-reply qa-missing">.*No saved reply<\/dd>/s);
});

test('cancelled and unanswered cards keep their own row', async () => {
  for (const resolved of ['Cancelled', 'Not answered (the turn ended)']) {
    const html = await render({ ...base, resolved });
    assert.doesNotMatch(html, /qa-receipt/);
    assert.match(html, new RegExp(resolved.replace(/[()]/g, '\\$&')));
  }
});

test('outside the transcript the pairs are the window card’s body', async () => {
  const html = await render({ ...base, questions: [which], resolved: 'x', answers: { [which.question]: 'Folding' } }, false);
  assert.match(html, /card-stoplights/);
  assert.match(html, /Question &amp; answer/);
  assert.match(html, /<dd class="qa-reply">.*Folding<\/dd>/s);
});

test('a pending question’s footer reads: typed answer, Cancel, Submit, in markup (tab) order', async () => {
  const pending = { ...base, questions: [{ question: 'Which one?', options: [{ label: 'A' }] }] };
  const inline = await render(pending);
  const footer = /<footer class="interaction-card-footer[^"]*">(.*?)<\/footer>/s.exec(inline)![1]!;
  const at = (s: string) => footer.indexOf(s);
  assert.ok(at('aria-label="Type another answer"') >= 0);
  assert.ok(at('aria-label="Type another answer"') < at('>Cancel request<'));
  assert.ok(at('>Cancel request<') < at('>Submit<'));
  assert.doesNotMatch(footer, />Send</);
  // The window shell draws the same one Cancel at its footer's bottom left, beside its red stoplight.
  const windowed = /<footer class="interaction-card-footer[^"]*">(.*?)<\/footer>/s.exec(await render(pending, false))![1]!;
  assert.ok(windowed.indexOf('Type another answer') < windowed.indexOf('>Cancel request<'));
  assert.ok(windowed.indexOf('>Cancel request<') < windowed.indexOf('>Submit<'));
});

test('a pending question form keeps each typed answer with its question, then Cancel and Submit', async () => {
  const html = await render(base);
  const [body, footer] = [html.indexOf('Other answer to: Which example opens?'), html.indexOf('<footer')];
  assert.ok(body >= 0 && body < footer);
  assert.match(html.slice(footer), />Cancel request<.*>Submit</s);
});
