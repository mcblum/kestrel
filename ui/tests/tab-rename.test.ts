// Renaming a workspace tab where it stands: what it renames, through which request, and which tabs have no name to change.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { act, createElement as h, Fragment } from 'react';
import type { Tab } from '@kestrel/agent-contract/sidebar';
import { withDesktopDOM } from './desktop-dom.ts';
import { session, settle, state } from './feed-dom.ts';

const tabs = [
  { kind: 'session', id: 't-session', sessionId: 's' }, { kind: 'page', id: 't-project', path: '#/project/shop' },
  { kind: 'page', id: 't-group', path: '#/group/g' }, { kind: 'page', id: 't-workstream', path: '#/workstream/w' },
  { kind: 'page', id: 't-tag', path: '#/tag/Tide' }, { kind: 'page', id: 't-overview', path: '#/' }, { kind: 'page', id: 't-artifact', path: '#/artifact/a1' },
] as Tab[];

test('a tab is renamed in place, as what it holds, by a double-click or its menu', async () => {
  await withDesktopDOM(async (vite, root) => {
    Object.assign(window, { __KESTREL__: { port: 1, token: 't' } });
    const sent: string[] = [];
    Object.assign(globalThis, {
      WebSocket: class { send() {} close() {} }, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} }, Element: window.Element, HTMLElement: window.HTMLElement, HTMLInputElement: window.HTMLInputElement,
      innerWidth: 1280, innerHeight: 900,
      fetch: async (url: string, init?: { method?: string; body?: string }) => {
        if (init?.method === 'PATCH') sent.push(`${url.replace(/^http:\/\/127\.0\.0\.1:\d+/, '')} ${init.body}`);
        return new Response('{}');
      },
    });
    window.HTMLElement.prototype.scrollIntoView = () => {};
    const { TabStrip } = await vite.ssrLoadModule('/src/components/TabStrip.tsx');
    const { ContextMenuHost } = await vite.ssrLoadModule('/src/components/ContextMenu.tsx');
    const { appStore, setApp } = await vite.ssrLoadModule('/src/store.ts');
    const { useTabs } = await vite.ssrLoadModule('/src/tabsStore.ts');
    const held = session('s', 'Tide tables');
    setApp({
      workspace: state([held], { groups: [{ id: 'g', name: 'Chores' }], workstreams: [{ id: 'w', name: 'Harbor', sessionIds: [] }] } as never),
      resources: new Map([['/api/artifacts', { state: 'ready', value: { artifacts: [{ id: 'a1', name: 'Tides.md' }], scopes: [] } }]]),
      sessionsById: new Map([['s', held]]), tabs: { ...appStore.get().tabs, state: { tabs, activeId: 't-session' } },
    });
    const Strip = () => h(Fragment, null, h(TabStrip, { group: useTabs((v: { state: unknown }) => v.state), side: 'left', split: false, total: tabs.length }), h(ContextMenuHost));
    await act(() => root.render(h(Strip)));
    const tab = (name: string) => [...document.querySelectorAll<HTMLElement>('.tab')].find((el) => el.querySelector('.tab-title')!.textContent === name)!;
    const box = () => document.querySelector<HTMLInputElement>('.tab-title input');
    const doubleClick = (name: string) => act(async () => { tab(name).querySelector('.tab-main')!.dispatchEvent(new window.Event('dblclick', { bubbles: true })); });
    const props = () => { const el = box()! as any; return el[Object.keys(el).find((k) => k.startsWith('__reactProps'))!]; };
    const leave = async (value: string) => { await act(async () => props().onBlur({ currentTarget: { value } })); await settle(); };

    for (const [name, label] of [['Tide tables', 'Session name'], ['Shop', 'Project name'], ['Chores', 'Group name'], ['Harbor', 'Workstream name'], ['Tide', 'Tag name']] as const) {
      await doubleClick(name);
      assert.equal(box()?.getAttribute('aria-label'), label);
      await leave(` ${name} 2 `);
      assert.equal(box(), null);
    }
    assert.deepEqual(sent, [
      '/api/sessions/s {"title":"Tide tables 2"}', '/api/projects/shop {"name":"Shop 2"}', '/api/groups/g {"name":"Chores 2"}',
      '/api/workstreams/w {"name":"Harbor 2"}', '/api/tags/Tide {"name":"Tide 2"}',
    ]);
    assert.ok(tab('Tide 2'), 'the tag page’s tab follows the tag');

    // The same name, or none, asks for nothing; Kestrel's own pages have no name to change.
    for (const same of ['Tide tables', '  ']) { await doubleClick('Tide tables'); await leave(same); }
    await doubleClick('Overview');
    assert.deepEqual([box(), sent.length], [null, 5]);

    // Rename in the tab's menu edits the tab, not the sidebar's row.
    const renameByMenu = async (name: string) => {
      await act(async () => { tab(name).dispatchEvent(Object.assign(new window.Event('contextmenu', { bubbles: true }), { clientX: 5, clientY: 5 })); });
      await settle();
      await act(async () => { [...document.querySelectorAll<HTMLElement>('.context-menu button')].find((b) => b.textContent!.trim() === 'Rename')!.click(); });
    };
    await renameByMenu('Tide tables');
    assert.deepEqual([box()?.getAttribute('aria-label'), appStore.get().renaming], ['Session name', 'tab-name:t-session']);
    await leave('Tide tables');
    // An artifact has no sidebar row, and the same command.
    await renameByMenu('Tides.md');
    assert.deepEqual([box()?.getAttribute('aria-label'), appStore.get().renaming], ['File name', 'tab-name:t-artifact']);
  });
});
