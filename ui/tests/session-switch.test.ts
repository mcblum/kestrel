// Switching to a session never blanks its conversation when this window has read it before. A working session changes
// all the time, which makes the held copy stale: it is drawn at once and read again behind, never "Loading…" in between.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { act, createElement as h } from 'react';
import { withDesktopDOM } from './desktop-dom.ts';

/** Long enough for an answer to be read, held and followed by the read it asked for. */
const settle = () => act(async () => { for (let n = 0; n < 5; n++) await new Promise((resolve) => setTimeout(resolve, 0)); });
const realFetch = globalThis.fetch;
after(() => { globalThis.fetch = realFetch; });

const row = (id: string, updatedAt: number) => ({ id, title: id, agent: 'claude', runsOn: null, state: 'done', startedIn: null, groupId: null, worktreePath: null, branch: null, note: '', createdAt: 1, updatedAt, filing: { projectId: null, status: 'none' }, tags: [] });
type Row = ReturnType<typeof row>;
const workspace = (sessions: Row[], archived: Row[] = []) => ({ projects: [], groups: [], sessions, links: [], trees: {}, archived: { sessions: archived, projects: [], groups: [] }, pins: [], workstreams: [], archivedWorkstreams: [], waits: [] });

async function withStore(work: (t: { vite: any; root: any; store: any; push: (state: unknown) => Promise<void>; asked: string[]; answers: Map<string, () => Response | Promise<Response>> }) => Promise<void>) {
  await withDesktopDOM(async (vite, root) => {
    const w = window as unknown as Record<string, unknown>;
    Object.assign(window, { __KESTREL__: { port: 1, token: 't' }, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
    let socket: { onmessage: ((event: { data: unknown }) => void) | null } | null = null;
    class Observer { observe() {} unobserve() {} disconnect() {} }
    Object.assign(globalThis, {
      WebSocket: class { onmessage = null; constructor() { socket = this; } close() {} send() {} },
      ResizeObserver: Observer, IntersectionObserver: Observer, MutationObserver: w.MutationObserver ?? Observer,
      MouseEvent: w.MouseEvent ?? class {}, Element: w.Element, HTMLElement: w.HTMLElement, getComputedStyle: () => ({}),
      requestAnimationFrame: (callback: () => void) => setTimeout(callback, 0), cancelAnimationFrame: (id: number) => clearTimeout(id),
    });
    Object.assign(window, { ResizeObserver: Observer });
    const asked: string[] = [];
    const answers = new Map<string, () => Response | Promise<Response>>();
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const id = /\/api\/sessions\/([\w-]+)$/.exec(String(input).split('?')[0]!)?.[1];
      if (!id) return Response.json({ error: 'Not found' }, { status: 404 });
      asked.push(id);
      return answers.get(id)!();
    }) as typeof fetch;
    const store = await vite.ssrLoadModule('/src/store.ts');
    const push = (state: unknown) => act(async () => socket!.onmessage!({ data: JSON.stringify({ type: 'state', state }) }));
    await work({ vite, root, store, push, asked, answers });
  });
}

const detail = (session: Row, text: string) => () => Response.json({ session, messages: [{ id: 'm1', author: 'agent', text, at: 1 }], files: [], agentOutput: '', kestrelTools: 'unknown', kestrelMissing: [] });

test('a conversation read before is drawn at once when its session changed meanwhile, and read again behind', async () => {
  await withStore(async ({ vite, root, store, push, asked, answers }) => {
    const { useShownDetail } = await vite.ssrLoadModule('/src/data/shownDetail.ts');
    // As the session page draws it.
    const Page = ({ id }: { id: string }) => h('p', null, useShownDetail(id)?.messages[0].text ?? 'Loading');
    const text = () => document.body.textContent?.trim();
    answers.set('a', detail(row('a', 1), 'first'));
    answers.set('b', detail(row('b', 1), 'other'));
    await push(workspace([row('a', 1), row('b', 1)]));
    await act(() => root.render(h(Page, { key: 'a', id: 'a' })));
    await settle();
    assert.equal(text(), 'first');

    // Away to another session, and the first one changes.
    await act(() => root.render(h(Page, { key: 'b', id: 'b' })));
    await settle();
    await push(workspace([row('a', 2), row('b', 1)]));
    let answer = (_: Response) => {};
    answers.set('a', () => new Promise((resolve) => { answer = resolve; }));
    asked.length = 0;
    await act(() => root.render(h(Page, { key: 'a2', id: 'a' })));
    assert.equal(text(), 'first');
    assert.deepEqual(asked, ['a'], 'the stale copy is read again');

    await act(async () => answer(detail(row('a', 2), 'second')()));
    await settle();
    assert.equal(text(), 'second');
    assert.equal(store.detailIsCurrent(store.appStore.get(), 'a'), true);

    // The same page shown for a session never read draws none of the previous one's conversation.
    await push(workspace([row('a', 2), row('b', 1), row('c', 1)]));
    answers.set('c', () => new Promise(() => {}));
    await act(() => root.render(h(Page, { key: 'a2', id: 'c' })));
    assert.equal(text(), 'Loading');

    // One opened to land on a message waits for the copy that holds it.
    await push(workspace([row('a', 3), row('b', 1), row('c', 1)]));
    answers.set('a', () => new Promise(() => {}));
    store.messageFocus.set('a', 'm2');
    await act(() => root.render(h(Page, { key: 'a3', id: 'a' })));
    assert.equal(text(), 'Loading');
  });
});

