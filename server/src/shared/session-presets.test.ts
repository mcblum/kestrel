import { describe, expect, it } from 'vitest';
import { applySessionPreset, clearSessionPreset, presetStartProblem, reconcilePreset, type PresetDraft, type SessionPreset } from '@kestrel/agent-contract/shared/session-presets';
import { withScope, type Controls } from '@kestrel/agent-contract/shared/tabs';

const draft: Controls = { agent: 'codex', model: 'gpt', permission: 'auto', projectId: 'p1', groupId: null, pinned: false, projectAgent: undefined, projectRole: 'build' };
const preset: SessionPreset = { id: 'a', name: 'Release', projectId: 'p1', folderId: null, projectAgent: 'orchestrator', agent: 'claude', model: 'opus', effort: 'high', fast: false, startBranch: 'feat/0.4.0', pinned: true, tags: ['0.4.0'] };
const other: SessionPreset = { ...preset, id: 'b', projectAgent: null, startBranch: 'main', pinned: false, tags: [] };

describe('a session preset on a draft', () => {
  it('applies its runner, branch, pin and tags, keeps the mode, and Clear puts the draft back', () => {
    const applied = applySessionPreset(draft, preset);
    expect(applied).toMatchObject({ agent: 'claude', model: 'opus', projectAgent: 'orchestrator', startBranch: 'feat/0.4.0', pinned: true, tags: ['0.4.0'], sessionPreset: 'a', permission: 'auto' });
    expect(applied.projectRole).toBeUndefined();
    expect(clearSessionPreset(applied)).toEqual(draft);
  });

  it('clears to the draft before the first preset, after switching between presets', () => {
    const twice = applySessionPreset(applySessionPreset(draft, preset), other);
    expect(twice).toMatchObject({ sessionPreset: 'b', startBranch: 'main', pinned: false, tags: [] });
    expect(clearSessionPreset(twice)).toEqual(draft);
  });

  it('drops the preset, its branch and tags when another agent or model is chosen, restoring the pin it changed', () => {
    const applied = applySessionPreset(draft, preset);
    const picked = reconcilePreset(applied, { ...applied, projectAgent: 'designer' });
    expect(picked).toMatchObject({ projectAgent: 'designer', pinned: false });
    expect(picked.sessionPreset).toBeUndefined();
    expect(picked.startBranch).toBeUndefined();
    expect(picked.tags).toBeUndefined();
    // A pin changed by hand on the draft is kept.
    const pinned = reconcilePreset(applied, { ...applied, pinned: false, pinEdited: true });
    expect(pinned).toMatchObject({ sessionPreset: 'a', pinned: false });
    const model = reconcilePreset(pinned, { ...pinned, model: 'sonnet' });
    expect(model).toMatchObject({ model: 'sonnet', pinned: false, pinEdited: true });
    expect(model.sessionPreset).toBeUndefined();
  });

  it('keeps the preset for a change of mode, and drops it (with its branch) when the project, folder or computer changes', () => {
    const applied = applySessionPreset(draft, preset);
    expect(reconcilePreset(applied, { ...applied, permission: 'ask' }).sessionPreset).toBe('a');
    for (const moved of [{ projectId: 'p2' }, { folderId: 'f2' }, { machine: 'm1' }] as Partial<PresetDraft>[]) {
      const next = reconcilePreset(applied, { ...applied, ...moved });
      expect(next.sessionPreset).toBeUndefined();
      expect(next.startBranch).toBeUndefined();
    }
    expect(withScope(applied, { projectId: 'p2' }).startBranch).toBeUndefined();
    expect(withScope(applied, { machine: 'm1' }).sessionPreset).toBeUndefined();
    expect(withScope(applied, { groupId: 'g' }).sessionPreset).toBe('a');
  });

  it('applies an Unscoped preset as no project, folder or branch, and Clear puts the project back', () => {
    const unscoped: SessionPreset = { ...other, id: 'u', projectId: null, startBranch: '' };
    const applied = applySessionPreset({ ...draft, folderId: 'f1' }, unscoped);
    expect(applied).toMatchObject({ projectId: null, folderId: null, sessionPreset: 'u', agent: 'claude', model: 'opus' });
    expect(applied.startBranch).toBeUndefined();
    expect(clearSessionPreset(applied).sessionPreset).toBeUndefined();
  });

  it('says which choice needs attention before starting', () => {
    const applied = applySessionPreset(draft, preset);
    expect(presetStartProblem(applied, [preset], false)).toBeNull();
    expect(presetStartProblem(applied, [], false)).toMatch(/deleted/);
    expect(presetStartProblem(applied, [preset], true)).toMatch(/agent saved in Release/);
    expect(presetStartProblem(draft, [], true)).toBeNull();
  });
});
