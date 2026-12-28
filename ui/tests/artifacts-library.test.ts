// The Artifacts library's folders, Table and Grid, and expiry for several at once (ArtifactsLibrary.tsx,
// ArtifactExpiry.tsx; docs/designs/kestrel-artifacts.md, Additions after approval, 2026-12-22).
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { act, createElement as h } from 'react';
import { withDesktopDOM } from './desktop-dom.ts';

const ACCOUNT = { key: 'account', kind: 'account', name: 'Account' };
const RELEASE = { key: 'factory:f1', kind: 'factory', name: 'Release engineering', factoryId: 'f1' };
let n = 0;
const row = (name: string, scope: object, extra: object = {}) => {
  n += 1;
  return { id: `a${n}`, name, kind: 'markdown', kindLabel: 'Markdown', size: 10, version: 1, versionId: `v${n}`, at: 1_000_000 - n, createdAt: n, by: 'You', madeBy: 'You', scope, runnable: false, awaiting: null, note: null, removedAt: null, expires: null, preview: null, ...extra };
};
const LONG = 'Findings/December/Provider compatibility report for every provider and platform.md';
const rows = [
  row('loose.md', ACCOUNT),
  row('second.md', ACCOUNT, { expires: Date.now() + 3 * 3_600_000 }),
  row('Findings/one.md', RELEASE),
  row(LONG, RELEASE),
  row('Infrastructure/hosts.md', ACCOUNT),
  row('Findings/from-account.md', ACCOUNT),
  row('Findings/gone.md', RELEASE, { removedAt: 1_000 }),
];

