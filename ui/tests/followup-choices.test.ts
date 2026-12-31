// Answers to a question in a followup (ui/src/followups/choices.ts) picked faster than they are saved, and refused.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { FollowupItem, FollowupRow } from '@kestrel/factories';
import { withDesktopDOM } from './desktop-dom.ts';

const OPTIONS = ['saved', 'first', 'second'].map((id) => ({ id, label: `Do ${id}` }));
const quiet = () => new Promise((r) => setTimeout(r, 0));

test('a refused answer goes back to the last one that was saved, never to one that was refused too', async () => {
  const realFetch = globalThis.fetch;
  after(() => { globalThis.fetch = realFetch; });
  await withDesktopDOM(async (vite) => {
    Object.assign(window, { __KESTREL__: { port: 1, token: 't' } });
    Object.assign(globalThis, { WebSocket: class { close() {} send() {} } });
    let sent: { option: string | null; answer: (response: Response) => void }[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const { choose } = JSON.parse(String(init?.body ?? '{}')) as { choose?: { option: string | null } };
      if (!choose) return Response.json({}, { status: 404 });
      return new Promise<Response>((answer) => sent.push({ option: choose.option, answer }));
    }) as typeof fetch;
    const { chooseOption } = await vite.ssrLoadModule('/src/followups/choices.ts') as typeof import('../src/followups/choices.ts');
    const { appStore, applyFollowups } = await vite.ssrLoadModule('/src/store.ts') as typeof import('../src/store.ts');
    const { decisionRev } = await vite.ssrLoadModule('@kestrel/factories') as typeof import('@kestrel/factories');
    const asked: FollowupItem = { key: 'q', text: 'Which?', checked: false, decision: { options: OPTIONS } };
    const rev = decisionRev(asked);
    const where = { id: 'f', sessionId: null, turn: 'f' };
    const lay = (option: string) => applyFollowups({ rows: [{ ...where, title: 'T', items: [{ ...asked, choice: { option, rev, label: `Do ${option}` } }] }] as unknown as FollowupRow[], pinned: null } as never);
    const shown = () => appStore.get().followups!.rows[0]!.items[0]!.choice?.option;
    const refusal = () => Response.json({ error: 'This question changed.' }, { status: 409 });
    /** Picks both at once, then answers them in turn. */
    const both = async (picks: (string | null)[], answers: (() => Response)[], between = () => {}) => {
      sent = [];
      lay('saved');
      const done = picks.map((option) => chooseOption(where, appStore.get().followups!.rows[0]!.items[0]!, option));
      assert.equal(shown(), picks.at(-1) ?? undefined);
      for (const [i, answer] of answers.entries()) {
        await quiet();
        assert.equal(sent.length, i + 1, 'one at a time');
        sent[i]!.answer(answer());
        if (i === 0) { await done[0]; between(); }
      }
      return Promise.all(done);
    };
    const ok = () => Response.json({});

    assert.deepEqual(await both(['first', 'second'], [refusal, refusal]), [false, false]);
    assert.equal(shown(), 'saved');
    assert.deepEqual(await both(['first', 'second'], [ok, refusal]), [true, false]);
    assert.equal(shown(), 'first');
    assert.deepEqual(await both(['first', 'second'], [refusal, ok]), [false, true]);
    assert.equal(shown(), 'second');
    await both([null, 'second'], [refusal, refusal]);
    assert.equal(shown(), 'saved');
    // The server's own list arriving meanwhile is what is saved, whatever this window remembers.
    await both(['first', 'second'], [refusal, refusal], () => lay('first'));
    assert.equal(shown(), 'first');
  });
});
