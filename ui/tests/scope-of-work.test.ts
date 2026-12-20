// The Scope of Work in the window (design/scope-of-work/pane.md, approved 2026-12-17): the one list, a queued row
// opening to why it waits, its brief and Remove, moving a queued part by its grip, the column, the session bar's button and the conversation's card for it, the workstream page's
// block, and the user's choices (column open, rows open) kept per account across a reload.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { act, createElement as h } from 'react';
import { withDesktopDOM } from './desktop-dom.ts';

const source = (path: string): string => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');

const session = (id: string, over: Record<string, unknown> = {}) => ({ id, title: `Session ${id}`, state: 'done', branch: `b/${id}`, createdAt: 1, ...over });
const sessions = [
  session('lead', { title: 'Enhance factory workflows', branch: 'matt/workflows' }),
  session('design', { title: 'Stage editor', hostId: 'lead', state: 'attention', createdAt: 2 }),
  session('own', { title: 'Delivery receipts', createdAt: 3, part: { state: 'awaiting-merge', branch: 'matt/receipts' } }),
];
const links = [{ id: 'l1', kind: 'delegate', parentId: 'lead', childId: 'design' }, { id: 'l2', kind: 'delegate', parentId: 'lead', childId: 'own' }];
const part = (id: string, title: string, at: number) => ({ id, title, role: 'build', brief: `Brief of ${title}.`, project: 'app', at });
const scopes = { scopes: [{ sessionId: 'lead', queued: [part('q1', 'Notification channels', 1), part('q2', 'Create a ticket', 2)], problems: {}, roles: { design: 'Design', own: 'Build' }, outOfScope: ['Parallel stages within a workflow'] }] };

// Importing the store opens a socket. A real socket can close and retry against the next test’s fetch mock.
async function withScopeDOM(work: Parameters<typeof withDesktopDOM>[0]) {
  const { fetch, WebSocket } = globalThis;
  // linkedom forwards window properties to globalThis, even across fresh DOMs.
  const launch = Object.getOwnPropertyDescriptor(globalThis, '__KESTREL__');
  try {
    await withDesktopDOM(async (vite, root) => {
      Object.assign(window, { __KESTREL__: { port: 1, token: 't' } });
      Object.assign(globalThis, { WebSocket: class { readyState = 0; close() {} send() {} addEventListener() {} } });
      await work(vite, root);
    });
  } finally {
    Object.assign(globalThis, { fetch, WebSocket });
    if (launch) Object.defineProperty(globalThis, '__KESTREL__', launch);
    else Reflect.deleteProperty(globalThis, '__KESTREL__');
  }
}

test('the block is one list: title and branch, the started parts, a divider and the queue, and what is out of scope', async () => {
  await withScopeDOM(async (vite, root) => {
    Object.assign(globalThis, { Element: window.Element, HTMLElement: window.HTMLElement });
    const { ScopeOfWork } = await vite.ssrLoadModule('/src/scope/ScopeOfWork.tsx');
    const { scopeView } = await vite.ssrLoadModule('@kestrel/agent-contract/shared/scope-of-work');
    const view = scopeView('lead', scopes.scopes[0], { sessions, links });
    await act(() => root.render(h(ScopeOfWork, { view })));
    const text = document.querySelector('.plan')!.textContent!;
    assert.match(document.querySelector('.subject')!.textContent!, /^Enhance factory workflowsmatt\/workflows$/);
    // No groups, no count line, no queue heading, no search, no checkboxes (CLAUDE.md: this list needs no multiselect).
    for (const gone of [/Shared worktree/, /Separate worktrees/, /waiting on you · 2 queued/, /Queued · 2/, /done$/]) assert.doesNotMatch(text, gone);
    assert.equal(document.querySelectorAll('.plan input').length, 0);
    const lines = [...document.querySelectorAll('.part-toggle')].map((b) => b.textContent);
    assert.deepEqual(lines, [
      'Stage editorWaiting on you to approve · Design',
      'Delivery receiptsAwaiting merge · Build · matt/receipts',
      'Notification channelsQueued · Build',
      'Create a ticketQueued · Build',
    ]);
    // Each title on one line with its full text in a tooltip and its whole line in its name.
    const first = document.querySelector('.part-toggle')!;
    assert.equal(first.getAttribute('title'), 'Stage editor');
    assert.equal(first.getAttribute('aria-label'), 'Stage editor, Waiting on you to approve · Design');
    // A dot only for waiting on you; Awaiting merge is a grey icon and its words, no dot (Matt, 2026-12-17).
    assert.equal(document.querySelectorAll('.part-end i[aria-label="Waiting on you"]').length, 1);
    // The queue follows one divider, each with a grip that says how to move it.
    const queue = document.querySelector('.pending')!;
    assert.equal(queue.querySelectorAll('.work-row').length, 2);
    assert.equal(queue.querySelector('.grip')!.getAttribute('aria-label'), 'Reorder Notification channels. Drag or use the up and down arrow keys.');
    assert.match(text, /Parallel stages within a workflow/);

    // A queued row opens to why it waits, its brief and Remove.
    const toggle = queue.querySelector('.part-toggle') as HTMLButtonElement;
    await act(() => toggle.click());
    const detail = queue.querySelector('.part-detail')!;
    assert.equal(detail.querySelector('small')!.textContent, 'After Stage editor');
    assert.match(detail.textContent!, /Brief of Notification channels\./);
    assert.deepEqual([...detail.querySelectorAll('button')].map((b) => b.textContent), ['Remove']);
    // Which rows are open is the user's choice, kept per account and session.
    const { appStore } = await vite.ssrLoadModule('/src/store.ts');
    assert.deepEqual(appStore.get().scopeColumn.rows.lead, ['q1']);
    assert.match(localStorage.getItem('kestrel.scope-column') ?? '', /"lead":\["q1"\]/);
  });
});

