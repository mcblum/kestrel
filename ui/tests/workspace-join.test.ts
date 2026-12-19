import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closeTab, initialTabs, openTarget, prune, splitWorkspace } from '@kestrel/agent-contract/shared/tabs';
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

test('fresh New Session tabs follow the last successful pin choice across reloads', async () => {
  const { tabActions, tabsView, startingControls } = await import('../src/tabsStore.ts');
  const { storedRemembered } = await import('@kestrel/agent-contract/shared/sticky-controls');
  const open = (pinned?: boolean) => {
    tabActions.openNew(pinned === undefined ? {} : { pinned }, {}, true);
    const state = tabsView().state;
    const tab = state.tabs.find(t => t.id === state.activeId);
    assert.ok(tab?.kind === 'new');
    return tab;
  };
  const reload = () => startingControls({ ...tabsView(), remembered: storedRemembered(JSON.parse(JSON.stringify({ remembered: tabsView().remembered }))) });
  assert.equal(Boolean(open().controls.pinned), false);
  const pinned = open(true);
  assert.equal(Boolean(open().controls.pinned), false, 'an unsent choice does not change the next form');
  tabActions.becomeSession(pinned.id, 'pinned-session', pinned.controls);
  assert.equal(Boolean(open().controls.pinned), false, 'the PINNED shortcut is one-off');
  const edited = open();
  tabActions.becomeSession(edited.id, 'explicit-pin', { ...edited.controls, pinned: true, pinEdited: true });
  assert.equal(open().controls.pinned, true);
  assert.equal(reload().pinned, true);

  const unpinned = open(false);
  tabActions.becomeSession(unpinned.id, 'unpinned-session', { ...unpinned.controls, pinEdited: true });
  assert.equal(open().controls.pinned, false);
  assert.equal(reload().pinned, false);

  const remote = open(true);
  tabActions.becomeSession(remote.id, 'remote-session', null);
  assert.equal(reload().pinned, false, 'a provisional remote start has not succeeded yet');
  tabActions.rememberStartedPin(true);
  assert.equal(open().controls.pinned, true);
  assert.equal(reload().pinned, true);
});

test('a parked editor participates in closing its own tab, never the active tab’s Save bar', async () => {
  const { inScope } = await import('../src/unsaved.ts');
  const draft = {
    tab: 'a', side: 'left' as const, parked: true, what: 'Instructions', changed: true,
    anchor: { current: null }, problem: null, save: async () => true, discard() {},
  };
  assert.equal(inScope(draft, 'left'), false);
  assert.equal(inScope(draft, { tab: 'b' }), false);
  assert.equal(inScope(draft, { tab: 'a' }), true);
  assert.equal(inScope(draft, { pane: 'left' }), true);
  assert.equal(inScope(draft, 'all'), true);
  assert.equal(inScope({ ...draft, parked: false }, 'left'), true);
  assert.equal(inScope({ ...draft, parked: false }, 'right'), false);
});
