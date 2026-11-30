import { describe, expect, test } from 'vitest';
import { tickedChoices, type SuggestionToggle } from './suggestions.ts';

describe('a button’s group of choices', () => {
  const choices: (SuggestionToggle & { on: boolean })[] = [
    { id: 'autopilot', label: 'Then hand it to Autopilot', checked: false, on: false },
    { id: 'merge', label: 'Merge it when it is green', checked: true, under: 'autopilot', on: true },
  ];

  test('a choice under another is sent only with it', () => {
    expect(tickedChoices(choices, (c) => c.on)).toEqual([]);
    expect(tickedChoices(choices.map((c) => ({ ...c, on: true })), (c) => c.on)).toEqual(['autopilot', 'merge']);
    expect(tickedChoices([{ ...choices[0]!, on: true }, { ...choices[1]!, on: false }], (c) => c.on)).toEqual(['autopilot']);
  });
});
