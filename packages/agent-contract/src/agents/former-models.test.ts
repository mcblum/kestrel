import { describe, expect, it } from 'vitest';
import { asRememberedModels, MAX_REMEMBERED_MODELS, rememberModels, withFormer } from './former-models.ts';
import { fitToModel, knownName, menuRows, modelLabel, modelMenu, modelNotListed, modelToSend, notOfferedText, offeredModels, pickFromMenu, rowIdFor, UNNAMED_MODEL, UNREAD_MODEL } from './model-choice.ts';
import type { ModelOption } from './types.ts';

const ALL = ['low', 'medium', 'high', 'xhigh', 'max'];
const model = (id: string, label: string, resolves = id, more: Partial<ModelOption> = {}): ModelOption => ({ id, label, efforts: ALL, resolves, ...more });

// What Claude Code listed before and after Kestrel's bundled copy was updated (Kestrel's own log of both).
const CLAUDE_2_1_322 = [
  model('', 'Default', 'claude-fable-5-2'),
  model('opus', 'Opus 5.5', 'claude-opus-5-5', { fast: true }),
  model('fable', 'Fable 5.2', 'claude-fable-5-2', { fast: true }),
  model('sonnet', 'Sonnet 5.5', 'claude-sonnet-5-5'),
  model('haiku', 'Haiku 5.5', 'claude-haiku-5-5'),
  model('claude-fable-5-1', 'Fable 5.1'),
  model('claude-sonnet-5', 'Sonnet 5'),
];
const CLAUDE_2_1_354 = [
  model('', 'Default', 'claude-opus-5-6'),
  model('opus', 'Opus 5.6', 'claude-opus-5-6', { fast: true }),
  model('claude-opus-5-5', 'Opus 5.5', 'claude-opus-5-5', { fast: true }),
  model('claude-fable-5-2', 'Fable 5.2', 'claude-fable-5-2', { fast: true }),
  model('sonnet', 'Sonnet 5.6', 'claude-sonnet-5-6'),
  model('claude-sonnet-5-5', 'Sonnet 5.5'),
  model('haiku', 'Haiku 5.5', 'claude-haiku-5-5'),
  model('claude-fable-5-1', 'Fable 5.1'),
  model('claude-sonnet-5', 'Sonnet 5'),
];
// Codex: a model dropped, and every id renamed by a change of sign-in (its adapter says what each stands for).
const CODEX_PLAIN = [model('', 'Default', 'gpt-6.2-sol'), model('gpt-6.2-sol', 'GPT-6.2-Sol'), model('gpt-6.2-astra', 'GPT-6.2-Astra'), model('gpt-6-luna', 'GPT-6-Luna')];
const CODEX_CLOUD = [model('', 'Default', 'gpt-6.2-sol'), model('openai.gpt-6.2-sol', 'GPT-6.2-Sol', 'gpt-6.2-sol'), model('openai.gpt-6.2-astra', 'GPT-6.2-Astra', 'gpt-6.2-astra')];
const OPENCODE_BEFORE = [{ id: '', label: 'Default' }, model('groq/kimi-k2', 'Kimi K2'), model('openrouter/kimi-k2', 'Kimi K2'), model('groq/gpt-oss-120b', 'GPT OSS 120B')];
const OPENCODE_AFTER = [{ id: '', label: 'Default' }, model('openrouter/kimi-k2', 'Kimi K2'), model('groq/gpt-oss-120b', 'GPT OSS 120B')];

/** The list as Kestrel holds it after the agent listed `before`, was updated, and listed `after`. */
const updated = (before: readonly ModelOption[], after: readonly ModelOption[]) => withFormer(after, rememberModels(rememberModels([], before), after));

const ticks = (models: readonly ModelOption[], id: string) =>
  modelMenu(models, { model: id }).flatMap((i) => [i, ...(i.id === 'more-models' ? i.children! : [])]).filter((i) => i.id.startsWith('model:') && i.checked);

describe('a session saved as `fable` once Claude Code lists only `claude-fable-5-2`', () => {
  const models = updated(CLAUDE_2_1_322, CLAUDE_2_1_354);

  it('is called Fable 5.2, ticks that one row, and keeps its effort and fast mode', () => {
    expect(modelLabel(models, 'fable', true)).toBe('Fable 5.2');
    expect(ticks(models, 'fable').map((i) => [i.id, i.label])).toEqual([['model:claude-fable-5-2', 'Fable 5.2']]);
    expect(fitToModel(models, { model: 'fable', effort: 'high', fast: true })).toEqual({ model: 'fable', effort: 'high', fast: true });
    expect(modelMenu(models, { model: 'fable' }).find((i) => i.id === 'effort')?.children).toHaveLength(ALL.length + 1);
    expect(notOfferedText(models, true, 'fable', 'Claude')).toBeNull();
  });

  it('is started on the row it ticks, and picking that row changes nothing', () => {
    expect(modelToSend(models, 'fable')).toBe('claude-fable-5-2');
    const saved = { model: 'fable', effort: 'high' };
    expect(pickFromMenu(models, saved, 'model:claude-fable-5-2')).toBe(saved);
    expect(pickFromMenu(models, saved, 'model:opus').model).toBe('opus');
  });

  it('stays Fable 5.2 when a newer Fable is listed, and when 5.2 itself goes', () => {
    const newer = [...CLAUDE_2_1_354, model('claude-fable-5-3', 'Fable 5.3')];
    const known = rememberModels(rememberModels([], CLAUDE_2_1_322), CLAUDE_2_1_354);
    expect(modelLabel(withFormer(newer, rememberModels(known, newer)), 'fable', true)).toBe('Fable 5.2');
    const without = withFormer(newer.filter((m) => m.id !== 'claude-fable-5-2'), known);
    expect(modelLabel(without, 'fable', true)).toBe('Fable 5.2');
    expect(rowIdFor(without, 'fable')).toBeUndefined();
    expect(modelToSend(without, 'fable')).toBe('fable');
  });
});

