import { expect, it } from 'vitest';
import { modelLabel, rowIdFor, withFormer } from '@kestrel/agent-contract';
import { formerOptions, noneOffered, toOptions } from './models.ts';

it('keeps the name of a connected provider\'s model that OpenCode marks deprecated, without offering it', () => {
  const listed = { connected: ['groq'], all: [
    { id: 'groq', name: 'Groq', models: { a: { id: 'kimi-k2', name: 'Kimi K2', status: 'deprecated' }, b: { id: 'gpt-oss-120b', name: 'GPT OSS 120B' } } },
    { id: 'other', name: 'Other', models: { c: { id: 'c', name: 'C' } } },
  ] };
  const models = withFormer(toOptions(listed), formerOptions(listed));
  expect(models.map((m) => [m.id, m.former === true])).toEqual([['', false], ['groq/gpt-oss-120b', false], ['groq/kimi-k2', true]]);
  expect(modelLabel(models, 'groq/kimi-k2', true)).toBe('Kimi K2');
  expect(rowIdFor(models, 'groq/kimi-k2')).toBeUndefined();
});

it('tells a catalogue whose last model was withdrawn from a listing that says nothing', () => {
  const groq = (models: object) => ({ connected: ['groq'], all: [{ id: 'groq', name: 'Groq', models }] });
  expect(noneOffered(groq({ a: { id: 'kimi-k2', name: 'Kimi K2', status: 'deprecated' } }))).toBe(true);
  expect(noneOffered(groq({}))).toBe(true);
  expect(noneOffered(groq({ a: { id: 'kimi-k2', name: 'Kimi K2' } }))).toBe(false);
  for (const nothing of [null, {}, { connected: ['groq'], all: [] }, { connected: [], all: [{ id: 'groq', models: {} }] }]) expect(noneOffered(nothing)).toBe(false);
});
