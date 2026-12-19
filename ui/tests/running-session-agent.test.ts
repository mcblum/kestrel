import assert from 'node:assert/strict';
import { test } from 'node:test';
import { act, createElement } from 'react';
import { DEFAULT_CONTROLS } from '@kestrel/agent-contract/shared/tabs';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/shared/roles';
import { withDesktopDOM } from './desktop-dom.ts';

test('a running session names its agent on the Preset button, ticks it in the menu and keeps the others from being chosen', async () => {
  await withDesktopDOM(async (vite, root) => {
    // linkedom has no layout: the menu's placement watches sizes that never change here.
    Object.assign(globalThis, { ResizeObserver: class { observe() {} disconnect() {} } });
    const { useRunningAgent } = await vite.ssrLoadModule('/src/components/useSessionAgent.ts');
    const { PresetControl } = await vite.ssrLoadModule('/src/components/controls/PresetControl.tsx');
    const { setApp, putResource } = await vite.ssrLoadModule('/src/store.ts');
    const runner = { agent: 'claude', model: 'lead-model', effort: '' };
    const agents = ['orchestrator', 'build'].map(id => ({
      id, text: { version: 1 }, def: { factory: null, scope: 'local:p', role: id, name: id === 'build' ? 'Project Builder' : 'Project Orchestrator', runner, fallbacks: [] },
    }));
    // The Orchestrator falls back to the saved preset; a stage's agent belongs to a factory that is not the project's default.
    agents[0]!.def.fallbacks = [{ agent: 'claude', model: 'other-model', effort: '' }] as never;
    agents.push({ id: 'stage', text: { version: 2 }, def: { factory: 'elsewhere', scope: 'all', role: 'build', name: 'Factory Builder', runner, fallbacks: [] } } as never);
    setApp({ agents: { agents, roles: BUILT_IN_ROLES } });
    const plain = { id: 'plain', name: 'Plain preset', agent: 'claude', model: 'other-model', effort: '', fast: false };
    const picked: string[] = [];
    function Running({ ranBy, model }: { ranBy?: { id: string; version: number }; model: string }) {
      const projectAgents = useRunningAgent({ startedIn: 'p', ...(ranBy ? { ranBy } : {}) });
      return createElement(PresetControl, { projectAgents, running: true, value: { ...DEFAULT_CONTROLS, agent: 'claude', model, effort: '', fast: false, projectId: 'p' }, onChange: (_next: unknown, id: string) => picked.push(id) });
    }
    const draw = (props: Parameters<typeof Running>[0]) => act(async () => { root.render(createElement(Running, props)); });
    await draw({ ranBy: { id: 'orchestrator', version: 1 }, model: 'lead-model' });
    await act(() => putResource('/api/agent-book/scopes', { state: 'ready', value: [{ projectId: 'p', keys: [] }] }));
    await act(() => putResource('/api/who-does-what', { state: 'ready', value: { roles: {}, orchestrators: [], presets: [plain] } }));
    const doc = root.ownerDocument ?? document;
    const button = () => doc.querySelector('.ctl-preset .ctl-button') as HTMLButtonElement;
    const rows = () => [...doc.querySelectorAll('.preset-menu [role="menuitemradio"]')] as HTMLElement[];
    const ticked = () => rows().filter(r => r.getAttribute('aria-checked') === 'true').map(r => r.querySelector('.preset-name')!.textContent);
    assert.equal(button().textContent, 'Project Orchestrator');
    await act(async () => { button().click(); });
    assert.deepEqual(rows().map(r => r.querySelector('.preset-name')!.textContent), ['Project Orchestrator', 'Project Builder', 'Plain preset']);
    assert.deepEqual(ticked(), ['Project Orchestrator']);
    assert.equal(doc.body.textContent!.includes('Use session defaults'), false);
    // Another agent is listed, says why it cannot be chosen, and a click on it changes nothing.
    assert.equal(rows()[1]!.getAttribute('aria-disabled'), 'true');
    assert.match(rows()[1]!.textContent!, /a session keeps its agent/);
    await act(async () => { rows()[1]!.click(); });
    assert.deepEqual(picked, []);
    // A preset still changes the model; the agent stays named, and the preset it is on now is ticked beside it.
    await act(async () => { rows()[2]!.click(); });
    assert.deepEqual(picked, ['plain']);
    await draw({ ranBy: { id: 'orchestrator', version: 1 }, model: 'other-model' });
    assert.equal(button().textContent, 'Project Orchestrator');
    await act(async () => { button().click(); });
    assert.deepEqual(ticked(), ['Project Orchestrator', 'Plain preset']);
    // An agent the project does not offer (another factory's, in a run's stage) is still named, first in the list.
    await draw({ ranBy: { id: 'stage', version: 2 }, model: 'lead-model' });
    assert.equal(button().textContent, 'Factory Builder');
    assert.deepEqual(rows().map(r => r.querySelector('.preset-name')!.textContent), ['Factory Builder', 'Project Orchestrator', 'Project Builder', 'Plain preset']);
    assert.deepEqual(ticked(), ['Factory Builder']);
    await act(async () => { button().click(); });
    // Its saved preset removed in Settings: the agent is still named and ticked, without the runner's details.
    agents.push({ id: 'orphan', text: { version: 1 }, def: { factory: null, scope: 'local:p', role: 'build', name: 'Orphaned Builder', runner: { preset: 'Removed preset', id: 'gone-preset' }, fallbacks: [] } } as never);
    await act(() => setApp({ agents: { agents: [...agents], roles: BUILT_IN_ROLES } }));
    await draw({ ranBy: { id: 'orphan', version: 1 }, model: 'lead-model' });
    assert.equal(button().textContent, 'Orphaned Builder');
    await act(async () => { button().click(); });
    assert.deepEqual(ticked(), ['Orphaned Builder']);
    assert.equal(rows()[0]!.querySelector('.preset-detail')!.textContent, 'Build');
    await act(async () => { button().click(); });
    // A session no agent ran shows its preset as before.
    await draw({ model: 'other-model' });
    assert.equal(button().textContent, 'Plain preset');
  });
});
