// A long session list (design/long-lists): pages of whole families, a large family cut short under its lead, and search,
// selection and dots on the shipped pages.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { act, createElement as h } from 'react';
import type { Link, SessionView, WorkspaceState } from '@kestrel/agent-contract/core';
import { LISTING_PAGE } from '../src/components/listingPages.ts';
import { families, FAMILY_ROWS, flatFamilies, rowKey, selectionActions, sessionPage, tableBranches } from '../src/pages/sessionRows.ts';
import { withDesktopDOM } from './desktop-dom.ts';

const now = Date.now();
const session = (id: string, n: number, patch: object = {}): SessionView => ({
  id, title: `Session ${id}`, agent: 'claude', state: 'done', note: '', tags: [], groupId: null, request: null, stopped: false,
  filing: { status: 'filed', projectId: 'p', projects: [], discarded: false }, updatedAt: now - n * 60000, lastActivityAt: now - n * 60000, ...patch,
}) as unknown as SessionView;
const list = (count: number, patch: (n: number) => object = () => ({})) => Array.from({ length: count }, (_, n) => session(`s${n}`, n, patch(n)));
const under = (parentId: string, ...children: string[]) => children.map((childId) => ({ id: `${parentId}-${childId}`, parentId, childId, kind: 'delegate', createdAt: now }) as Link);
const ids = (rows: readonly { kind: string }[]) => (rows as Parameters<typeof rowKey>[0][]).map(rowKey);
const none = () => 0;

test('the selection bar leads with the list\'s own action and keeps the other in its menu', () => {
  const groups = [{ id: 'group:g', label: 'Group' }];

  const sessions = selectionActions('archive', { archive: true, read: false }, groups);
  const unread = selectionActions('read', { archive: false, read: true }, []);

  assert.deepEqual(sessions.primary, { id: 'archive', label: 'Archive', disabled: false });
  assert.deepEqual(sessions.items.map(({ id, label, disabled }) => ({ id, label, disabled })), [{ id: 'read', label: 'Mark as read', disabled: true }, { id: 'move', label: 'Move to group', disabled: false }]);
  assert.deepEqual(sessions.items[1]!.children, groups);
  assert.deepEqual(unread.primary, { id: 'read', label: 'Mark as read', disabled: false });
  assert.deepEqual(unread.items.map(({ id, disabled }) => ({ id, disabled })), [{ id: 'archive', disabled: true }, { id: 'move', disabled: true }]);
});

test('a family stands where its lead does, siblings keep the order given, and a page never splits one', () => {
  const sessions = list(50);
  // s30 is the lead's child, listed far below it; s19's children would be split by row 20.
  const all = families(sessions, [...under('s2', 's30', 's5'), ...under('s5', 's40'), ...under('s17', 's18', 's19')]);
  const first = sessionPage(all, 1, none);
  assert.deepEqual(ids(first.rows).slice(0, 8), ['s0', 's1', 's2', 's5', 's40', 's30', 's3', 's4']);
  assert.deepEqual(first.rows.slice(2, 6).map((r) => r.depth), [0, 1, 2, 1]);
  assert.deepEqual(ids(first.rows).slice(-3), ['s17', 's18', 's19']);
  assert.deepEqual([first.shown, first.total], [22, 50]);
  assert.equal(first.next, LISTING_PAGE);
  const second = sessionPage(all, 2, none);
  assert.equal(second.shown, first.shown + first.next, 'the button says what it adds');
  const last = sessionPage(all, 3, none);
  assert.deepEqual([last.shown, last.next], [50, 0]);
  assert.equal(new Set(ids(last.rows)).size, 50, 'every session once');
});

test('a short list takes pages of its own size', () => {
  const page = sessionPage(flatFamilies(list(12)), 1, none, 5);

  assert.deepEqual(ids(page.rows), ['s0', 's1', 's2', 's3', 's4']);
  assert.deepEqual([page.shown, page.total, page.next], [5, 12, 5]);
});

