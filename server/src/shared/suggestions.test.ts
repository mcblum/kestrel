import { describe, expect, test } from 'vitest';
import { choicesOfButton, tickedChoices, type SuggestionButton, type SuggestionToggle } from '@kestrel/agent-contract/shared/suggestions';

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

describe('a button that answers with another button’s choices', () => {
  test('uses its own group, else the group of the button its choicesOf names, else none', () => {
    const group: SuggestionToggle[] = [{ id: 'autopilot', label: 'Then hand it to Autopilot', checked: false }];
    const buttons: SuggestionButton[] = [
      { id: 'start', label: 'Start review', primary: true, toggles: group },
      { id: 'always', label: 'Always start reviews', menuOf: 'start', choicesOf: 'start' },
      { id: 'skip', label: 'Not now' },
      { id: 'lost', label: 'Lost', choicesOf: 'gone' },
    ];
    expect(choicesOfButton(buttons, buttons[0]!)).toBe(group);
    expect(choicesOfButton(buttons, buttons[1]!)).toBe(group);
    expect(choicesOfButton(buttons, buttons[2]!)).toBeUndefined();
    expect(choicesOfButton(buttons, buttons[3]!)).toBeUndefined();
  });
});
