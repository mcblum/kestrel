import { describe, expect, it } from 'vitest';
import { modelLabel, modelToSend, rowIdFor, withFormer } from '@kestrel/agent-contract';
import { formerAliases, toOptions } from './models.ts';

const sdk = (value: string, displayName: string, resolvedModel = value) => ({ value, displayName, resolvedModel });
// Claude Code 2.1.354, first read by an install that remembers nothing of the list before it.
const LISTED = toOptions([
  sdk('default', 'Default', 'claude-opus-5-6'), sdk('opus', 'Opus 5.6', 'claude-opus-5-6'), sdk('claude-opus-5-5', 'Opus 5.5'),
  sdk('claude-fable-5-1', 'Fable 5.1'), sdk('claude-fable-5-2', 'Fable 5.2'),
  sdk('sonnet', 'Sonnet 5.6', 'claude-sonnet-5-6'), sdk('haiku', 'Haiku 5.5', 'claude-haiku-5-5'),
]);

describe('line aliases Claude does not list', () => {
  it('stand for the newest listed of their line, so `fable` saved by an older Kestrel is Fable 5.2', () => {
    const former = formerAliases(LISTED);
    expect(former.map((m) => [m.id, m.label, m.resolves])).toEqual([['fable', 'Fable 5.2', 'claude-fable-5-2']]);
    const models = withFormer(LISTED, former);
    expect(modelLabel(models, 'fable', true)).toBe('Fable 5.2');
    expect(rowIdFor(models, 'fable')).toBe('claude-fable-5-2');
    expect(modelToSend(models, 'fable')).toBe('claude-fable-5-2');
  });

  it('are read from the list, whatever the line is called, a cloud provider\'s ids included', () => {
    const made = toOptions([sdk('us.anthropic.claude-heron-7-20270101-v1:0', 'Heron 7'), sdk('us.anthropic.claude-heron-7-1-20270301-v1:0', 'Heron 7.1')]);
    expect(formerAliases(made).map((m) => [m.id, m.label])).toEqual([['heron', 'Heron 7.1']]);
  });
});
