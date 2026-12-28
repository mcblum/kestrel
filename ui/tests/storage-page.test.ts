import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { act, createElement as h } from 'react';
import { withDesktopDOM } from './desktop-dom.ts';

const row = (sessionId: string, title: string, over: Record<string, unknown> = {}) => ({
  sessionId, title, branch: `matt/${sessionId}-a-very-long-branch-name-that-is-cut-short`, project: 'Kestrel', bytes: 150 * 1024 ** 2,
  reason: 'merged', uncommitted: 0, unpushed: 0, safe: true, session: 'idle', ...over,
});
const rows = [
  row('a', 'Enhancing Factories workflows feature'),
  row('b', 'Update Kestrel README', { session: 'complete' }),
  row('c', 'Scheduled jobs', { safe: false, reason: null, session: 'working' }),
  row('d', 'Update notification settings', { safe: false, uncommitted: 2, project: 'Wren', session: null }),
];
const disk = { total: 900 * 1024 ** 3, free: 64 * 1024 ** 3, level: 'ok' };

test('Storage draws the approved page: one computer mark, one filter toolbar, one-line rows and the account policy', async () => {
  const realFetch = globalThis.fetch;
  // Requests after the page is taken down still answer here, never the network.
  after(() => { globalThis.fetch = realFetch; });
  await withDesktopDOM(async (vite, root) => {
    // A server to ask (answered by the fetch below) and a socket that never opens, so the store sets up no reconnecting.
    Object.assign(window, { __KESTREL__: { port: 1, token: 't' } });
    Object.assign(globalThis, { WebSocket: class { close() {} send() {} } });
    const { StorageView } = await vite.ssrLoadModule('/src/components/StoragePage.tsx');
    const { putResource } = await vite.ssrLoadModule('/src/store.ts');
    const { ready } = await vite.ssrLoadModule('@kestrel/agent-contract/core');
    const policy = { policies: {}, auto: { node: true, desktop: false, idle: true, idleDays: 14 } };
    putResource('/api/cleanup-policy', ready(policy));
    globalThis.fetch = (async (input: RequestInfo | URL) => String(input).includes('/api/cleanup-policy') ? Response.json(policy) : Response.json({}, { status: 404 })) as typeof fetch;
    const w = window as unknown as Record<string, unknown>;
    Object.assign(globalThis, { MouseEvent: w.MouseEvent ?? class {}, Element: w.Element, HTMLElement: w.HTMLElement });
    const removed: string[][] = [];
    const draw = (computer = { name: 'Blum Laptop', kind: 'desktop', here: true }) => act(() => root.render(h(StorageView, {
      computer, rows, total: rows.length, disk, readOnly: null, onRemove: async (ids: string[]) => { removed.push([...ids]); },
    })));
    await draw();
    const text = (s: string) => [...document.querySelectorAll(s)].map((e) => e.textContent?.trim());

    // The computer is named once, at Disk usage; Automatic removal is the account's.
    assert.deepEqual(text('.scope-mark'), ['Blum Laptop', 'All computers']);
    assert.deepEqual(text('.settings-section h2'), ['Disk usage', 'Worktrees', 'Worktree clean-up', 'Automatic removal']);

    // One filter toolbar: search, both picks and Clear filters as a secondary button, off while nothing filters.
    const toolbar = document.querySelector('.storage-filters')!;
    assert.equal(document.querySelectorAll('.storage-filters').length, 1);
    assert.equal(toolbar.querySelectorAll('input[aria-label="Search worktrees"], select').length, 3);
    const clear = toolbar.querySelector('button.secondary-button')!;
    assert.equal(clear.textContent, 'Clear filters');
    assert.ok(clear.hasAttribute('disabled'));
    assert.equal(document.querySelector('.storage-count')?.textContent, '4 of 4');

    // Columns, and the title over its branch in one cell; an unknown session status reads as a dash.
    assert.deepEqual(text('.storage-table thead th').slice(1), ['Session', 'Project', 'Status', 'State', 'Size']);
    const first = document.querySelector('.storage-table tbody tr')!;
    assert.equal(first.querySelector('.worktree-title')?.textContent, 'Enhancing Factories workflows feature');
    assert.match(first.querySelector('.worktree-branch')!.textContent!, /^matt\/a-/);
    assert.equal(document.querySelectorAll('.storage-table a, .storage-table .link-button').length, 0);
    assert.deepEqual(text('.storage-table tbody td.status'), ['Idle', 'Complete', 'Working', '—']);
    assert.deepEqual(text('.storage-table tbody td.state'), ['Safe to remove', 'Safe to remove', 'In use', 'Uncommitted files']);

    // Only worktrees safe to remove can be chosen; Remove names how many.
    assert.equal(document.querySelectorAll('.storage-table tbody .listing-check:disabled').length, 2);
    const boxes = [...document.querySelectorAll<HTMLInputElement>('.storage-table tbody .listing-check:not(:disabled)')];
    assert.equal(boxes.length, 2);
    // A click on the row (not its title) chooses it, as in every listing.
    await act(() => (first.querySelector('td.project') as HTMLElement).dispatchEvent(new window.Event('click', { bubbles: true })));
    assert.match(document.querySelector('.listing-bar')!.textContent!, /1 selected.*Remove 1/);

    // A filter narrows the rows, counts, enables Clear filters and is kept per account and computer.
    const state = toolbar.querySelector<HTMLSelectElement>('select[aria-label="Worktree state"]')!;
    await act(() => {
      for (const option of state.querySelectorAll('option')) option.toggleAttribute('selected', option.getAttribute('value') === 'safe');
      state.dispatchEvent(new window.Event('change', { bubbles: true }));
    });
    assert.equal(document.querySelectorAll('.storage-table tbody tr').length, 2);
    assert.equal(document.querySelector('.storage-count')?.textContent, '2 of 4');
    assert.ok(!toolbar.querySelector('button.secondary-button')!.hasAttribute('disabled'));
    assert.match(localStorage.getItem('storage-filters:here') ?? '', /"state":"safe"/);
    await act(() => root.render(h('div')));
    await draw();
    assert.equal(document.querySelectorAll('.storage-table tbody tr').length, 2);
    await act(() => (document.querySelector('.storage-filters button.secondary-button') as HTMLButtonElement).click());
    assert.equal(document.querySelectorAll('.storage-table tbody tr').length, 4);
    assert.equal(localStorage.getItem('storage-filters:here'), '');

    // The account's policy, stated, with the way to change it.
    assert.match(document.querySelector('.storage-policy')!.textContent!, /desktops off, worker nodes on/);
    assert.match(document.querySelector('.storage-policy')!.textContent!, /removed after 14 idle days/);
    assert.equal(document.querySelector('.storage-policy button')?.textContent, 'Edit policy in Git');

    // Another computer: its own filters, no reminder threshold (it is this computer's).
    await draw({ name: 'Mac Mini', kind: 'node', here: false });
    assert.deepEqual(text('.settings-section h2'), ['Disk usage', 'Worktrees', 'Automatic removal']);
    assert.equal(document.querySelector('.storage-table .worktree-title')?.tagName, 'SPAN');
  });
});

test('the policy line says each switch and the idle days', async () => {
  await withDesktopDOM(async (vite) => {
    const { autoRemovalText } = await vite.ssrLoadModule('/src/components/StorageCleanup.tsx');
    assert.deepEqual(autoRemovalText({ node: false, desktop: true, idle: true, idleDays: 1 }), {
      line: 'Clean worktrees are removed after 1 idle day',
      detail: 'Always after completion or archive. After a merge or when the disk is low: desktops on, worker nodes off.',
    });
    assert.equal(autoRemovalText({ node: true, desktop: false, idle: false, idleDays: 7 }).line, 'Idle worktrees are kept');
  });
});
