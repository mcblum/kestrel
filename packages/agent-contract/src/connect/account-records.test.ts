import { describe, expect, it } from 'vitest';
import { isRecordAsSaid } from './account-records.ts';

const tag = (label: string): string => `tag:${label}`;
const members = new Set(['mini', 'laptop']);

describe('whether a record is what it says', () => {
  it('takes one under the id its own label makes, about a computer of the keyring', () => {
    expect(isRecordAsSaid('tag:seen|mini', { machine: 'mini', label: 'seen|mini' }, tag, members)).toBe(true);
  });

  it('refuses one under another id, about a computer outside the keyring, or about none', () => {
    expect(isRecordAsSaid('tag:seen|laptop', { machine: 'mini', label: 'seen|mini' }, tag, members)).toBe(false);
    expect(isRecordAsSaid('tag:seen|gone', { machine: 'gone', label: 'seen|gone' }, tag, members)).toBe(false);
    expect(isRecordAsSaid('tag:seen|', { machine: '', label: 'seen|' }, tag, new Set(['']))).toBe(false);
  });
});
