// A new New session draft opens with the session preset the last session was started with (Matt, 2026-12-22).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { act, createElement } from 'react';
import { withDesktopDOM } from './desktop-dom.ts';

const preset = { id: 'a', name: 'Kestrel 0.5.0', projectId: 'p', folderId: null, projectAgent: null, agent: 'claude', model: 'opus', effort: '', fast: false, startBranch: 'feat/0.5.0', pinned: false, tags: ['0.5.0'] };
const other = { ...preset, id: 'b', name: 'Other project', projectId: 'q', startBranch: 'main', tags: [] };

test('a session started with a preset is remembered, the next fresh draft opens with it applied, and one started without forgets it', async () => {
  await withDesktopDOM(async (vite, root) => {
    // linkedom has no selection; the message box asks for one when it takes focus.
    Object.assign(globalThis, { Node: (globalThis as { window?: { Node?: unknown } }).window?.Node });
    Object.assign(document, { getSelection: () => null });
    Object.assign(globalThis, { ResizeObserver: class { observe() {} disconnect() {} }, requestAnimationFrame: (f: () => void) => setTimeout(f, 0), cancelAnimationFrame: (t: ReturnType<typeof setTimeout>) => clearTimeout(t) });
    const { NewSessionTab } = await vite.ssrLoadModule('/src/components/NewSessionTab.tsx');
    const { putResource } = await vite.ssrLoadModule('/src/store.ts');
    const { tabActions, tabsView, useTabs } = await vite.ssrLoadModule('/src/tabsStore.ts');
    const { storedRemembered } = await vite.ssrLoadModule('@kestrel/agent-contract');
    const active = () => {
      const state = tabsView().state;
      const tab = state.tabs.find((t: { id: string }) => t.id === state.activeId);
      assert.equal(tab?.kind, 'new');
      return tab;
    };
    const open = (prefill: Record<string, unknown> = {}) => {
      tabActions.openNew(prefill, {}, true);
      return active();
    };
    const doc = root.ownerDocument ?? document;
    // As the app draws it: the tab read from the store, so the controls written back are what is drawn next.
    const Live = ({ id }: { id: string }) => {
      const tab = useTabs((v: { state: { tabs: { id: string }[] } }) => v.state.tabs.find((t) => t.id === id));
      return tab ? createElement(NewSessionTab, { tab }) : null;
    };
    // The presets as the server answers them (no server here: a question asked while drawing fails, and is answered again).
    const draw = () => act(async () => {
      putResource('/api/session-presets', { state: 'ready', value: [preset, other] });
      root.render(createElement(Live, { id: active().id }));
    });

    // A draft sent with a preset applied: what it held before is remembered, and the preset beside it.
    const first = open();
    tabActions.becomeSession(first.id, 's1', first.controls, 'a');
    assert.equal(tabsView().remembered.sessionPreset, 'a');
    assert.equal(storedRemembered(JSON.parse(JSON.stringify({ remembered: tabsView().remembered }))).sessionPreset, 'a', 'kept across a restart');

    // The next fresh draft looks for it, and opens with it once the presets are read: its branch shown, Clear offered.
    const next = open();
    assert.deepEqual(next.controls.presetToOpen, { id: 'a' });
    await draw();
    assert.equal(active().controls.sessionPreset, 'a');
    assert.equal(active().controls.startBranch, 'feat/0.5.0');
    assert.equal(active().controls.presetToOpen, undefined);
    assert.match(doc.querySelector('.sp-confirmation')!.textContent!, /New worktree from feat\/0\.5\.0/);
    assert.equal(doc.querySelector('.composer-under.is-pending'), null);

    // A project's own New session for another project: the remembered preset is not applied there.
    open({ projectId: 'q' });
    await draw();
    assert.equal(active().controls.sessionPreset, undefined);
    assert.equal(active().controls.projectId, 'q');
    assert.equal(doc.querySelector('.sp-confirmation'), null);

    // Started with no preset (cleared, or another agent picked): the next draft opens plain.
    const plain = open();
    tabActions.becomeSession(plain.id, 's2', { ...plain.controls, presetToOpen: undefined }, undefined);
    assert.equal(tabsView().remembered.sessionPreset, undefined);
    assert.equal(open().controls.presetToOpen, undefined);

    // A start on another computer remembers its preset once it succeeded, as one here does.
    tabActions.rememberStartedPreset('b');
    assert.deepEqual(open().controls.presetToOpen, { id: 'b' });
  });
});

test('a fresh draft whose presets cannot be read opens plain and is never left waiting', async () => {
  await withDesktopDOM(async (vite, root) => {
    // linkedom has no selection; the message box asks for one when it takes focus.
    Object.assign(globalThis, { Node: (globalThis as { window?: { Node?: unknown } }).window?.Node });
    Object.assign(document, { getSelection: () => null });
    Object.assign(globalThis, { ResizeObserver: class { observe() {} disconnect() {} }, requestAnimationFrame: (f: () => void) => setTimeout(f, 0), cancelAnimationFrame: (t: ReturnType<typeof setTimeout>) => clearTimeout(t) });
    const { NewSessionTab } = await vite.ssrLoadModule('/src/components/NewSessionTab.tsx');
    const { putResource } = await vite.ssrLoadModule('/src/store.ts');
    const { tabActions, tabsView } = await vite.ssrLoadModule('/src/tabsStore.ts');
    tabActions.rememberStartedPreset('a');
    tabActions.openNew({}, {}, true);
    const active = () => tabsView().state.tabs.find((t: { id: string }) => t.id === tabsView().state.activeId);
    assert.deepEqual(active().controls.presetToOpen, { id: 'a' });
    await act(async () => putResource('/api/session-presets', { state: 'unavailable', reason: 'Not reachable.' }));
    await act(async () => { root.render(createElement(NewSessionTab, { tab: active() })); });
    await act(async () => { root.render(createElement(NewSessionTab, { tab: active() })); });
    assert.equal(active().controls.presetToOpen, undefined);
    assert.equal(active().controls.sessionPreset, undefined);
    const doc = root.ownerDocument ?? document;
    assert.equal(doc.querySelector('.composer-under.is-pending'), null);
  });
});
