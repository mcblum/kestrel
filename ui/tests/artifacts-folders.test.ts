// Folders and files named in the Artifacts library (artifactNames.ts, library.ts; docs/designs/kestrel-artifacts.md,
// section 21): rename by double click and right-click, New folder, empty folders, and a refusal putting everything back.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { act, createElement as h } from 'react';
import { withDesktopDOM } from './desktop-dom.ts';

const ACCOUNT = { key: 'account', kind: 'account', name: 'Account' };
const SHOP = { key: 'project:shop', kind: 'project', name: 'Shop', projectId: 'p1' };
const row = (id: string, name: string, scope: object, extra: object = {}) => ({ id, name, kind: 'markdown', kindLabel: 'Markdown', size: 10, version: 1, versionId: `v-${id}`, at: 1_000, by: 'You', madeBy: 'You', scope, runnable: false, awaiting: null, note: null, removedAt: null, expires: null, preview: null, ...extra });
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

test('names are edited where they stand, folders are made and removed, and a refusal puts everything back', async () => {
  const realFetch = globalThis.fetch;
  after(() => { globalThis.fetch = realFetch; });
  await withDesktopDOM(async (vite, root) => {
    Object.assign(window, { __KESTREL__: { port: 1, token: 't' } });
    const w = window as unknown as Record<string, unknown>;
    Object.assign(globalThis, { WebSocket: class { close() {} send() {} }, MouseEvent: w.MouseEvent ?? class {}, Element: w.Element, HTMLElement: w.HTMLElement, HTMLInputElement: w.HTMLInputElement });
    // linkedom has neither selection nor focus events for a text box.
    const input = (w.HTMLInputElement as { prototype: Record<string, unknown> }).prototype;
    Object.assign(input, { select() {}, setSelectionRange() {} });

    let library = {
      artifacts: [row('one', 'Findings/one.md', ACCOUNT), row('two', 'Findings/December/two.md', SHOP), row('loose', 'loose.md', ACCOUNT), row('gone', 'Findings/gone.md', ACCOUNT, { removedAt: 5 })],
      scopes: [SHOP, ACCOUNT],
      folders: [] as { path: string; scope: object }[],
    };
    const sent: { path: string; body: Record<string, unknown> }[] = [];
    let answer: (path: string, body: Record<string, unknown>) => Promise<Response> = async () => Response.json({});
    globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      if (path === '/api/artifacts') return Response.json(structuredClone(library));
      if (init?.method !== 'POST') return Response.json({ error: 'no' }, { status: 404 });
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      sent.push({ path, body });
      return answer(path, body);
    }) as typeof fetch;

    const store = await vite.ssrLoadModule('/src/store.ts');
    const { accountStorageKey } = await vite.ssrLoadModule('/src/account-storage.ts');
    const { ArtifactsLibrary } = await vite.ssrLoadModule('/src/artifacts/ArtifactsLibrary.tsx');
    const { AddFileButton } = await vite.ssrLoadModule('/src/artifacts/AddFileButton.tsx');
    const { contextMenu } = await vite.ssrLoadModule('/src/menuState.ts');
    const { toasts, useToasts } = await vite.ssrLoadModule('/src/toasts.ts');
    const { tabsView } = await vite.ssrLoadModule('/src/tabsStore.ts');
    const { asLibrary } = await vite.ssrLoadModule('/src/artifacts/library.ts');
    store.putResource('/api/artifacts', asLibrary(structuredClone(library)));
    let said: string | undefined;
    const Said = () => { said = useToasts().at(-1)?.message; return null; };
    const draw = (owner?: object, list = 'all') => act(() => root.render(h('div', { key: JSON.stringify([owner, list]) }, h(Said), h(AddFileButton, { owner, removed: list === 'removed' }), h(ArtifactsLibrary, { list, owner }))));
    await draw();

    const fire = (el: Element | null | undefined, type: string, init: object = {}) => act(() => { el!.dispatchEvent(Object.assign(new window.Event(type, { bubbles: true, cancelable: true }), init)); });
    const doubleClick = async (el: Element | null | undefined) => {
      await fire(el, 'click', { detail: 1 });
      await fire(el, 'click', { detail: 2 });
      await fire(el, 'dblclick', { detail: 2 });
    };
    const titles = () => [...document.querySelectorAll('.art-row .inbox-title')].map((e) => e.textContent);
    const rail = () => [...document.querySelectorAll('.art-folders .rail a')].map((e) => `${e.querySelector('.rail-name')!.textContent} ${e.querySelector('.art-folder-count')!.textContent}`);
    const railName = (name: string) => [...document.querySelectorAll('.art-folders .rail .art-tree-name > span')].find((e) => e.textContent === name);
    const title = (name: string) => [...document.querySelectorAll('.art-row .inbox-title')].find((e) => e.textContent === name);
    const box = () => document.querySelector<HTMLInputElement>('.inline-input');
    const type = async (name: string) => { box()!.value = name; await fire(box(), 'focusout'); };
    const place = (key = 'library') => localStorage.getItem(accountStorageKey(`artifact-place:${key}`));
    const labels = () => contextMenu.current()?.items.map((i: { label: string }) => i.label);

    // The folder list: a double click on a name edits it there. The first click opened the folder, as in the sidebar.
    await doubleClick(railName('Findings'));
    assert.equal(place(), JSON.stringify({ path: 'Findings' }));
    assert.equal(box()!.getAttribute('aria-label'), 'Folder name');
    assert.ok(box()!.closest('.rail'));
    // Shown at once, before the server answers; an answer from before the change never puts the old name back.
    let release!: () => void;
    answer = () => new Promise((resolve) => { release = () => { library = { ...library, artifacts: library.artifacts.map((a) => (a.removedAt === null ? { ...a, name: a.name.replace(/^Findings\//, 'Results/') } : a)) }; resolve(Response.json({ path: 'Results', files: 2 })); }; });
    await type('Results');
    assert.deepEqual(rail(), ['Results 2', 'December 1']);
    assert.deepEqual(titles(), ['..', 'December', 'one.md']);
    assert.equal(place(), JSON.stringify({ path: 'Results' }));
    assert.equal(localStorage.getItem(accountStorageKey('artifact-folders-open')), JSON.stringify(['Results']));
    const { artifactsChanged } = await vite.ssrLoadModule('/src/artifacts/library.ts');
    await act(() => artifactsChanged());
    await wait(10);
    assert.deepEqual(rail(), ['Results 2', 'December 1']);
    release();
    await wait(20);
    assert.deepEqual(sent.splice(0), [{ path: '/api/artifacts/folders/rename', body: { path: 'Findings', name: 'Results' } }]);
    assert.deepEqual(titles(), ['..', 'December', 'one.md']);

    // Refused: the name, the place and the folds are as they were, and the reason is said.
    answer = async () => Response.json({ error: '“Results” was not renamed: “Results/one.md” is taken.' }, { status: 409 });
    await doubleClick(railName('Results'));
    await type('Taken');
    await wait(20);
    assert.match(store.appStore.get().error, /Results\/one\.md/);
    assert.equal(place(), JSON.stringify({ path: 'Results' }));
    assert.equal(localStorage.getItem(accountStorageKey('artifact-folders-open')), JSON.stringify(['Results']));
    assert.deepEqual(titles(), ['..', 'December', 'one.md']);
    sent.length = 0;
    // A name no folder may have never reaches the server.
    await doubleClick(railName('Results'));
    await type('a/b');
    assert.match(store.appStore.get().error, /slash/);
    assert.equal(sent.length, 0);

    // A folder entry in the listing: right-click offers Rename (never Remove while it holds a file), and a double click on its name renames too.
    await fire(title('December')!.closest('.inbox-open'), 'contextmenu', { clientX: 5, clientY: 6 });
    assert.deepEqual(labels(), ['Rename']);
    await act(() => contextMenu.current().onPick(contextMenu.current().items[0]));
    assert.ok(box()!.closest('.art-folder-row'));
    await type('December');
    assert.equal(sent.length, 0);
    await doubleClick(title('December'));
    assert.ok(box()!.closest('.art-folder-row'));
    assert.equal(place(), JSON.stringify({ path: 'Results' }));
    await type('December');
    // One click on the name opens it, once no second one came; a click beside the name opens at once.
    await fire(title('December'), 'click', { detail: 1 });
    assert.equal(place(), JSON.stringify({ path: 'Results' }));
    await wait(340);
    assert.equal(place(), JSON.stringify({ path: 'Results/December' }));
    await fire(document.querySelector('.art-up-row .inbox-open'), 'click', { detail: 1 });
    await fire(title('December')!.closest('.inbox-open')!.querySelector('.art-thumb'), 'click', { detail: 1 });
    assert.equal(place(), JSON.stringify({ path: 'Results/December' }));
    await fire(document.querySelector('.art-up-row .inbox-open'), 'click', { detail: 1 });

    // A file: right-click is its … menu, and a double click renames it in its folder without opening it.
    const tabs = tabsView().state.tabs.length;
    await fire(title('one.md'), 'contextmenu', { clientX: 5, clientY: 6 });
    const byPointer = labels();
    assert.deepEqual(byPointer, ['Save a copy', 'Rename', 'Expiration date…', 'Remove']);
    await act(() => contextMenu.close());
    await fire(document.querySelector('[aria-label="More for Results/one.md"]'), 'click');
    assert.deepEqual(labels(), byPointer);
    await act(() => contextMenu.close());
    answer = async (_path, body) => { library = { ...library, artifacts: library.artifacts.map((a) => (a.id === 'one' ? { ...a, name: String(body.name) } : a)) }; return Response.json({ name: body.name }); };
    await doubleClick(title('one.md'));
    await type('first.md');
    await wait(340);
    assert.deepEqual(sent.splice(0), [{ path: '/api/artifacts/one/rename', body: { name: 'Results/first.md' } }]);
    assert.ok(title('first.md'));
    assert.equal(tabsView().state.tabs.length, tabs);
    // From the keyboard: F2 names it, and Shift+F10 opens a folder's menu.
    await fire(title('first.md')!.closest('.inbox-open'), 'keydown', { key: 'F2' });
    assert.equal(box()!.value ?? box()!.getAttribute('value'), 'first.md');
    await type('first.md');
    await fire(title('December')!.closest('.inbox-open'), 'keydown', { key: 'F10', shiftKey: true });
    assert.deepEqual(labels(), ['Rename']);
    await act(() => contextMenu.close());

    // New folder: Add file's attached menu, its name asked for first among the entries, in the folder the list is in.
    const more = document.querySelector('.split-button [aria-haspopup="menu"]')!;
    assert.equal(more.getAttribute('aria-label'), 'More ways to add');
    const newFolder = async () => { await fire(more, 'click'); assert.deepEqual(labels(), ['New folder']); await act(() => { const menu = contextMenu.current(); contextMenu.close(); menu.onPick(menu.items[0]); }); };
    await newFolder();
    assert.ok(document.querySelectorAll('.art-row')[1]!.contains(box()));
    // Left empty, it makes nothing.
    await type('');
    assert.equal(box(), null);
    assert.equal(sent.length, 0);
    answer = async (_path, body) => { library = { ...library, folders: [...library.folders, { path: String(body.path), scope: body.scope === 'account' ? ACCOUNT : SHOP }] }; return Response.json({ path: body.path }, { status: 201 }); };
    await newFolder();
    await type('January');
    assert.deepEqual(titles(), ['..', 'December', 'January', 'first.md']);
    await wait(20);
    assert.deepEqual(sent.splice(0), [{ path: '/api/artifacts/folders', body: { path: 'Results/January', scope: 'account' } }]);
    assert.match(title('January')!.closest('.art-row')!.textContent!, /Folder · 0 files/);
    assert.equal(document.querySelectorAll('.art-folder-row .listing-check').length, 0);
    assert.ok(rail().includes('January 0'));

    // Open and empty it keeps its place and says what to do; Add file there starts in it.
    await fire(title('January')!.closest('.inbox-open'), 'click');
    await wait(5);
    assert.deepEqual(titles(), ['..']);
    assert.match(document.querySelector('.art-library .empty-quiet')!.textContent!, /Add file/);
    const { ArtifactAddPage } = await vite.ssrLoadModule('/src/artifacts/ArtifactsPage.tsx');
    await act(() => root.render(h(ArtifactAddPage, {})));
    assert.equal(document.querySelector('.art-field input')!.getAttribute('value'), 'Results/January/');
    await draw();
    await fire(document.querySelector('.art-up-row .inbox-open'), 'click');

    // Another owner's tab has none of it; the menu there removes nothing of the account's.
    await draw({ kind: 'project', id: 'p1' });
    assert.deepEqual(rail(), ['Results 1', 'December 1']);
    assert.equal(document.querySelector('.art-path')!.textContent, 'Shop');
    await draw();

    // Remove is offered on an empty folder, at once, with Undo putting back what went.
    answer = async (path) => {
      library = { ...library, folders: path.endsWith('/remove') ? [] : [{ path: 'Results/January', scope: ACCOUNT }] };
      return Response.json(path.endsWith('/remove') ? { removed: 1, undo: 'removal-1' } : { restored: 1 });
    };
    await fire(title('January'), 'contextmenu', { clientX: 1, clientY: 1 });
    assert.deepEqual(labels(), ['Rename', 'Remove']);
    await act(() => { const menu = contextMenu.current(); contextMenu.close(); menu.onPick(menu.items[1]); });
    assert.deepEqual(titles(), ['..', 'December', 'first.md']);
    await wait(20);
    assert.equal(said, 'Removed January');
    await act(() => toasts.undoLatest());
    await wait(20);
    assert.deepEqual(sent.splice(0).map((s) => s.body), [{ path: 'Results/January' }, { undo: 'removal-1' }]);
    assert.ok(title('January'));

    // The Scope filter offers an owner that has nothing but an empty folder.
    const FACTORY = { key: 'factory:f1', kind: 'factory', name: 'Release', factoryId: 'f1' };
    const kept = library;
    library = { ...library, folders: [...library.folders, { path: 'Runbooks', scope: FACTORY }] };
    await act(() => store.putResource('/api/artifacts', asLibrary(structuredClone(library))));
    const scopes = [...document.querySelectorAll('select[aria-label="Scope"] option')].map((o) => o.textContent);
    assert.ok(scopes.includes('Release'), scopes.join());
    library = kept;
    await act(() => store.putResource('/api/artifacts', asLibrary(structuredClone(library))));

    // Removed only looks: a double click names nothing and a folder has no menu; its files keep the name they had.
    await draw(undefined, 'removed');
    assert.equal(document.querySelector('.split-button'), null);
    localStorage.setItem(accountStorageKey('artifact-place:library:removed'), '');
    await act(() => window.dispatchEvent(new window.Event('storage')));
    assert.deepEqual(rail(), ['Findings 1']);
    await fire(document.querySelector('.rail a'), 'contextmenu', { clientX: 1, clientY: 1 });
    assert.equal(contextMenu.current(), null);
    await doubleClick(railName('Findings'));
    assert.equal(box(), null);
    assert.equal(sent.length, 0);
  });
});

test('one owner’s rename leaves the page where another owner’s files keep the folder', async () => {
  await withDesktopDOM(async (vite) => {
    const { moveFolderChoices, libraryKey } = await vite.ssrLoadModule('/src/artifacts/folders.ts');
    const { accountStorageKey } = await vite.ssrLoadModule('/src/account-storage.ts');
    const { saveCardSetting } = await vite.ssrLoadModule('/src/cardMinimized.ts');
    const shop = { kind: 'project', id: 'p1' };
    const key = (owner?: object) => accountStorageKey(`artifact-place:${libraryKey(owner)}`);
    const open = accountStorageKey('artifact-folders-open');
    const set = (k: string, v: unknown) => localStorage.setItem(k, JSON.stringify(v));
    const get = (k: string) => JSON.parse(localStorage.getItem(k)!);
    set(key(), { path: 'A/b' });
    set(key(shop), { path: 'A/b' });
    set(open, ['A', 'A/b', 'Ab']);
    const undo = moveFolderChoices('A', 'C', [shop], false);
    assert.deepEqual([get(key()), get(key(shop)), get(open)], [{ path: 'A/b' }, { path: 'C/b' }, ['A', 'A/b', 'Ab', 'C', 'C/b']]);
    // A place chosen since is the user's and stays; the rest goes back.
    saveCardSetting('artifact-place:' + libraryKey(shop), JSON.stringify({ path: 'Ab' }));
    undo();
    assert.deepEqual([get(key(shop)), get(open)], [{ path: 'Ab' }, ['A', 'A/b', 'Ab']]);
    moveFolderChoices('A', 'C', [undefined, shop], true);
    assert.deepEqual([get(key()), get(open)], [{ path: 'C/b' }, ['C', 'C/b', 'Ab']]);
  });
});