test('a held copy goes with its session, stays for an archived one, and is not read twice while current', async () => {
  await withStore(async ({ store, push, asked, answers }) => {
    const { appStore, actions } = store;
    answers.set('a', detail(row('a', 1), 'a'));
    answers.set('old', detail(row('old', 1), 'old'));
    await push(workspace([row('a', 1)], [row('old', 1)]));
    actions.loadDetail('a');
    actions.loadDetail('old');
    await settle();
    await push(workspace([row('a', 1), row('new', 1)], [row('old', 1)]));
    assert.deepEqual([...appStore.get().details.keys()], ['a', 'old']);
    actions.loadDetail('a');
    actions.loadDetail('old');
    assert.deepEqual(asked, ['a', 'old']);
    await push(workspace([row('new', 1)], [row('old', 1)]));
    assert.deepEqual([...appStore.get().details.keys()], ['old']);
  });
});

test('reading ahead of a click fails quietly, unless the session was opened meanwhile', async () => {
  await withStore(async ({ store, push, asked, answers }) => {
    const { appStore, actions } = store;
    answers.set('a', () => Response.json({ error: 'No such session' }, { status: 404 }));
    await push(workspace([row('a', 1)]));
    actions.prefetchDetail('a');
    await settle();
    assert.deepEqual(asked, ['a']);
    assert.equal(appStore.get().error, null);
    actions.prefetchDetail('a');
    actions.loadDetail('a');
    await settle();
    assert.deepEqual(asked, ['a', 'a'], 'the open joins the read on its way');
    assert.equal(appStore.get().error, 'No such session');
  });
});

/** A read whose answer the test gives. */
function held() {
  let give = (_: Response) => {};
  const answer = () => new Promise<Response>((resolve) => { give = resolve; });
  return { answer, give: async (response: Response) => { await act(async () => give(response)); await settle(); } };
}

test('a read the session changed under stays stale, is read once more for a view, and never lands a jump', async () => {
  await withStore(async ({ vite, root, store, push, asked, answers }) => {
    const { useShownDetail } = await vite.ssrLoadModule('/src/data/shownDetail.ts');
    const Page = ({ id }: { id: string }) => h('p', null, useShownDetail(id)?.messages[0].text ?? 'Loading');
    const text = () => document.body.textContent?.trim();
    const [ahead, second, third] = [held(), held(), held()];
    await push(workspace([row('a', 1)]));
    answers.set('a', ahead.answer);
    store.actions.prefetchDetail('a');
    await push(workspace([row('a', 2)]));
    store.messageFocus.set('a', 'm2');
    await act(() => root.render(h(Page, { id: 'a' })));
    answers.set('a', second.answer);
    await ahead.give(detail(row('a', 1), 'before the message')());
    assert.equal(store.detailIsCurrent(store.appStore.get(), 'a'), false);
    assert.equal(text(), 'Loading');
    assert.deepEqual(asked, ['a', 'a']);

    // It changes again during the second read, which began after the page opened: that copy holds the message.
    await push(workspace([row('a', 3)]));
    answers.set('a', third.answer);
    await second.give(detail(row('a', 2), 'with the message')());
    assert.equal(text(), 'with the message');
    assert.deepEqual(asked, ['a', 'a', 'a']);
    await third.give(detail(row('a', 3), 'latest')());
    assert.equal(text(), 'latest');
    assert.equal(asked.length, 3);
  });
});

test('a session that leaves the workspace while it is read leaves no copy behind', async () => {
  await withStore(async ({ store, push, answers }) => {
    const read = held();
    answers.set('a', read.answer);
    await push(workspace([row('a', 1)]));
    store.actions.prefetchDetail('a');
    await push(workspace([]));
    await read.give(detail(row('a', 1), 'gone')());
    assert.equal(store.appStore.get().details.has('a'), false);
  });
});