test('a large family shows its first few, then its own Show more, which pushes no other row away', () => {
  const sessions = list(100);
  const children = Array.from({ length: 60 }, (_, n) => `s${n + 1}`);
  const all = families(sessions, under('s0', ...children));
  const first = sessionPage(all, 1, none);
  assert.deepEqual(first.rows[FAMILY_ROWS + 1], { kind: 'more', lead: sessions[0], depth: 1, shown: FAMILY_ROWS, total: 60 });
  assert.equal(first.rows[FAMILY_ROWS + 2]!.kind, 'session');
  assert.deepEqual([first.shown, first.total], [LISTING_PAGE, 100]);
  const opened = sessionPage(all, 1, (id) => (id === 's0' ? 1 : 0));
  const kept = new Set(ids(opened.rows));
  assert.ok(ids(first.rows).every((id) => kept.has(id)), 'opening a family keeps the rest of the page');
  assert.equal(opened.shown, first.shown + LISTING_PAGE);
  const whole = sessionPage(all, 9, () => 9);
  assert.deepEqual([whole.shown, whole.next, whole.rows.some((r) => r.kind === 'more')], [100, 0, false]);
  // The last drawn child is not the branch's end: the Show more row under it is.
  const branches = tableBranches(first.rows);
  assert.equal(branches.get(`s${FAMILY_ROWS}`)!.last, false);
  assert.equal(branches.get('more:s0')!.last, true);
});

test('a child whose lead is not listed stands on its own; flat lists nest nothing', () => {
  const sessions = list(4);
  assert.deepEqual(families(sessions.slice(1), under('s0', 's2')).map((f) => f.length), [1, 1, 1]);
  assert.deepEqual(flatFamilies(sessions).map((f) => f[0]!.depth), [0, 0, 0, 0]);
  // Links that go round in a circle lose nobody.
  assert.equal(sessionPage(families(sessions, [...under('s0', 's1'), ...under('s1', 's0')]), 1, none).shown, 4);
});

/** Change a field through React: linkedom's own events do not. */
const change = (field: Element, event: object) => act(async () => {
  const props = (field as unknown as Record<string, { onChange(event: object): void }>)[Object.keys(field).find((k) => k.startsWith('__reactProps'))!]!;
  props.onChange(event);
});

/** A sessions page with its own store, and what a person does on it. */
async function onPage(view: object, workspace: WorkspaceState, seen: Record<string, number>, work: (page: Page) => Promise<void>) {
  await withDesktopDOM(async (vite, root) => {
    let socket: { onmessage?: (event: { data: string }) => void } = {};
    Object.assign(window, { __KESTREL__: { port: 1, token: 't' } });
    const w = window as unknown as Record<string, unknown>;
    Object.assign(globalThis, {
      WebSocket: class { constructor() { socket = this; } send() {} close() {} }, MouseEvent: w.MouseEvent ?? class {}, Element: w.Element, HTMLElement: w.HTMLElement, KeyboardEvent: w.KeyboardEvent ?? class {},
      ResizeObserver: class { observe() {} unobserve() {} disconnect() {} }, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      fetch: async () => ({ ok: false, status: 404, json: async () => ({ error: 'not here' }), text: async () => '' }),
    });
    const { SessionList } = await vite.ssrLoadModule('/src/pages/SessionList.tsx');
    await vite.ssrLoadModule('/src/store.ts');
    const push = (message: object) => socket.onmessage!({ data: JSON.stringify(message) });
    await act(async () => { push({ type: 'state', state: workspace }); push({ type: 'seen', seen }); });
    await act(async () => root.render(h(SessionList, { view, workspace, sessions: workspace.sessions, title: 'Atlas', elsewhere: null, onNewSession: () => {} })));
    await work({
      push: (state) => push({ type: 'state', state }),
      titles: () => [...document.querySelectorAll('.stable .trow-title-text')].map((e) => e.textContent!),
      row: (title) => [...document.querySelectorAll('.stable .trow')].find((r) => r.querySelector('.trow-title-text')?.textContent === title) as Element,
      count: () => document.querySelector('.listing-count')!.textContent!,
      footer: () => document.querySelector('.stable + .listing-more')?.textContent ?? null,
      click: (el) => act(async () => (el as HTMLElement).click()),
      tick: (box) => change(box, { target: { checked: true }, nativeEvent: {} }),
      search: (text) => change(document.querySelector('.listing-search input')!, { target: { value: text } }),
    });
  });
}
interface Page { push(state: WorkspaceState): void; titles(): string[]; row(title: string): Element; count(): string; footer(): string | null; click(el: Element | null | undefined): Promise<void>; tick(box: Element): Promise<void>; search(text: string): Promise<void> }
const workspaceOf = (sessions: SessionView[], links: Link[] = []) => ({
  projects: [{ id: 'p', name: 'Atlas', folders: [] }], sessions, links, groups: [], machines: [{ id: 'node-1', name: 'worker-a' }], trees: { ungrouped: [] }, pins: [], archived: { projects: [], sessions: [], groups: [] }, workstreams: [], archivedWorkstreams: [], waits: [],
}) as unknown as WorkspaceState;
const seenNow = (sessions: SessionView[]) => Object.fromEntries(sessions.map((s) => [s.id, now]));
const PROJECT = { kind: 'project', id: 'p' };
const checks = () => [...document.querySelectorAll('.stable .trow .listing-check')] as HTMLInputElement[];

