// An item checked or started is named by its key too (ui/src/followups/actions.ts): two items may say the same.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { FollowupRow } from '@kestrel/factories';
import { withDesktopDOM } from './desktop-dom.ts';

test('a check and a start send the key of the item, and a refused check is taken back from it wherever it is then', async () => {
  const realFetch = globalThis.fetch;
  after(() => { globalThis.fetch = realFetch; });
  await withDesktopDOM(async (vite) => {
    Object.assign(window, { __KESTREL__: { port: 1, token: 't' } });
    Object.assign(globalThis, { WebSocket: class { close() {} send() {} } });
    const sent: Record<string, unknown>[] = [];
    let refuse = (): void => undefined;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      if (body.item === undefined) return Response.json({}, { status: 404 });
      sent.push(body);
      if (body.launchKey) return Response.json({});
      return new Promise<Response>((answer) => { refuse = () => answer(Response.json({ error: 'The checklist changed.' }, { status: 409 })); });
    }) as typeof fetch;
    const { checkItem, registerItemLaunch } = await vite.ssrLoadModule('/src/followups/actions.ts') as typeof import('../src/followups/actions.ts');
    const { appStore, applyFollowups } = await vite.ssrLoadModule('/src/store.ts') as typeof import('../src/store.ts');
    const item = (key: string) => ({ key, text: 'Verify deployment', checked: false });
    const row = { id: 'f', turn: 'f', sessionId: null, title: 'Release', runSessionId: 'lead', items: [item('staging'), item('production')] } as unknown as FollowupRow;
    applyFollowups({ rows: [row], pinned: null });
    const held = () => appStore.get().followups!.rows[0]!.items.map((i) => [i.key, i.checked]);

    const checked = checkItem(row, 0, true, row.items);
    assert.deepEqual(held(), [['staging', true], ['production', false]]);
    // Another window put them the other way round, and checked the other one.
    applyFollowups({ rows: [{ ...row, items: [{ ...item('production'), checked: true }, { ...item('staging'), checked: true }] }], pinned: null });
    refuse();
    assert.equal(await checked, false);
    assert.deepEqual(held(), [['production', true], ['staging', false]]);

    await registerItemLaunch(row, 1, 'launch', 'attempt');
    assert.deepEqual(sent.map((s) => [s.item, s.expectKey]), [[0, 'staging'], [1, 'production']]);
  });
});
