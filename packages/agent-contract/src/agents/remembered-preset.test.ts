// A new New session draft opens with the session preset the last session was started with (Matt, 2026-12-22).
import { describe, expect, it } from 'vitest';
import { clearSessionPreset, openedDraft, openingPreset, type SessionPreset } from './session-presets.ts';
import { DEFAULT_REMEMBERED, presetToOpenFor, rememberStartedPreset, storedRemembered, withStartFrom, type Remembered } from './sticky-controls.ts';
import { withScope, type Controls } from '../sidebar/tabs.ts';

const release: SessionPreset = { id: 'rel', name: 'Release', projectId: 'p1', folderId: null, projectAgent: null, agent: 'claude', model: 'opus', effort: 'high', fast: false, startBranch: 'feat/0.5.0', pinned: false, tags: ['0.5.0'] };
const unscoped: SessionPreset = { ...release, id: 'quick', name: 'Quick', projectId: null, startBranch: '', tags: [] };
const presets = [release, unscoped];
const plain: Controls = { agent: 'codex', model: 'gpt', permission: 'auto', projectId: 'p2', groupId: null };

const used = (id: string | undefined, r: Remembered = DEFAULT_REMEMBERED) => rememberStartedPreset(r, id);
/** The draft a fresh New session opens with, once the presets are read: the whole rule, from what is remembered. */
const opened = (r: Remembered, prefill: Partial<Controls> = {}, list: readonly SessionPreset[] = presets, base: Controls = plain) => {
  const toOpen = presetToOpenFor(r, prefill);
  return openedDraft({ ...base, ...prefill, ...(toOpen ? { presetToOpen: toOpen } : {}) }, list);
};

describe('the session preset a new draft opens with', () => {
  it('is the one the last session was started with, applied with its start branch, and Clear puts back the draft’s own choices', () => {
    const draft = opened(used('rel'));
    expect(draft).toMatchObject({ sessionPreset: 'rel', projectId: 'p1', startBranch: 'feat/0.5.0', agent: 'claude', model: 'opus', tags: ['0.5.0'] });
    expect(draft.presetToOpen).toBeUndefined();
    // Clear preset puts back the draft's own runner and pin; the project stays where the preset put it, as for any preset.
    expect(clearSessionPreset(draft)).toEqual({ ...plain, projectId: 'p1' });
  });

  it('is none after a session started with none, and nothing takes its place', () => {
    const r = used(undefined, used('rel'));
    expect(r.sessionPreset).toBeUndefined();
    expect(presetToOpenFor(r, {})).toBeUndefined();
    expect(opened(r)).toEqual(plain);
  });

  it('is none when the remembered preset was deleted', () => {
    const draft = opened(used('rel'), {}, [unscoped]);
    expect(draft).toEqual(plain);
    expect(openingPreset({ ...plain, presetToOpen: { id: 'rel' } }, [unscoped])).toBeNull();
  });

  it('is none when new sessions always start the same way', () => {
    const fixed = withStartFrom(used('rel'), 'fixed');
    expect(presetToOpenFor(fixed, {})).toBeUndefined();
    expect(opened(fixed)).toEqual(plain);
  });

  it('is applied only to a draft opened for its own project when the entry point named one', () => {
    expect(opened(used('rel'), { projectId: 'p2' })).toEqual({ ...plain, projectId: 'p2' });
    expect(opened(used('rel'), { projectId: 'p1' })).toMatchObject({ sessionPreset: 'rel', startBranch: 'feat/0.5.0' });
    // The Unscoped page names no project: only an Unscoped preset.
    expect(opened(used('rel'), { projectId: null }).sessionPreset).toBeUndefined();
    expect(opened(used('quick'), { projectId: null }).sessionPreset).toBe('quick');
    expect(opened(used('quick'), { projectId: 'p1' }).sessionPreset).toBeUndefined();
  });

  it('keeps the pin a New pinned session chose over an unpinned preset, for the plain and the project command', () => {
    const pinnedDraft = opened(used('rel'), { pinned: true });
    expect(pinnedDraft).toMatchObject({ sessionPreset: 'rel', pinned: true });
    expect(opened(used('rel'), { pinned: true, projectId: 'p1' })).toMatchObject({ sessionPreset: 'rel', pinned: true });
    // Clear preset keeps the pin too: it was the draft's own before the preset.
    expect(clearSessionPreset(pinnedDraft).pinned).toBe(true);
    // With no pin chosen by the entry point, the preset's own pin applies.
    expect(opened(used('rel'), {}, presets, { ...plain, pinned: true }).pinned).toBe(false);
  });

  it('is never applied to a teaching or Set up draft, or on top of a preset already chosen', () => {
    expect(presetToOpenFor(used('rel'), { teaches: 'agent' })).toBeUndefined();
    expect(presetToOpenFor(used('rel'), { purpose: 'setup' })).toBeUndefined();
    expect(openingPreset({ ...plain, teaches: 'agent', presetToOpen: { id: 'rel' } }, presets)).toBeNull();
    expect(openingPreset({ ...plain, purpose: 'setup', presetToOpen: { id: 'rel' } }, presets)).toBeNull();
    expect(openingPreset({ ...plain, sessionPreset: 'quick', presetToOpen: { id: 'rel' } }, presets)).toBeNull();
  });

  it('waits, unchanged, until the presets are read', () => {
    const waiting: Controls = { ...plain, presetToOpen: { id: 'rel' } };
    expect(openedDraft(waiting, null)).toBe(waiting);
    expect(openedDraft(plain, presets)).toBe(plain);
  });

  it('is forgotten when the draft moves to another project, folder or computer before the presets are read', () => {
    const waiting: Controls = { ...plain, presetToOpen: { id: 'rel' } };
    expect(withScope(waiting, { projectId: 'p1' }).presetToOpen).toBeUndefined();
    expect(withScope(waiting, { machine: 'other' }).presetToOpen).toBeUndefined();
  });

  it('survives a JSON round trip of the remembered choices, and an older store without it reads as none', () => {
    const r = used('rel', { ...DEFAULT_REMEMBERED, preset: 'model-preset' });
    const back = storedRemembered(JSON.parse(JSON.stringify({ remembered: r })));
    expect(back.sessionPreset).toBe('rel');
    expect(back.preset).toBe('model-preset');
    expect(storedRemembered({ remembered: { agent: 'claude', projectId: null, byAgent: {} } }).sessionPreset).toBeUndefined();
    expect(storedRemembered({ remembered: { agent: 'claude', projectId: null, byAgent: {}, sessionPreset: 7 } }).sessionPreset).toBeUndefined();
  });

  it('keeps the same object when nothing changes', () => {
    const r = used('rel');
    expect(rememberStartedPreset(r, 'rel')).toBe(r);
    expect(rememberStartedPreset(DEFAULT_REMEMBERED, undefined)).toBe(DEFAULT_REMEMBERED);
  });
});
