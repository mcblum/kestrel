import assert from 'node:assert/strict';
import { test } from 'node:test';
import { act, createElement } from 'react';
import { DEFAULT_CONTROLS } from '@kestrel/agent-contract/shared/tabs';
import { withDesktopDOM } from './desktop-dom.ts';

const preset = { id: 'a', name: 'Kestrel 0.4.0', projectId: 'p', folderId: null, projectAgent: null, agent: 'claude', model: 'opus', effort: '', fast: false, startBranch: 'feat/0.4.0', pinned: true, tags: ['0.4.0'] };
const unscoped = { ...preset, id: 'u', name: 'Quick question', projectId: null, startBranch: '', pinned: false, tags: [] };
const draft = { ...DEFAULT_CONTROLS, agent: 'claude', model: 'sonnet', projectId: 'p' };

test('the composer’s Preset menu lists the session presets first, names the applied one and clears it with Use session defaults', async () => {
  await withDesktopDOM(async (vite, root) => {
    Object.assign(globalThis, { ResizeObserver: class { observe() {} disconnect() {} } });
    const { PresetControl } = await vite.ssrLoadModule('/src/components/controls/PresetControl.tsx');
    const { putResource } = await vite.ssrLoadModule('/src/store.ts');
    const applied: (string | null)[] = [];
    const draw = (active: typeof preset | null) => act(async () => {
      root.render(createElement(PresetControl, { running: false, value: draft, onChange: () => undefined, projectAgents: {
        choices: [], missing: false, plainPreset: (n: unknown) => n, choose: () => undefined,
        sessionPresets: { list: [preset], active, apply: (id: string | null) => applied.push(id), describe: () => 'Claude · feat/0.4.0' },
      } }));
    });
    await draw(null);
    await act(() => putResource('/api/who-does-what', { state: 'ready', value: { roles: {}, orchestrators: [], presets: [{ id: 'quick', name: 'Quick tasks', agent: 'claude', model: 'sonnet', effort: '', fast: false }] } }));
    const doc = root.ownerDocument ?? document;
    const button = () => doc.querySelector('.ctl-preset .ctl-button') as HTMLButtonElement;
    const names = () => [...doc.querySelectorAll('.preset-menu .preset-name')].map((n) => n.textContent);
    await act(async () => { button().click(); });
    assert.deepEqual(names(), ['Kestrel 0.4.0', 'Quick tasks', 'Edit presets…']);
    await act(async () => { (doc.querySelector('.preset-menu [role="menuitemradio"]') as HTMLElement).click(); });
    assert.deepEqual(applied, ['a']);
    await draw(preset);
    assert.equal(button().textContent, 'Kestrel 0.4.0');
    await act(async () => { button().click(); });
    assert.deepEqual(names(), ['Kestrel 0.4.0', 'Use session defaults', 'Quick tasks', 'Edit presets…']);
    // The model preset that matches the draft is not ticked while a session preset is applied.
    const ticked = [...doc.querySelectorAll('.preset-menu [aria-checked="true"] .preset-name')].map((n) => n.textContent);
    assert.deepEqual(ticked, ['Kestrel 0.4.0']);
    const defaults = [...doc.querySelectorAll('.preset-menu [role="menuitem"]')].find((n) => n.textContent?.includes('Use session defaults')) as HTMLElement;
    await act(async () => { defaults.click(); });
    assert.deepEqual(applied, ['a', null]);
  });
});