test('a project page opens at 20, searches every session, and starts again at the first page when the search changes', async () => {
  const sessions = list(70, (n) => (n === 66 ? { title: 'Display avalanche warnings' } : {}));
  await onPage(PROJECT, workspaceOf(sessions, under('s60', 's66')), seenNow(sessions), async (page) => {
    assert.equal(page.titles().length, 20);
    assert.equal(page.footer(), 'Show 20 more20 of 70 shown');
    await page.click(document.querySelector('.stable + .listing-more button'));
    assert.equal(page.footer(), 'Show 20 more40 of 70 shown');
    await page.search('avalanche');
    assert.deepEqual(page.titles(), ['Display avalanche warnings']);
    // Only the child matches: it stands alone and says who started it.
    assert.match(page.row('Display avalanche warnings').textContent!, /delegated by Session s60/);
    assert.equal(page.footer(), null);
    await page.search('');
    assert.equal(page.footer(), 'Show 20 more20 of 70 shown');
  });
});

test('Select all takes the drawn rows only and says how many; Show more keeps the picks and picks nothing new', async () => {
  const sessions = list(70);
  const children = Array.from({ length: 12 }, (_, n) => `s${n + 1}`);
  await onPage(PROJECT, workspaceOf(sessions, under('s0', ...children)), seenNow(sessions), async (page) => {
    assert.equal(page.count(), 'Select all 20 shown');
    await page.tick(document.querySelector('.listing-bar > .listing-check')!);
    assert.equal(page.count(), '20 selected · 20 shown');
    await page.click(document.querySelector('.listing-more-row button'));
    assert.equal(page.count(), '20 selected · 27 shown', 'the family’s hidden seven come unpicked');
    assert.equal(document.querySelector('.listing-more-row'), null);
    await page.click(document.querySelector('.stable + .listing-more button'));
    assert.equal(page.count(), '20 selected · 47 shown');
    assert.equal(checks().filter((c) => c.checked).length, 20);
    // A filter that hides picked rows drops them, so no action can reach one out of sight.
    await page.search('Session s1');
    // Of s1 and s10 to s19, only s1 and s13 to s19 had been drawn and picked.
    assert.equal(page.count(), '8 selected · 11 shown');
  });
});

test('All sessions stays flat, with the same pages', async () => {
  const sessions = list(30);
  await onPage({ kind: 'all' }, workspaceOf(sessions, under('s0', 's25')), seenNow(sessions), async (page) => {
    assert.equal(document.querySelectorAll('.stable .trow.nested').length, 0);
    assert.equal(page.footer(), 'Show 10 more20 of 30 shown');
  });
});

test('the status word is said once, the dot follows the title of working and waiting sessions on any computer, and new output is still said', async () => {
  const sessions = [
    session('here', 0, { state: 'running', note: 'Working…' }), session('there', 1, { state: 'running', note: 'Working on the map', runsOn: 'node-1' }),
    session('asks', 2, { state: 'attention', note: 'Which scale?' }), session('fresh', 3), session('fresh-there', 4, { runsOn: 'node-1' }), session('old', 5),
  ];
  const seen = { ...seenNow(sessions), fresh: 0, 'fresh-there': 0 };
  await onPage(PROJECT, workspaceOf(sessions), seen, async (page) => {
    const dot = (id: string) => page.row(`Session ${id}`).querySelector('.trow-title-text + .status-dot');
    for (const [id, label] of [['here', 'Working'], ['there', 'Working'], ['asks', 'Needs your answer']] as const) assert.equal(dot(id)?.getAttribute('aria-label'), label);
    for (const id of ['fresh', 'fresh-there', 'old']) assert.equal(page.row(`Session ${id}`).querySelector('.status-dot'), null);
    assert.equal(document.querySelector('.tcell-status .status-dot'), null);
    assert.equal(page.row('Session here').querySelector('.trow-update'), null, 'the note only repeated the status');
    assert.equal(page.row('Session there').querySelector('.trow-update')!.textContent, 'Working on the map');
    for (const id of ['fresh', 'fresh-there']) assert.equal(page.row(`Session ${id}`).querySelector('.visually-hidden')?.textContent, 'New since you last looked');
    assert.equal(page.row('Session old').querySelector('.visually-hidden'), null);
  });
});

