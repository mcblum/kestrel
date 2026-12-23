import assert from 'node:assert/strict';
import { test } from 'node:test';
import { act, createElement } from 'react';
import { withDesktopDOM } from './desktop-dom.ts';

test('links in both sides of the guide open the requested pane beside the conversation', async () => {
  await withDesktopDOM(async (vite, root) => {
    const { Message } = await vite.ssrLoadModule('/src/components/Conversation.tsx');
    const { tabsView, tabActions } = await vite.ssrLoadModule('/src/tabsStore.ts');
    tabActions.open({ kind: 'session', sessionId: 'guide' });
    const initial = tabsView().state.activeId;
    for (const [author, text, path] of [
      ['you', 'Teach me how to read Settings → Usage and plan a review.', '#/settings/usage'],
      ['agent', 'In **Settings → Models & roles → Who does what**, add reviewers.', '#/settings/presets'],
      ['agent', 'Open **Settings → Connections → Sign in**.', '#/settings/connections'],
      ['agent', 'Check **Settings → Permissions**.', '#/settings/permissions'],
      ['agent', 'Configure **Settings → Tickets**.', '#/settings/tickets'],
      ['agent', 'Choose **Who does what**.', '#/settings/presets'],
      ['agent', 'Check **Settings → Connections**.', '#/settings/connections'],
      ['you', 'Explain Autopilot.', '#/settings/git'],
      ['agent', '**Bearings**', '#/bearings'],
      ['agent', '**Overview → Visualizer**', '#/'],
      ['agent', '**Import**', '#/import'],
      ['agent', 'You can add a folder.', '#/new-project'],
      ['agent', 'You can open an assigned issue.', '#/tickets'],
    ] as const) {
      const message = { id: 'onboarding-1', author, time: '', text };
      await act(() => root.render(createElement(Message, { sessionId: 'guide', message })));
      const link = document.querySelector('a')!;
      assert.equal(link.getAttribute('href'), path);
      await act(() => link.click());
      const { tabs, activeId } = tabsView().state;
      assert.equal(tabs.find((t: { id: string }) => t.id === activeId).path, path);
      assert.ok(tabs.some((t: { id: string }) => t.id === initial));
      tabActions.activate(initial);
    }
  });
});

test('Settings offers only an existing guide and Help prefers the shared examples over a retained live chat', async () => {
  await withDesktopDOM(async (vite, root) => {
    const { SetupSetting } = await vite.ssrLoadModule('/src/onboarding/SetupSetting.tsx');
    const { guideProject } = await vite.ssrLoadModule('/src/onboarding/guide.ts');
    await act(() => root.render(createElement(SetupSetting)));
    const buttons = Array.from(document.querySelectorAll('button'), button => button.textContent);
    assert.ok(buttons.includes('Run setup'));
    assert.ok(!buttons.includes('Kestrel Onboarding'));
    const retained = { purpose: 'onboarding-live', startedIn: 'retained' };
    const guide = { purpose: 'onboarding', startedIn: 'shared' };
    assert.equal(guideProject({ sessions: [], archived: { sessions: [] } }), undefined);
    assert.equal(guideProject({ sessions: [retained], archived: { sessions: [guide] } }), 'shared');
    assert.equal(guideProject({ sessions: [retained], archived: { sessions: [] } }), 'retained');
  });
});
