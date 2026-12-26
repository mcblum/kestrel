import { describe, expect, it } from 'vitest';
import { blankedText, blankedValues, type ValueKeeping } from './mcp-blank.ts';

const OWN = { key: 'TOKEN', secret: true }, OWN_TEXT = { key: 'TOKEN', secret: true, plain: true as const };
const VAULT = { key: 'TOKEN', secret: true, vaultId: 'v1' }, TEXT = { key: 'TOKEN', secret: false, value: 'eu' }, BLANK = { key: 'TOKEN', secret: false, value: '' };
const keeping = (over: Partial<ValueKeeping> = {}): ValueKeeping => ({ me: 'a', computers: ['a', 'b'], header: false, has: () => true, given: () => false, emptied: () => false, ...over });
const blanked = (before: object, next: object, over?: Partial<ValueKeeping>) => blankedValues([before as never], [next as never], keeping(over));

describe('a save that would put nothing in the place of a value', () => {
  it('is found when a value goes to shared text that is blank, and says which computers have one', () => {
    expect(blanked(OWN, BLANK)).toEqual([{ key: 'TOKEN', computers: ['a', 'b'] }]);
    expect(blanked(OWN, BLANK, { has: (_k, c) => c === 'b' })).toEqual([{ key: 'TOKEN', computers: ['b'] }]);
    expect(blanked(VAULT, BLANK)).toEqual([{ key: 'TOKEN', computers: [] }]);
    expect(blanked(OWN, TEXT)).toEqual([]);
  });

  it('is found the other way round, for each computer that is given none', () => {
    for (const before of [TEXT, VAULT]) for (const next of [OWN, OWN_TEXT]) {
      expect(blanked(before, next)).toEqual([{ key: 'TOKEN', computers: ['a', 'b'] }]);
      expect(blanked(before, next, { given: (_k, c) => c === 'a' })).toEqual([{ key: 'TOKEN', computers: ['b'] }]);
      expect(blanked(before, next, { given: () => true })).toEqual([]);
      // It runs nowhere, so nobody would keep it.
      expect(blanked(before, next, { computers: [] })).toEqual([{ key: 'TOKEN', computers: [] }]);
    }
    expect(blanked(OWN, OWN_TEXT)).toHaveLength(1);
    expect(blanked(OWN_TEXT, OWN, { has: () => false })).toEqual([]);
  });

  it('is found for a template with nothing in it, and not for one that has its text', () => {
    const template = { key: 'TOKEN', secret: true, vaultTemplate: true as const };
    expect(blanked(TEXT, template)).toHaveLength(1);
    expect(blanked(TEXT, { ...template, template: { account: 'x', text: '{{vault.A}}' } })).toEqual([]);
    expect(blanked(template, template)).toEqual([]);
  });

  it('leaves what a person does on purpose alone: text cleared in place, one emptied or taken out, one that had nothing', () => {
    expect(blanked(TEXT, BLANK)).toEqual([]);
    expect(blanked(OWN, BLANK, { emptied: () => true })).toEqual([]);
    expect(blankedValues([OWN], [], keeping())).toEqual([]);
    expect(blanked(BLANK, OWN)).toEqual([]);
    expect(blanked(OWN, BLANK, { has: () => false })).toEqual([]);
    expect(blanked(OWN, OWN)).toEqual([]);
  });

  it('knows a header by its name whatever its case, and a variable only as it is written', () => {
    expect(blanked({ ...VAULT, key: 'X-Key' }, { ...BLANK, key: 'x-key' }, { header: true })).toHaveLength(1);
    expect(blanked({ ...VAULT, key: 'Token' }, BLANK)).toEqual([]);
  });

  it('says what to do, with the computers by name', () => {
    const name = (id: string) => ({ a: 'Laptop', b: 'Studio' })[id] ?? 'a computer';
    expect(blankedText({ key: 'TOKEN', computers: ['a', 'b'] }, name)).toBe('Saving would leave TOKEN with no value on Laptop and Studio. Enter one for Laptop and Studio, or keep TOKEN as it was. To take it out, remove TOKEN.');
    expect(blankedText({ key: 'TOKEN', computers: [] }, name)).toBe('Saving would leave TOKEN with no value. Enter one, or keep TOKEN as it was. To take it out, remove TOKEN.');
  });
});