test('reading ahead is two at a time, and keeps only the newest eight nobody opened', async () => {
  await withStore(async ({ store, push, asked, answers }) => {
    const ids = Array.from({ length: 11 }, (_, n) => `s${n}`);
    for (const id of ids) answers.set(id, detail(row(id, 1), id));
    await push(workspace(ids.map((id) => row(id, 1))));
    for (const id of ids.slice(0, 3)) store.actions.prefetchDetail(id);
    assert.deepEqual(asked, ['s0', 's1']);
    await settle();
    store.actions.loadDetail('s0'); // opened: no longer only read ahead
    for (const id of ids.slice(2)) {
      store.actions.prefetchDetail(id);
      await settle();
    }
    assert.deepEqual([...store.appStore.get().details.keys()], ['s0', ...ids.slice(3)]);
  });
});

test('a failed read ahead leaves its older copy counted among the unopened, and nothing is noted of a copy let go', async () => {
  await withStore(async ({ store, push, answers }) => {
    const { appStore, actions, readSince } = store;
    const ids = Array.from({ length: 10 }, (_, n) => `s${n}`);
    const held = () => [...appStore.get().details.keys()];
    const ahead = async (id: string) => { actions.prefetchDetail(id); await settle(); };
    for (const id of ids) answers.set(id, detail(row(id, 1), id));
    await push(workspace(ids.map((id) => row(id, 1))));
    await ahead('s0');
    // It changes, and reading it ahead again fails: the older copy stays, still one nobody opened.
    answers.set('s0', () => Response.json({ error: 'Busy' }, { status: 503 }));
    await push(workspace(ids.map((id) => row(id, id === 's0' ? 2 : 1))));
    await ahead('s0');
    assert.deepEqual(held(), ['s0']);
    for (const id of ids.slice(1, 9)) await ahead(id);
    assert.deepEqual(held(), ids.slice(1, 9));
    assert.equal(readSince('s0', 0), false);
    // One whose session leaves is forgotten whole.
    assert.equal(readSince('s1', 0), true);
    await push(workspace(ids.slice(2).map((id) => row(id, 1))));
    assert.equal(readSince('s1', 0), false);
  });
});

test('reads ahead that finish out of order still keep eight', async () => {
  await withStore(async ({ store, push, answers }) => {
    const { appStore, actions } = store;
    const ids = Array.from({ length: 10 }, (_, n) => `s${n}`);
    const kept = () => [...appStore.get().details.keys()];
    for (const id of ids) answers.set(id, detail(row(id, 1), id));
    await push(workspace(ids.map((id) => row(id, 1))));
    for (const id of ids.slice(0, 8)) { actions.prefetchDetail(id); await settle(); }
    // The oldest is read again; a ninth finishes first and takes its place; then the oldest's answer comes.
    const slow = held();
    answers.set('s0', slow.answer);
    await push(workspace(ids.map((id) => row(id, id === 's0' ? 2 : 1))));
    actions.prefetchDetail('s0');
    actions.prefetchDetail('s8');
    await settle();
    assert.deepEqual(kept(), ids.slice(1, 9));
    await slow.give(detail(row('s0', 2), 's0')());
    assert.deepEqual(kept(), [...ids.slice(2, 9), 's0']);
  });
});

for (const [name, ask, quietly] of [
  ['a page', (store: any) => store.actions.loadDetail('a', true, true), false],
  ['a preview', (store: any) => store.actions.readPreview('a', true), true],
] as const) {
  test(`${name} that asks the computer afresh while an ordinary read is on its way gets its fresh read after it, once`, async () => {
    await withStore(async ({ store, push }) => {
      const asked: string[] = [];
      let land = () => {};
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (!/\/api\/sessions\/a(\?|$)/.test(url)) return Response.json({ error: 'Not found' }, { status: 404 });
        const fresh = url.endsWith('?again=1');
        asked.push(fresh ? 'fresh' : 'held');
        if (!fresh) await new Promise<void>((resolve) => { land = resolve; });
        return detail(row('a', 1), fresh ? 'fresh' : 'held')();
      }) as typeof fetch;
      await push(workspace([row('a', 1)]));
      await act(async () => (quietly ? store.actions.readPreview('a') : store.actions.loadDetail('a')));
      await act(async () => { ask(store); ask(store); });
      assert.deepEqual(asked, ['held']);
      land();
      await settle();
      assert.deepEqual(asked, ['held', 'fresh']);
      assert.equal(store.appStore.get().details.get('a').messages[0].text, 'fresh');
    });
  });
}
