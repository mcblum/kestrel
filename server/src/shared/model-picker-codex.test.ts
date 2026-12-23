import { describe, expect, it } from 'vitest';
import { toOptions } from '@kestrel/provider-codex/adapter/models';
import type { ModelOption } from '@kestrel/agent-contract';
import { shownModelMenu } from '@kestrel/settings';

// The model menu over the Codex adapter's own catalogue mapping. It stays with the server because a domain
// library's tests may not import a provider.

// Codex as listed with a configured GPT-6-Astra while a newer Astra exists.
const codex: ModelOption[] = [
  { id: '', label: 'Default', resolves: 'gpt-6-astra' },
  { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', resolves: 'gpt-6.2-sol' },
  { id: 'gpt-6.2-astra', label: 'GPT-6.2-Astra', resolves: 'gpt-6.2-astra' },
  { id: 'gpt-6-astra', label: 'GPT-6-Astra', resolves: 'gpt-6-astra' },
  { id: 'gpt-6-sol', label: 'GPT-6-Sol', resolves: 'gpt-6-sol' },
];

describe('the model menu as drawn from the Codex catalogue', () => {
  it.each([
    ['gpt-6.3-astra', 'GPT-6.3-Astra'],
    ['openai.gpt-6.4-astra', 'GPT-6.4-Astra'],
  ])('lists the Codex catalogue default %s first with an older Astra configured', (id, displayName) => {
    const catalogue = codex.slice(1).map((m) => ({ id: m.id, displayName: m.label }));
    if (id !== 'gpt-6.3-astra') catalogue.push({ id: 'gpt-6.3-astra', displayName: 'GPT-6.3-Astra' });
    const options = toOptions([...catalogue, { id, displayName, isDefault: true }], 'gpt-6-astra');
    const items = shownModelMenu(options, { model: '' });
    expect(items.filter((i) => i.id.startsWith('model:')).map((i) => [i.id, i.shortcut, i.checked])).toEqual([
      [`model:${id}`, '1', false],
      ['model:gpt-6.2-sol', '2', false],
      ['model:gpt-6-astra', '3', true],
    ]);
    const olderModels = items.find((i) => i.id === 'more-models')?.children?.map((c) => c.id);
    expect(olderModels).toContain('model:gpt-6.2-astra');
    if (id !== 'gpt-6.3-astra') expect(olderModels).toContain('model:gpt-6.3-astra');
  });
});