test('a queued part moves by its grip: Up and Down by one, a drop as far as it was dragged, through the one move route', async () => {
  await withScopeDOM(async (vite, root) => {
    Object.assign(globalThis, { Element: window.Element, HTMLElement: window.HTMLElement, requestAnimationFrame: (f: () => void) => setTimeout(f, 0), CSS: { escape: (s: string) => s } });
    const { ScopeOfWork, dropIndex } = await vite.ssrLoadModule('/src/scope/ScopeOfWork.tsx');
    const { scopeView } = await vite.ssrLoadModule('@kestrel/agent-contract/shared/scope-of-work');
    const posted: { url: string; body: unknown }[] = [];
    globalThis.fetch = (async (url: string, init?: { body?: string }) => { posted.push({ url: String(url), body: JSON.parse(init?.body ?? 'null') }); return new Response(JSON.stringify(scopes), { status: 200 }); }) as typeof fetch;
    const three = { ...scopes.scopes[0], queued: [...scopes.scopes[0]!.queued, part('q3', 'Third', 3)] };
    await act(() => root.render(h(ScopeOfWork, { view: scopeView('lead', three, { sessions, links }) })));
    const grips = [...document.querySelectorAll('.grip')] as HTMLButtonElement[];
    // linkedom has no KeyboardEvent: an Event carrying the key, as React reads it.
    const arrowUp = () => Object.assign(new window.Event('keydown', { bubbles: true }), { key: 'ArrowUp' });
    await act(async () => { grips[2]!.dispatchEvent(arrowUp()); await new Promise((r) => setTimeout(r, 10)); });
    assert.deepEqual(posted.at(-1), { url: posted.at(-1)!.url, body: { part: 'q3', by: -1 } });
    assert.match(posted.at(-1)!.url, /\/api\/scopes\/lead\/move$/);
    assert.equal(document.querySelector('.spoken')!.textContent, 'Third, position 2 of 3');
    // At the top, Up asks nothing.
    const before = posted.length;
    await act(async () => { grips[0]!.dispatchEvent(arrowUp()); await new Promise((r) => setTimeout(r, 10)); });
    assert.equal(posted.length, before);
    // A drop in a gap lands the part there: the gap after the last row moves the first by two.
    assert.equal(dropIndex(0, 3), 2);
    assert.equal(dropIndex(2, 0), 0);
    assert.equal(dropIndex(1, 1), null);
    assert.equal(dropIndex(1, 2), null);
  });
});

