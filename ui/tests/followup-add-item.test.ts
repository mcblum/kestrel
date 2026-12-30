// Items added to a followup from the sidebar (ui/src/followups/actions.ts `addItem`), typed faster than they are saved.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { withDesktopDOM } from './desktop-dom.ts';

test('sends the items of one followup one after another in the order typed, also after one that was refused', async () => {
  const realFetch = globalThis.fetch;
  after(() => { globalThis.fetch = realFetch; });
  await withDesktopDOM(async (vite) => {
    Object.assign(window, { __KESTREL__: { port: 1, token: 't' } });
    Object.assign(globalThis, { WebSocket: class { close() {} send() {} } });
    const sent: { text: string; answer: (response: Response) => void }[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const { addItem: text } = JSON.parse(String(init?.body ?? '{}')) as { addItem?: string };
      if (text === undefined) return Response.json({}, { status: 404 });
      return new Promise<Response>((answer) => sent.push({ text, answer }));
    }) as typeof fetch;
    const { addItem } = await vite.ssrLoadModule('/src/followups/actions.ts') as typeof import('../src/followups/actions.ts');
    const texts = () => sent.map((s) => s.text);
    const quiet = () => new Promise((r) => setTimeout(r, 0));
    const [row, other] = ['a', 'b'].map((id) => ({ id, sessionId: null, turn: id }));

    const first = addItem(row!, 'first');
    const refused = assert.rejects(first, /full/);
    const second = addItem(row!, 'second');
    const elsewhere = addItem(other!, 'elsewhere');
    await quiet();
    assert.deepEqual(texts(), ['first', 'elsewhere']);
    sent[0]!.answer(Response.json({ error: 'The list is full.' }, { status: 409 }));
    await refused;
    await quiet();
    assert.deepEqual(texts(), ['first', 'elsewhere', 'second']);
    for (const s of sent.slice(1)) s.answer(Response.json({}));
    await Promise.all([second, elsewhere]);
  });
});
