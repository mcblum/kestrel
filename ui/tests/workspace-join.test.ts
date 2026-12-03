import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closeTab, initialTabs, openTarget, prune, splitWorkspace } from '@kestrel/server/tabs';
import { WorkspaceViews } from '../src/workspaceViews.ts';

const storage = new Map<string, string>();
Object.assign(globalThis, {
  window: { kestrelShell: {}, addEventListener() {} },
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  },
});

test('closing or pruning the last left tab retains the mounted right settings editor', () => {
  const left = openTarget(initialTabs(), { kind: 'session', sessionId: 'old' }, 'old-tab', { newTab: false });
  const split = splitWorkspace(left, 'right');
  const before = openTarget(split, { kind: 'page', path: '#/settings/environment' }, 'settings', { newTab: false });
  for (const after of [closeTab(before, 'old-tab'), prune(before, new Set())]) {
    const views = new WorkspaceViews();
    views.update(left, split);
    views.update(split, before);
    const mountedKey = views.pane('right');
    views.update(before, after);
    assert.equal(after.activeId, 'settings');
    assert.equal(views.pane('left'), mountedKey);
  }
});

test('joining preserves two New PR drafts for the same session and the destination of a late answer', async () => {
  const { tabActions, tabsView } = await import('../src/tabsStore.ts');
  const { documentKey, chooseNewPullRequestFor, preparedNewPullRequestIn, editNewPullRequestIn, newPullRequestIn } = await import('../src/sessionView.ts');
  const session = { kind: 'session' as const, sessionId: 'shared' };
  const startForm = (title: string) => {
    tabActions.open(session);
    const key = documentKey('shared');
    const request = chooseNewPullRequestFor(key, 'manual')!;
    editNewPullRequestIn('shared', { title, body: title });
    return { id: tabsView().state.activeId, request };
  };
  const left = startForm('left draft');
  tabActions.splitWorkspace();
  const right = startForm('right draft');
  const pendingKey = documentKey('shared');
  tabActions.joinWorkspace();
  assert.equal(documentKey('shared'), pendingKey);
  assert.equal(newPullRequestIn(documentKey('shared'))?.form.body, 'right draft');
  tabActions.activate(left.id);
  preparedNewPullRequestIn(pendingKey, right.request, { prefill: { title: '', base: 'release', body: '' } });
  assert.equal(newPullRequestIn(pendingKey)?.form.base, 'release');
  assert.equal(newPullRequestIn(documentKey('shared'))?.form.base, '');
  assert.equal(newPullRequestIn(documentKey('shared'))?.form.title, 'left draft');
  assert.equal(newPullRequestIn(pendingKey)?.form.title, 'right draft');
});

test('the single workspace can recover both parked messages after joining', async () => {
  const { tabActions, tabsView } = await import('../src/tabsStore.ts');
  const { drafts } = await import('../src/store.ts');
  const park = (text: string) => {
    tabActions.openNew({}, {}, true);
    drafts.set('tab:' + tabsView().state.activeId, text);
    tabActions.open({ kind: 'page', path: '#/project/' + text });
  };
  park('first');
  tabActions.splitWorkspace();
  park('second');
  tabActions.joinWorkspace();
  tabActions.openNew({}, {}, false);
  assert.equal(drafts.get('tab:' + tabsView().state.activeId), 'second');
  tabActions.close(tabsView().state.activeId, false);
  tabActions.openNew({}, {}, false);
  assert.equal(drafts.get('tab:' + tabsView().state.activeId), 'first');
});