test('an out-of-scope draft stays with its session, and a Save made from lines changed elsewhere keeps the text and shows them (review, 2026-12-17)', async () => {
  await withScopeDOM(async (vite, root) => {
    Object.assign(globalThis, { Element: window.Element, HTMLElement: window.HTMLElement, requestAnimationFrame: (f: () => void) => setTimeout(f, 0), CSS: { escape: (s: string) => s } });
    const { ScopeOfWork } = await vite.ssrLoadModule('/src/scope/ScopeOfWork.tsx');
    const { scopeView, OUT_OF_SCOPE_CHANGED } = await vite.ssrLoadModule('@kestrel/agent-contract/shared/scope-of-work');
    const withLines = (lines: string[]) => ({ ...scopes.scopes[0], outOfScope: lines });
    let current = ['A'];
    let refuse = true;
    const posted: { method: string; body: unknown }[] = [];
    globalThis.fetch = (async (url: string, init?: { method?: string; body?: string }) => {
      if (init?.method === 'PUT') {
        posted.push({ method: 'PUT', body: JSON.parse(init.body ?? 'null') });
        if (refuse) return new Response(JSON.stringify({ error: OUT_OF_SCOPE_CHANGED }), { status: 409 });
        return new Response(JSON.stringify({ lines: current }), { status: 200 });
      }
      return new Response(JSON.stringify({ scopes: [withLines(current)] }), { status: 200 });
    }) as typeof fetch;
    const draw = (id: string, lines: string[]) => act(() => root.render(h(ScopeOfWork, { view: { ...scopeView('lead', withLines(lines), { sessions, links }), sessionId: id } })));
    const button = (text: string) => [...document.querySelectorAll('.plan footer button')].find((b) => b.textContent === text) as HTMLButtonElement;
    await draw('lead', ['A']);
    await act(() => button('Edit').click());
    assert.ok(document.querySelector('.scope-out-edit textarea'));
    // Straight to another session's open column: the draft does not follow.
    await draw('other', ['Theirs']);
    assert.equal(document.querySelector('.scope-out-edit'), null);
    await draw('lead', ['A']);
    await act(() => button('Edit').click());
    // The lines changed elsewhere meanwhile: nothing is saved, the text stays, and the lines as they are now are shown.
    current = ['B'];
    await act(async () => { button('Save').click(); await new Promise((r) => setTimeout(r, 30)); });
    assert.deepEqual(posted.at(-1)!.body, { lines: ['A'], from: ['A'] });
    assert.equal((document.querySelector('.scope-out-edit textarea') as HTMLTextAreaElement).value, 'A');
    assert.match(document.querySelector('.scope-out-now')!.textContent!, /Changed elsewhere\. As they are now:B/);
    // The next Save is made from the lines as they are now.
    refuse = false;
    await act(async () => { button('Save').click(); await new Promise((r) => setTimeout(r, 30)); });
    assert.deepEqual(posted.at(-1)!.body, { lines: ['A'], from: ['B'] });
    assert.equal(document.querySelector('.scope-out-edit'), null);
  });
});