describe('every id of one list, under the other', () => {
  for (const [name, before, after, gone] of [
    ['Claude, updated', CLAUDE_2_1_322, CLAUDE_2_1_354, []],
    ['Claude, back again', CLAUDE_2_1_354, CLAUDE_2_1_322, []],
    ['Codex, another sign-in', CODEX_PLAIN, CODEX_CLOUD, ['gpt-6-luna']],
    ['Codex, back again', CODEX_CLOUD, CODEX_PLAIN, []],
    ['OpenCode, a model dropped', OPENCODE_BEFORE, OPENCODE_AFTER, ['groq/kimi-k2']],
    ['OpenCode, a model added', OPENCODE_AFTER, OPENCODE_BEFORE, []],
  ] as const) {
    it(`${name}: has a proper name, and one ticked row unless the model is gone`, () => {
      const models = updated(before, after);
      const names = new Set([...before, ...after].map((m) => m.label));
      for (const { id } of before) {
        expect(names, id).toContain(modelLabel(models, id, true));
        const missing = (gone as readonly string[]).includes(id);
        expect(ticks(models, id), id).toHaveLength(missing ? 0 : 1);
        expect(modelNotListed(models, true, id), id).toBe(missing);
        if (!missing) expect(offeredModels(models).map((m) => m.id), id).toContain(modelToSend(models, id));
      }
    });
  }

  it('never takes the same name at another provider for the same model', () => {
    const models = updated(OPENCODE_BEFORE, OPENCODE_AFTER);
    expect(modelToSend(models, 'groq/kimi-k2')).toBe('groq/kimi-k2');
    expect(notOfferedText(models, true, 'groq/kimi-k2', 'OpenCode')).toContain('OpenCode no longer offers Kimi K2.');
  });
});

describe('a saved id is never shown as a name', () => {
  const lists = [[], [{ id: '', label: 'Default' }], CLAUDE_2_1_354, updated(CLAUDE_2_1_322, CLAUDE_2_1_354), updated(CODEX_PLAIN, CODEX_CLOUD), updated(OPENCODE_BEFORE, OPENCODE_AFTER), withFormer(CLAUDE_2_1_354, [{ id: 'bare', label: 'bare' }])];
  const ids = ['fable', 'bare', 'gone-1', ...[...CLAUDE_2_1_322, ...CODEX_PLAIN, ...OPENCODE_BEFORE].map((m) => m.id).filter(Boolean)];

  it('in any label, notice or menu row, whatever the list', () => {
    for (const models of lists) {
      for (const id of ids) {
        for (const answered of [true, false]) {
          expect(modelLabel(models, id, answered), id).not.toBe(id);
          expect(notOfferedText(models, answered, id, 'Claude') ?? '', id).not.toContain(id);
        }
        expect(modelMenu(models, { model: id }).map((i) => i.label), id).not.toContain(id);
      }
    }
  });

  it('says it is no longer offered once the agent answered, and something neutral before', () => {
    expect(modelLabel(CLAUDE_2_1_354, 'gone-1', true)).toBe(UNNAMED_MODEL);
    expect(modelLabel([{ id: '', label: 'Default' }], 'gone-1', false)).toBe(UNREAD_MODEL);
    expect(knownName(CLAUDE_2_1_354, 'gone-1')).toBeUndefined();
    expect(notOfferedText(CLAUDE_2_1_354, true, 'gone-1', 'Claude')).toMatch(/^Claude no longer offers this model\./);
  });

  it('and a former id is never a row that can be picked', () => {
    for (const models of lists) expect(menuRows(models).some((r) => r.option.former)).toBe(false);
  });
});

describe('what is remembered', () => {
  it('takes the adapter\'s word only for an id never listed, and keeps it', () => {
    const first = rememberModels([], CLAUDE_2_1_354, [model('fable', 'Fable 5.2', 'claude-fable-5-2')]);
    expect(first.find((m) => m.id === 'fable')?.resolves).toBe('claude-fable-5-2');
    const later = rememberModels(first, CLAUDE_2_1_354, [model('fable', 'Fable 5.3', 'claude-fable-5-3')]);
    expect(later.find((m) => m.id === 'fable')?.resolves).toBe('claude-fable-5-2');
    // Listed again: the list is right about it.
    expect(rememberModels(later, [model('fable', 'Fable 6', 'claude-fable-6')]).find((m) => m.id === 'fable')?.label).toBe('Fable 6');
  });

  it('survives being stored, drops what is malformed, and is bounded', () => {
    const kept = rememberModels([], CLAUDE_2_1_322);
    expect(asRememberedModels(JSON.parse(JSON.stringify(kept)))).toEqual(kept);
    expect(asRememberedModels([{ id: 'a' }, null, { id: 'b', label: 'B', efforts: [1, 'low'], fast: 'yes' }])).toEqual([{ id: 'b', label: 'B', efforts: ['low'] }]);
    expect(asRememberedModels('nope')).toEqual([]);
    const many = Array.from({ length: MAX_REMEMBERED_MODELS + 5 }, (_, i) => model(`old-${i}`, `Old ${i}`));
    const next = rememberModels(many, CLAUDE_2_1_354);
    expect(next).toHaveLength(MAX_REMEMBERED_MODELS);
    expect(next[0]!.id).toBe('opus');
  });
});
