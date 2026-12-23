import { describe, expect, it } from 'vitest';
import { modelLabel, modelToSend, rowIdFor, withFormer } from '@kestrel/agent-contract';
import { formerOptions, noneOffered, toOptions } from './models.ts';

const entry = (id: string, displayName: string, more: object = {}) => ({ id, displayName, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }], ...more });
const held = (data: unknown) => withFormer(toOptions(data), formerOptions(data));

describe('ids Codex does not list', () => {
  it('are the listed model under the name another sign-in gives it, both ways', () => {
    const cloud = held([entry('openai.gpt-6.2-sol', 'GPT-6.2-Sol', { isDefault: true })]);
    expect([modelLabel(cloud, 'gpt-6.2-sol', true), rowIdFor(cloud, 'gpt-6.2-sol'), modelToSend(cloud, 'gpt-6.2-sol')]).toEqual(['GPT-6.2-Sol', 'openai.gpt-6.2-sol', 'openai.gpt-6.2-sol']);
    const plain = held([entry('gpt-6.2-sol', 'GPT-6.2-Sol', { isDefault: true })]);
    expect([modelLabel(plain, 'openai.gpt-6.2-sol', true), rowIdFor(plain, 'openai.gpt-6.2-sol'), modelToSend(plain, 'openai.gpt-6.2-sol')]).toEqual(['GPT-6.2-Sol', 'gpt-6.2-sol', 'gpt-6.2-sol']);
  });

  it('keep the name of a model Codex hides, which is not offered and is asked for as saved', () => {
    const models = held([entry('gpt-6.2-sol', 'GPT-6.2-Sol'), entry('gpt-5-luna', 'GPT-5-Luna', { hidden: true, upgrade: 'gpt-6.2-sol' })]);
    expect(modelLabel(models, 'gpt-5-luna', true)).toBe('GPT-5-Luna');
    expect(rowIdFor(models, 'gpt-5-luna')).toBeUndefined();
    expect(modelToSend(models, 'gpt-5-luna')).toBe('gpt-5-luna');
  });
});

it('tells a report that hides every model from an empty one', () => {
  expect(noneOffered([entry('gpt-5-luna', 'GPT-5-Luna', { hidden: true })])).toBe(true);
  expect(noneOffered([entry('gpt-6.2-sol', 'GPT-6.2-Sol')])).toBe(false);
  expect(noneOffered([])).toBe(false);
  expect(noneOffered(null)).toBe(false);
});