test('the Session presets list applies a row, shows it applied, folds from the caret on the question, and offers New preset when empty', async () => {
  await withDesktopDOM(async (vite, root) => {
    const { SessionPresetShelf, SessionPresetSummary, SessionPresetsCaret } = await vite.ssrLoadModule('/src/components/SessionPresets.tsx');
    const { applySessionPreset } = await vite.ssrLoadModule('@kestrel/agent-contract/shared/session-presets');
    const { tabsView } = await vite.ssrLoadModule('/src/tabsStore.ts');
    const picked: unknown[] = [];
    const draw = (props: Record<string, unknown>) => act(async () => {
      root.render(createElement(SessionPresetShelf, { draft, presets: [preset, unscoped], modelPresets: [], hidden: false, apply: (p: unknown) => picked.push(p), focusTask: () => undefined, ...props }));
    });
    await draw({});
    const doc = root.ownerDocument ?? document;
    const row = () => doc.querySelector('.sp-pick') as HTMLButtonElement;
    assert.match(row().textContent!, /Kestrel 0\.4\.0/);
    assert.match(row().textContent!, /feat\/0\.4\.0/);
    // Every project's presets are listed, the draft's project first; an Unscoped one names no project and no branch.
    const rows = () => [...doc.querySelectorAll('.sp-pick')] as HTMLButtonElement[];
    assert.equal(rows().length, 2);
    assert.match(rows()[1]!.textContent!, /Quick question/);
    assert.match(rows()[1]!.querySelector('.sp-sub')!.textContent!, /^Unscoped · /);
    assert.equal(rows()[1]!.querySelector('.sp-from'), null);
    assert.equal(row().getAttribute('aria-pressed'), 'false');
    await act(async () => { row().click(); });
    assert.deepEqual(picked, [preset]);
    const applied = applySessionPreset(draft, preset);
    await draw({ draft: applied });
    assert.equal(row().getAttribute('aria-pressed'), 'true');
    assert.match(row().textContent!, /Applied to this draft/);
    // Activating the applied row again clears it.
    await act(async () => { row().click(); });
    assert.deepEqual(picked, [preset, null]);
    // A caret on the question folds the list: one remembered choice, and the draft is left alone.
    await act(async () => { root.render(createElement(SessionPresetsCaret)); });
    const caret = () => doc.querySelector('.sp-caret') as HTMLButtonElement;
    assert.equal(caret().getAttribute('aria-expanded'), 'true');
    await act(async () => { caret().click(); });
    assert.equal(tabsView().remembered.presetsHidden, true);
    assert.equal(caret().getAttribute('aria-expanded'), 'false');
    await act(async () => { caret().click(); });
    await draw({ draft: applied, hidden: true });
    assert.equal(doc.querySelector('.sp-pick'), null);
    assert.equal(doc.body.textContent!.includes('New preset'), false);
    // The editor names the preset's project; an Unscoped one has no branch to choose and saves without one.
    await draw({});
    await act(async () => { (doc.querySelectorAll('.sp-modify')[1] as HTMLButtonElement).click(); });
    const editor = doc.querySelector('.sp-editor') as HTMLFormElement;
    assert.match(editor.textContent!, /Project/);
    assert.match((doc.querySelector('#session-preset-project') as HTMLElement).textContent!, /Unscoped/);
    assert.equal(doc.querySelector('#session-preset-branch'), null);
    assert.equal((editor.querySelector('button[type="submit"]') as HTMLButtonElement).disabled, false);
    const cancel = [...editor.querySelectorAll('button')].find((b) => b.textContent === 'Cancel') as HTMLButtonElement;
    await act(async () => { cancel.click(); });
    assert.equal(doc.querySelector('.sp-editor'), null);
    await draw({ presets: [] });
    assert.match(doc.body.textContent!, /Save a project, starting branch, agent, pin and tags to start sessions from\./);
    assert.match(doc.body.textContent!, /New preset/);
    // The summary above the message box: the effective branch, pin and tags, and Clear preset.
    let cleared = 0;
    await act(async () => { root.render(createElement(SessionPresetSummary, { draft: applied, problem: null, onClear: () => cleared++ })); });
    assert.match(doc.body.textContent!, /New worktree from feat\/0\.4\.0/);
    assert.match(doc.body.textContent!, /Pinned/);
    assert.match(doc.body.textContent!, /0\.4\.0/);
    await act(async () => { (doc.querySelector('.sp-confirmation button') as HTMLButtonElement).click(); });
    assert.equal(cleared, 1);
  });
});