test('the column is closed until the user opens it, from the sidebar button or a card; the button says what is new or waiting; the choice is kept', async () => {
  await withScopeDOM(async (vite, root) => {
    Object.assign(globalThis, { Element: window.Element, HTMLElement: window.HTMLElement, requestAnimationFrame: (f: () => void) => setTimeout(f, 0) });
    // linkedom keeps no focus: what was focused is recorded.
    let focused: Element | null = null;
    window.HTMLElement.prototype.focus = function (this: Element) { focused = this; };
    const { ScopeColumn, useScopeColumnShown } = await vite.ssrLoadModule('/src/scope/ScopeColumn.tsx');
    const { ScopeButton } = await vite.ssrLoadModule('/src/scope/ScopeButton.tsx');
    const { ScopeReceiptCard } = await vite.ssrLoadModule('/src/scope/ScopeReceiptCard.tsx');
    const { setApp, appStore, applyScopes } = await vite.ssrLoadModule('/src/store.ts');
    const { scopeSeenKey } = await vite.ssrLoadModule('@kestrel/agent-contract/shared/account-seen');
    const posted: unknown[] = [];
    globalThis.fetch = (async (_url: string, init?: { body?: string }) => { posted.push(JSON.parse(init?.body ?? 'null')); return new Response('{}', { status: 200 }); }) as typeof fetch;
    const Column = ({ id }: { id: string }) => (useScopeColumnShown(id) ? h(ScopeColumn, { sessionId: id }) : null);
    const receipt = { sessionId: 'lead', at: 50, changes: [{ action: 'added', subject: 'Stage editor' }, { action: 'queued', subject: 'Notification channels' }] };
    await act(() => {
      setApp({ workspace: { sessions: sessions.map((s) => ({ ...s, state: 'done' })), links } } as never);
      applyScopes({ scopes: [{ ...scopes.scopes[0], changedAt: 50 }] });
    });
    await act(() => root.render(h('div', null, h(ScopeButton, { sessionId: 'lead', className: 'brand-button' }), h(ScopeReceiptCard, { receipt }), h(Column, { id: 'lead' }))));
    // Closed by default, though the session has a scope; a change not yet seen is the green dot.
    assert.equal(document.querySelector('.scope-col'), null);
    const button = document.querySelector('.scope-trigger') as HTMLButtonElement;
    assert.equal(button.getAttribute('aria-pressed'), 'false');
    assert.equal(button.title, 'Show Scope of Work · New changes');
    assert.equal(button.getAttribute('aria-label'), button.title);
    assert.ok(button.querySelector('.status-dot.green'));
    // The card: its rows, its count, and one Show.
    const card = document.querySelector('.scope-receipt')!;
    assert.match(card.textContent!, /Scope of Work2 changes/);
    assert.deepEqual([...card.querySelectorAll('.card-changes li')].map((li) => li.textContent), ['AddedStage editor', 'QueuedNotification channels']);
    // Every change is a row, however many one operation made (review, 2026-12-17).
    const { ScopeReceiptView } = await vite.ssrLoadModule('/src/scope/ScopeReceiptCard.tsx');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const many = Array.from({ length: 15 }, (_, i) => ({ action: 'out-of-scope', subject: `Line ${i}` }));
    const markup = renderToStaticMarkup(h(ScopeReceiptView, { receipt: { changes: many }, shown: false, toggle: () => {} }));
    assert.equal(markup.match(/<li/g)?.length, 15);
    assert.match(markup, /Line 14/);
    // One change is one quiet line: what was done and to what, beside the type, with no second subject.
    const single = renderToStaticMarkup(h(ScopeReceiptView, { receipt: { changes: [{ action: 'added', subject: 'Stage editor' }] }, shown: false, toggle: () => {} }));
    assert.match(single, /card-summary-quiet/);
    assert.match(single, /Added · Stage editor/);
    assert.doesNotMatch(single, /<li|card-summary-subject/);
    const show = card.querySelector('button') as HTMLButtonElement;
    assert.equal(show.textContent, 'Show');
    assert.equal(show.getAttribute('aria-label'), 'Show Scope of Work');
    await act(async () => { show.click(); await new Promise((r) => setTimeout(r, 10)); });
    assert.ok(document.querySelector('.scope-col'));
    assert.equal(appStore.get().scopeColumn.open, true);
    assert.equal(show.textContent, 'Hide');
    assert.equal(button.getAttribute('aria-pressed'), 'true');
    assert.equal(focused, document.querySelector('.scope-col .fu-close'));
    // Open is seen, on the account's record: the change it shows is marked, and the green dot goes.
    assert.deepEqual(posted.at(-1), { scope: { sessionId: 'lead', changedAt: 50 } });
    await act(() => setApp({ seen: { [scopeSeenKey('lead')]: 50 } } as never));
    assert.equal(button.querySelector('.status-dot'), null);
    assert.equal(button.title, 'Hide Scope of Work');
    // × closes it and gives focus back to what opened it.
    await act(async () => { (document.querySelector('.scope-col .fu-close') as HTMLButtonElement).click(); await new Promise((r) => setTimeout(r, 30)); });
    assert.equal(document.querySelector('.scope-col'), null);
    assert.equal(appStore.get().scopeColumn.open, false);
    assert.equal(focused, show);
    // A part waits on the user: amber wins, names it, and stays while the column is open.
    await act(() => setApp({ workspace: { sessions, links } } as never));
    assert.equal(button.title, 'Show Scope of Work · Stage editor needs your approval');
    assert.ok(button.querySelector('.status-dot.amber'));
    await act(() => button.click());
    assert.equal(button.title, 'Hide Scope of Work · Stage editor needs your approval');
    // Open, it stays open from session to session (Matt, 2026-12-20). Beside a part it shows the scope the part belongs to;
    // beside a session with none, a quiet line rather than closing.
    await act(() => root.render(h('div', null, h(ScopeButton, { sessionId: 'design', className: 'brand-button' }), h(Column, { id: 'design' }))));
    assert.ok(document.querySelector('.scope-col'));
    assert.match(document.querySelector('.scope-col')!.textContent!, /Notification channels/);
    assert.equal(document.querySelector('.scope-trigger')!.getAttribute('aria-pressed'), 'true');
    await act(() => root.render(h(Column, { id: 'nobody' })));
    assert.match(document.querySelector('.scope-col')!.textContent!, /This session has no Scope of Work\./);
  });
});

