import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withDesktopDOM } from './desktop-dom.ts';
import { act, createElement as h, Fragment, useState } from 'react';
import { paneTabs, type Tab, type WorkspaceSide } from '@kestrel/agent-contract/shared/tabs';

test('workspace tabs keep only unsaved editors, isolate Save and close, and retain the focused pane on join', async () => {
  await withDesktopDOM(async (vite, root) => {
    const { TabBodies } = await vite.ssrLoadModule('/src/components/TabBodies.tsx');
    const { SaveBar, UnsavedDialog } = await vite.ssrLoadModule('/src/components/SaveBar.tsx');
    const { useDraft, leave } = await vite.ssrLoadModule('/src/unsaved.ts');
    const { tabActions, tabsView, useTabs, workspaceViews } = await vite.ssrLoadModule('/src/tabsStore.ts');
    const { WorkspaceSideContext } = await vite.ssrLoadModule('/src/workspaceSide.ts');
    const renders = new Map<string, number>();
    function Editor({ id }: { id: string }) {
      renders.set(id, (renders.get(id) ?? 0) + 1);
      const [text, set] = useState('');
      const anchor = useDraft({ what: id, persistent: id === 'persistent', changed: !!text, problem: null, save: async () => true, discard: () => set('') });
      return h(Fragment, null, h('span', { ref: anchor }), h('input', { id, value: text, onInput: e => set(e.currentTarget.value) }), h(SaveBar));
    }
    const renderTab = (tab: Tab) => h(Editor, { id: tab.id });
    function Workspace() {
      const state = useTabs(v => v.state);
      return h(Fragment, null, ...((state.split ? ['left', 'right'] : ['left']) as WorkspaceSide[]).map(side =>
        h(WorkspaceSideContext.Provider, { key: workspaceViews.pane(side), value: side },
          h(TabBodies, { group: paneTabs(state, side), side, children: renderTab }))), h(UnsavedDialog));
    }
    const { setApp, appStore } = await vite.ssrLoadModule('/src/store.ts');
    const tabs = ['draft', 'clean', 'persistent'].map(id => ({ kind: 'page', id, path: '#/settings/environment' }));
    setApp({ tabs: { ...appStore.get().tabs, state: { tabs, activeId: 'draft' } } });
    const input = (id: string) => document.getElementById(id) as HTMLInputElement;
    const edit = (id: string) => act(() => {
      input(id).value = 'unsaved';
      input(id).dispatchEvent(new window.Event('input', { bubbles: true }));
    });
    await act(() => root.render(h(Workspace)));
    const first = input('draft');
    await edit('draft');
    await act(() => tabActions.step(1));
    assert.equal(document.querySelector('dialog'), null);
    assert.equal(first.closest('.tab-body')?.hasAttribute('hidden'), true);
    assert.equal(document.querySelector('.tab-body:not([hidden]) .save-bar-status')?.textContent, 'No changes to save.');
    await act(() => tabActions.activateNth(3));
    assert.equal(input('clean'), null);
    await edit('persistent');
    await act(() => tabActions.activate('draft'));
    assert.equal(input('persistent'), null);
    assert.equal(input('draft'), first);
    assert.equal(first.value, 'unsaved');
    await act(() => tabActions.activate('clean'));
    const count = renders.get('draft');
    await edit('clean');
    assert.equal(renders.get('draft'), count);
    await act(() => tabActions.close('draft'));
    assert.equal(document.querySelector('dialog h2')?.textContent, 'Save your changes to draft?');
    await act(() => leave.discard());
    assert.equal(input('draft'), null);
    assert.equal(input('clean').value, 'unsaved');

    for (const focus of ['right', 'left']) {
      await act(() => tabActions.splitWorkspace());
      const right = tabsView().state.activeId;
      await edit(right);
      await act(() => tabActions.focusPane(focus));
      const kept = input(tabsView().state.activeId);
      const lost = focus === 'left' ? right : 'clean';
      await act(() => tabActions.joinWorkspace());
      assert.equal(document.querySelector('dialog h2')?.textContent, 'Save your changes to ' + lost + '?');
      await act(() => leave.discard());
      assert.equal(input(kept.id), kept);
      assert.equal(kept.value, 'unsaved');
      if (focus === 'right') {
        await act(() => tabActions.close(right));
        await act(() => leave.discard());
        await act(() => tabActions.activate('clean'));
        await edit('clean');
      }
    }
  });
});