/** The server's answer to what archiving each picked session takes: itself, and those `plans` puts under it. */
const planned = (ids: string[], plans: Record<string, string[]>) =>
  ({ ok: true, status: 200, json: async () => ({ plans: Object.fromEntries(ids.map((id) => [id, [id, ...(plans[id] ?? [])]])) }) });

test('Archive asks before it takes sessions under the picked ones that are not selected, and not when all of them are', async () => {
  const sessions = list(30);
  const children = Array.from({ length: 12 }, (_, n) => `s${n + 1}`);
  await onPage(PROJECT, workspaceOf(sessions, under('s0', ...children)), seenNow(sessions), async (page) => {
    const archived: string[] = [];
    const plans: Record<string, string[]> = { s0: children };
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (url.endsWith('/api/archive/plan')) return planned(body.ids, plans);
      if (body.archived) archived.push(body.id);
      return { ok: true, status: 200, json: async () => ({ changed: [body.id] }) };
    }) as unknown as typeof fetch;
    const settle = async () => { for (let n = 0; n < 10; n++) await act(() => new Promise((r) => setTimeout(r, 5))); };
    const archive = async () => { await page.click([...document.querySelectorAll('.listing-bar button')].find((b) => b.textContent === 'Archive')); await settle(); };
    const answer = async (label: string) => { await page.click([...document.querySelectorAll('dialog button')].find((b) => b.textContent === label)); await settle(); };
    await page.tick(checks()[0]!);
    await archive();
    assert.match(document.querySelector('dialog')!.textContent!, /also archives 12 sessions under it that you did not select/);
    await answer('Cancel');
    assert.deepEqual(archived, []);
    await archive();
    // A session joins the lead while the question is open: the answer was not about it, so it is asked again.
    plans.s0 = [...children, 'late'];
    await act(async () => page.push(workspaceOf([...sessions, session('late', 40)], under('s0', ...children, 'late'))));
    await answer('Archive all 13');
    assert.deepEqual(archived, []);
    await answer('Archive all 14');
    assert.deepEqual(archived, ['s0'], 'the lead alone is sent; the server takes the rest');
  });
  await onPage(PROJECT, workspaceOf(sessions, under('s0', 's1')), seenNow(sessions), async (page) => {
    const archived: string[] = [];
    const plans = { s0: ['s1'] };
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (url.endsWith('/api/archive/plan')) return planned(body.ids, plans);
      if (body.archived) archived.push(body.id);
      return { ok: true, status: 200, json: async () => ({ changed: [body.id] }) };
    }) as unknown as typeof fetch;
    await page.tick(checks()[0]!);
    await page.tick(checks()[1]!);
    await page.click([...document.querySelectorAll('.listing-bar button')].find((b) => b.textContent === 'Archive'));
    for (let n = 0; n < 10; n++) await act(() => new Promise((r) => setTimeout(r, 5)));
    assert.equal(document.querySelector('dialog'), null);
    assert.deepEqual(archived, ['s0']);
  });
});

test('Archive counts a session under one that is out of sight, which only the server can see, and sends what was agreed to, picked or not', async () => {
  // The delegate between s0 and s1 is in an archived group, so the window has neither it nor a link to s1.
  const sessions = list(3);
  for (const pickLeaf of [false, true]) {
    await onPage(PROJECT, workspaceOf(sessions), seenNow(sessions), async (page) => {
      const archived: { id: string; agreed: string[] }[] = [];
      globalThis.fetch = (async (url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}'));
        if (url.endsWith('/api/archive/plan')) return planned(body.ids, { s0: ['s1'] });
        if (body.archived) archived.push({ id: body.id, agreed: body.agreed });
        return { ok: true, status: 200, json: async () => ({ changed: ['s0', 's1'] }) };
      }) as unknown as typeof fetch;
      const settle = async () => { for (let n = 0; n < 10; n++) await act(() => new Promise((r) => setTimeout(r, 5))); };
      await page.tick(checks()[0]!);
      if (pickLeaf) await page.tick(checks()[1]!);
      await page.click([...document.querySelectorAll('.listing-bar button')].find((b) => b.textContent === 'Archive'));
      await settle();
      if (pickLeaf) assert.equal(document.querySelector('dialog'), null);
      else {
        assert.match(document.querySelector('dialog')!.textContent!, /also archives 1 session under it that you did not select/);
        await page.click([...document.querySelectorAll('dialog button')].find((b) => b.textContent === 'Archive all 2'));
        await settle();
      }
      assert.deepEqual(archived, [{ id: 's0', agreed: ['s0', 's1'] }]);
    });
  }
});
