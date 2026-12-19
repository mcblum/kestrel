import assert from 'node:assert/strict';
import { test } from 'node:test';
import { act, createElement, useState } from 'react';
import { applyPreset } from '@kestrel/agent-contract/shared/who-does-what';
import { DEFAULT_CONTROLS } from '@kestrel/agent-contract/shared/tabs';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/shared/roles';
import { withDesktopDOM } from './desktop-dom.ts';
import type { useSessionAgent } from '../src/components/useSessionAgent.ts';

test('project suggestions follow scope, respect opt-out and keep manual choices distinct from identical presets', async () => {
  await withDesktopDOM(async (vite, root) => {
    const { useSessionAgent: useAgent } = await vite.ssrLoadModule('/src/components/useSessionAgent.ts');
    const { setApp, putResource } = await vite.ssrLoadModule('/src/store.ts');
    const runner = { agent: 'codex', model: 'model', effort: '' };
    const agents = ['build', 'orchestrator', 'review'].map(id => ({
      id, text: { version: 1 }, def: { factory: null, scope: 'local:p', role: id, name: id, runner, fallbacks: [] },
    }));
    agents.push({ ...agents[0]!, id: 'second-builder', def: { ...agents[0]!.def, scope: 'local:q', runner: { ...runner, model: 'second' } } });
    setApp({ agents: { agents, roles: BUILT_IN_ROLES } });
    let result!: ReturnType<typeof useSessionAgent>;
    function Draft() {
      const [draft, change] = useState({ ...DEFAULT_CONTROLS, projectId: 'p' });
      result = useAgent(draft, change);
      return null;
    }
    await act(async () => { root.render(createElement(Draft)); });
    await act(() => putResource('/api/agent-book/scopes', { state: 'ready', value: ['p', 'q', 'other'].map(projectId => ({ projectId, keys: [] })) }));
    const generic = { id: 'generic', name: 'General builder', agent: 'claude', model: 'general', effort: '', fast: false };
    const lead = { ...generic, id: 'lead', name: 'General lead', model: 'lead-model' };
    const review = { ...generic, id: 'critic', agent: 'codex', model: 'model' } as const;
    const design = { ...review, id: 'designer', model: 'design-model' };
    const suggest = (suggestOrchestrator: boolean) => act(() => putResource('/api/who-does-what', { state: 'ready', value: {
      suggestOrchestrator,
      roles: { build: generic.id, review: review.id, design: design.id }, orchestrators: [lead.id], presets: [generic, lead, review, design],
    } }));
    await suggest(true);
    const project = (projectId: string | null) => act(() => result.onChange({ ...result.controls, projectId }));
    const selected = () => result.projectAgents?.selected?.id;
    assert.equal(selected(), 'orchestrator');
    assert.equal(result.controls.agent, 'codex');
    await project('other');
    assert.equal(result.controls.model, DEFAULT_CONTROLS.model);
    assert.equal(result.projectAgents?.preferredPreset, undefined);
    await project('p');
    const { tabsView } = await vite.ssrLoadModule('/src/tabsStore.ts');
    await act(() => setApp({ tabs: { ...tabsView(), remembered: { agent: 'claude', byAgent: { claude: { model: 'last-pick', effort: '', fast: false } } } } }));
    await act(() => result.projectAgents!.choose('orchestrator'));
    await project('other');
    assert.equal(result.controls.model, 'last-pick');
    await project('p');
    await act(() => result.projectAgents!.choose(null));
    await project('other');
    await project('p');
    await suggest(false);
    assert.equal(selected(), undefined);
    assert.equal(result.controls.agent, 'claude');
    await act(() => result.projectAgents!.choose('review'));
    assert.equal(result.readOnly, true);
    await suggest(true);
    assert.equal(selected(), 'review');
    for (const preset of [review, design]) {
      await act(() => result.onChange(result.projectAgents!.plainPreset(applyPreset(result.controls, preset))));
      assert.equal(selected(), undefined);
      assert.equal(result.controls.model, preset.model);
      assert.equal(result.sessionRole, undefined);
      assert.equal(result.readOnly, false);
      assert.equal(result.controls.permission, DEFAULT_CONTROLS.permission);
    }
    await act(() => result.projectAgents!.choose('build'));
    assert.equal(selected(), 'build');
    await project('q');
    assert.equal(selected(), 'second-builder');
    assert.equal(result.controls.model, 'second');
    await project('other');
    assert.equal(selected(), undefined);
    assert.equal(result.controls.model, 'general');
    assert.equal(result.sessionRole, 'build');
    await project(null);
    assert.equal(result.controls.agent, 'claude');
    await project('p');
    assert.equal(selected(), 'build');
    await act(() => result.onChange({ ...result.controls, projectAgent: null, projectRole: undefined }));
    assert.equal(selected(), undefined);
    await act(() => result.onChange({ ...result.controls, projectId: 'other' }));
    assert.deepEqual(result.projectAgents?.choices, []);
    await act(() => result.onChange({ ...result.controls, projectId: 'p' }));
    assert.equal(selected(), 'orchestrator');
  });
});