test('the column’s choices are kept bounded and read back from storage, anything malformed left out', async () => {
  await withDesktopDOM(async (vite) => {
    const { asScopeColumn, withScopeColumnOpen, withScopeRow, scopeOwner, NO_SCOPE_COLUMN, SCOPE_COLUMN_KEPT } = await vite.ssrLoadModule('/src/scope/column.ts');
    let state = withScopeRow(withScopeColumnOpen(NO_SCOPE_COLUMN, true), 's1', 'q1', true);
    assert.deepEqual(asScopeColumn(JSON.parse(JSON.stringify(state))), { open: true, rows: { s1: ['q1'] } });
    assert.deepEqual(withScopeRow(state, 's1', 'q1', false).rows, {});
    for (let i = 0; i < SCOPE_COLUMN_KEPT + 5; i++) state = withScopeRow(state, `x${i}`, 'r', true);
    assert.equal(Object.keys(state.rows).length, SCOPE_COLUMN_KEPT);
    assert.equal(state.rows.s1, undefined);
    // A choice saved per session before 2026-12-20 reads back closed; malformed rows are left out.
    assert.deepEqual(asScopeColumn({ open: { a: 'yes', b: true }, rows: { a: [1, 'r'] } }), { open: false, rows: { a: ['r'] } });
    // Whose scope goes with a session: its own, else its nearest lead's, else none; a loop in the links ends.
    const has = (id: string) => id === 'lead';
    assert.equal(scopeOwner('lead', links, has), 'lead');
    assert.equal(scopeOwner('design', links, has), 'lead');
    assert.equal(scopeOwner('stranger', links, has), null);
    assert.equal(scopeOwner('a', [{ id: 'x', kind: 'delegate', parentId: 'b', childId: 'a' }, { id: 'y', kind: 'delegate', parentId: 'a', childId: 'b' }], has), null);
  });
});

test('a reload brings back the column as the user left it', async () => {
  const saved = JSON.stringify({ open: true, rows: { lead: ['q2'] } });
  await withDesktopDOM(async (vite) => {
    localStorage.setItem('kestrel.scope-column', saved);
    Object.assign(window, { localStorage });
    const { readScopeColumn } = await vite.ssrLoadModule('/src/scope/column.ts');
    assert.deepEqual(readScopeColumn(), { open: true, rows: { lead: ['q2'] } });
  });
});

test('the column stacks above the pull request workflows in the one right-hand column, and the workstream page shows its lead’s', () => {
  const app = source('App.tsx');
  assert.match(app, /const sideColumn = workflowSidebar \|\| scopeShown;/);
  assert.match(app, /\{scopeShown && activeId && <ScopeColumn sessionId=\{activeId\} \/>\}\s*\{workflowSidebar && <WorkflowSidebar activeId=\{activeId\} \/>\}/);
  // Its button is in the sidebar's head and on the folded rail, left of Followups (Matt, 2026-12-20); no longer the
  // session bar's, which keeps a session's Outputs (kestrel-artifacts.md, section 18) after its pane icons.
  assert.match(source('components/Sidebar.tsx'), /<ScopeButton sessionId=\{activeId\} className="brand-button" \/>\s*<FollowupsButton className="brand-button" \/>/);
  assert.match(source('components/SidebarRail.tsx'), /<ScopeButton sessionId=\{activeId\} className="rail-button" \/>\s*<FollowupsButton className="rail-button" \/>/);
  assert.match(source('components/SessionBar.tsx'), /after=\{<OutputsButton sessionId=\{session\.id\} \/>\}/);
  assert.doesNotMatch(source('components/SessionBar.tsx'), /ScopeButton/);
  assert.match(source('components/PaneToolbar.tsx'), /\}\)\}\s*\{after\}\s*<\/div>/);
  // A Scope of Work card is a message of the conversation.
  assert.match(source('components/Conversation.tsx'), /\{message\.scope && <ScopeReceiptCard receipt=\{message\.scope\} \/>\}/);
  const page = source('pages/WorkstreamPage.tsx');
  assert.match(page, /<Objective id=\{id\}[^\n]*\/>\s*<\/section>\s*<LeadScope leadId=\{leadOf\(workstream\)\} \/>/);
  assert.match(source('store.ts'), /message\.type === 'scopes'\) applyScopes/);
  // Removing says what it did and Undo restores by the same route the other way.
  const actions = source('scope/actions.ts');
  assert.match(actions, /toasts\.show\(removedText\(titles\), \(\) => void restoreQueued\(sessionId, removed\)\)/);
});