test('folders come first and only open, files show their last name part, the view switch is kept, and expiry acts on the selection', async () => {
  const realFetch = globalThis.fetch;
  after(() => { globalThis.fetch = realFetch; });
  await withDesktopDOM(async (vite, root) => {
    Object.assign(window, { __KESTREL__: { port: 1, token: 't' } });
    const w = window as unknown as Record<string, unknown>;
    Object.assign(globalThis, { WebSocket: class { close() {} send() {} }, MouseEvent: w.MouseEvent ?? class {}, Element: w.Element, HTMLElement: w.HTMLElement });
    const sent: { path: string; body: unknown }[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      if (init?.method === 'POST') sent.push({ path, body: JSON.parse(String(init.body)) });
      if (path === '/api/artifacts/expire') return Response.json({ changed: (JSON.parse(String(init!.body)) as { ids: string[] }).ids });
      if (path === '/api/artifacts') return Response.json({ artifacts: rows, scopes: [ACCOUNT, RELEASE] });
      return Response.json({ error: 'no' }, { status: 404 });
    }) as typeof fetch;
    const { putResource } = await vite.ssrLoadModule('/src/store.ts');
    const { ready, unavailable } = await vite.ssrLoadModule('@kestrel/agent-contract/core');
    const { accountStorageKey } = await vite.ssrLoadModule('/src/account-storage.ts');
    putResource('/api/artifacts', ready({ artifacts: rows, scopes: [ACCOUNT, RELEASE] }));
    const { ArtifactsLibrary, ArtifactViewSwitch } = await vite.ssrLoadModule('/src/artifacts/ArtifactsLibrary.tsx');
    const { contextMenu } = await vite.ssrLoadModule('/src/menuState.ts');
    await act(() => root.render(h('div', null, h(ArtifactViewSwitch), h(ArtifactsLibrary, { list: 'all' }))));
    const titles = () => [...document.querySelectorAll('.art-row .inbox-title')].map((e) => e.textContent);
    const click = (el: Element | null) => act(() => { el!.dispatchEvent(new window.Event('click', { bubbles: true })); });

    // The root: its folders first, then the files in no folder. A folder has no checkbox and no menu.
    assert.deepEqual(titles(), ['Findings', 'Infrastructure', 'loose.md', 'second.md']);
    const folder = document.querySelector('.art-folder-row')!;
    assert.equal(folder.querySelector('.listing-check, .inbox-row-menu'), null);
    assert.match(folder.textContent!, /Folder · 3 files/);
    // The rail is just the folder tree with counts: no Home entry and no owner headings. Two owners' Findings are one.
    // Subfolders start folded, behind the chevron after the name, as the app sidebar's groups.
    const rail = () => [...document.querySelectorAll('.art-folders .rail a')].map((e) => e.querySelector('.rail-name')!.textContent);
    assert.equal(document.querySelector('.art-folders .rail-label'), null);
    assert.deepEqual(rail(), ['Findings', 'Infrastructure']);
    assert.deepEqual([...document.querySelectorAll('.art-folders .art-folder-count')].map((e) => e.textContent), ['3', '1']);
    const chevron = () => document.querySelector('.art-folders .rail .fold-toggle')!;
    assert.equal(chevron().getAttribute('aria-expanded'), 'false');
    await click(chevron());
    assert.deepEqual(rail(), ['Findings', 'December', 'Infrastructure']);
    await click(chevron());
    assert.deepEqual(rail(), ['Findings', 'Infrastructure']);
    // A close expiry is the bold line with its time.
    assert.match(document.querySelector('.art-expiry.soon')!.textContent!, /^Expires (today|tomorrow) at /);

    // Opening a folder lists its subfolders, then its files by their last part, the whole name in the title.
    await click([...document.querySelectorAll('.art-folder-row .inbox-open')].find((e) => e.textContent!.includes('Findings'))!);
    // A folder starts with `..`, up one level.
    assert.deepEqual(titles(), ['..', 'December', 'one.md', 'from-account.md']);
    assert.equal(document.querySelector('.art-up-row .inbox-open')!.getAttribute('aria-label'), 'Up to Artifacts');
    assert.equal(document.querySelector('.art-path')!.textContent, 'ArtifactsFindings');
    await click([...document.querySelectorAll('.art-folder-row:not(.art-up-row) .inbox-open')][0]!);
    // Opening December from the listing unfolds Findings so it shows; folding Findings then stays folded.
    assert.deepEqual(rail(), ['Findings', 'December', 'Infrastructure']);
    await click(chevron());
    assert.deepEqual(rail(), ['Findings', 'Infrastructure']);
    assert.equal(document.querySelector('.art-up-row .inbox-open')!.getAttribute('aria-label'), 'Up to Findings');
    const long = document.querySelector('.art-row:not(.art-folder-row) .inbox-open')!;
    assert.equal(long.querySelector('.inbox-title')!.textContent, 'Provider compatibility report for every provider and platform.md');
    assert.equal(long.getAttribute('title'), LONG);
    // `..` goes up one level.
    await click(document.querySelector('.art-up-row .inbox-open'));
    assert.deepEqual(titles(), ['..', 'December', 'one.md', 'from-account.md']);
    // The path's first step goes back up to the root.
    await click([...document.querySelectorAll('.art-path a')][0]!);
    assert.deepEqual(titles(), ['Findings', 'Infrastructure', 'loose.md', 'second.md']);

    // Search covers every folder and shows each result's folder.
    // (Typed words are kept as the filter, per account; linkedom does not drive React's input, so the kept filter is set.)
    assert.ok(document.querySelector('input[aria-label="Search artifacts"]'));
    localStorage.setItem(accountStorageKey('artifact-filters:library'), JSON.stringify({ text: 'provider', scope: '', type: '', by: '' }));
    await act(() => window.dispatchEvent(new window.Event('storage')));
    {
      assert.deepEqual(titles(), ['Provider compatibility report for every provider and platform.md']);
      assert.equal(document.querySelector('.art-folder-line')!.textContent, 'Findings/December');
      localStorage.removeItem(accountStorageKey('artifact-filters:library'));
      await act(() => window.dispatchEvent(new window.Event('storage')));
    }

    // The order is a menu, kept per account and list; the folders stay first, A to Z, and Created says that time instead.
    const files = () => [...document.querySelectorAll('.art-row:not(.art-folder-row) .inbox-title')].map((e) => e.textContent);
    const sorter = document.querySelector('select[aria-label="Sort artifacts"]')!;
    assert.deepEqual([...sorter.querySelectorAll('option')].slice(0, 3).map((o) => o.textContent), ['Updated · newest first', 'Updated · oldest first', 'Created · newest first']);
    assert.deepEqual(files(), ['loose.md', 'second.md']);
    localStorage.setItem(accountStorageKey('artifact-sort:library:all'), 'created-desc');
    await act(() => window.dispatchEvent(new window.Event('storage')));
    assert.deepEqual(titles(), ['Findings', 'Infrastructure', 'second.md', 'loose.md']);
    assert.match(document.querySelector('.art-row:not(.art-folder-row) .art-by small')!.textContent!, /^Created /);
    localStorage.removeItem(accountStorageKey('artifact-sort:library:all'));
    await act(() => window.dispatchEvent(new window.Event('storage')));
    assert.deepEqual(files(), ['loose.md', 'second.md']);

    // Hide folders lists every file under the place, however deep, with its folder; the folder list still narrows it.
    await click(document.querySelector('[aria-label="Hide folders"]'));
    assert.equal(document.querySelectorAll('.art-folder-row').length, 0);
    assert.deepEqual(files(), ['loose.md', 'second.md', 'one.md', 'Provider compatibility report for every provider and platform.md', 'hosts.md', 'from-account.md']);
    assert.deepEqual([...document.querySelectorAll('.art-folder-line')].map((e) => e.textContent), ['Findings', 'Findings/December', 'Infrastructure', 'Findings']);
    await click([...document.querySelectorAll('.art-folders .rail a')].find((e) => e.textContent!.includes('Findings'))!);
    assert.deepEqual(titles(), ['one.md', 'Provider compatibility report for every provider and platform.md', 'from-account.md']);
    await click(document.querySelector('.art-path a'));
    await click(document.querySelector('[aria-label="Hide folders"]'));
    assert.deepEqual(titles(), ['Findings', 'Infrastructure', 'loose.md', 'second.md']);

    // Table or Grid, one choice kept per account.
    assert.ok(document.querySelector('.inbox-list.art-table'));
    await click(document.querySelector('[aria-label="Grid"]'));
    assert.ok(document.querySelector('.inbox-list.art-grid'));
    assert.equal(localStorage.getItem(accountStorageKey('artifact-view')), 'grid');

    // Two files chosen; the selection bar's menu sets one expiry on both, in one request, never on a folder.
    const checks = [...document.querySelectorAll<HTMLInputElement>('.art-row .listing-check')];
    assert.equal(checks.length, 2);
    for (const check of checks) await act(() => { check.checked = true; check.dispatchEvent(new window.Event('change', { bubbles: true })); check.dispatchEvent(new window.Event('click', { bubbles: true })); });
    assert.match(document.querySelector('.listing-count')!.textContent!, /2 selected/);
    await click(document.querySelector('[aria-label="More actions for selected artifacts"] button[aria-haspopup="menu"]'));
    const menu = contextMenu.current();
    assert.deepEqual(menu.items.map((i: { label: string }) => i.label), ['Expiration date…', 'Remove']);
    await act(() => menu.onPick(menu.items[0]));
    const dialog = document.querySelector('dialog.art-expiry-dialog')!;
    assert.match(dialog.textContent!, /2 artifacts/);
    const save = [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Save')!;
    await act(async () => { save.closest('dialog')!.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const expire = sent.find((s) => s.path === '/api/artifacts/expire')!;
    assert.deepEqual((expire.body as { ids: string[] }).ids.sort(), ['a1', 'a2']);
    assert.ok((expire.body as { expires: number }).expires > Date.now());

    // Removed is the same view over removed files: the folder list, the folders as entries, `..` inside one.
    await act(() => root.render(h(ArtifactsLibrary, { list: 'removed' })));
    assert.deepEqual(rail(), ['Findings']);
    assert.deepEqual(titles(), ['Findings']);
    await click(document.querySelector('.art-folder-row .inbox-open'));
    assert.deepEqual(titles(), ['..', 'gone.md']);
    // Moving about in Removed never changes where All is: All is still at the root.
    await act(() => root.render(h(ArtifactsLibrary, { list: 'all' })));
    assert.deepEqual(titles(), ['Findings', 'Infrastructure', 'loose.md', 'second.md']);
    // And Removed starts where All is each time it is entered.
    await click(document.querySelector('.art-folder-row .inbox-open'));
    await act(() => root.render(h(ArtifactsLibrary, { list: 'removed' })));
    assert.deepEqual(titles(), ['..', 'gone.md']);
    await click(document.querySelector('.art-up-row .inbox-open'));
    await act(() => root.render(h(ArtifactsLibrary, { list: 'all' })));
    assert.deepEqual(titles(), ['..', 'December', 'one.md', 'from-account.md']);

    // A library not there yet (loading, or a failed request) never moves the kept folder to the root.
    const placeKey = accountStorageKey('artifact-place:library');
    assert.deepEqual(JSON.parse(localStorage.getItem(placeKey)!), { path: 'Findings' });
    await act(() => root.render(h('div')));
    putResource('/api/artifacts', unavailable('Kestrel is starting'));
    await act(() => root.render(h(ArtifactsLibrary, { list: 'all' })));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    assert.deepEqual(JSON.parse(localStorage.getItem(placeKey)!), { path: 'Findings' });
    await act(() => putResource('/api/artifacts', ready({ artifacts: rows, scopes: [ACCOUNT, RELEASE] })));
    assert.deepEqual(titles(), ['..', 'December', 'one.md', 'from-account.md']);

    // A PDF's first page is drawn inside a bounded box, however tall the page; a page with no size is not drawn.
    const { pdfThumbScale } = await vite.ssrLoadModule('/src/artifacts/ArtifactThumb.tsx');
    const tall = pdfThumbScale(612, 200_000);
    assert.ok(tall * 612 <= 320 && tall * 200_000 <= 480);
    assert.equal(pdfThumbScale(612, 792), Math.min(320 / 612, 480 / 792));
    for (const [w, ht] of [[0, 792], [612, 0], [Number.NaN, 792], [612, Number.POSITIVE_INFINITY], [-1, 5]]) assert.equal(pdfThumbScale(w, ht), null);
  });
});
