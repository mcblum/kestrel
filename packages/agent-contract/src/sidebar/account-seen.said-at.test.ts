import { describe, expect, it } from 'vitest';
import { asSeenRecord, asSeenSessionRecord, saidAtOf, seenRecordOf, seenSessionRecordOf, withSaidAt } from './account-seen.ts';

const MINI = { id: 'mini', name: 'Mac mini' };

describe('the number a record of what was seen was said by', () => {
  it('is noted once, outlives JSON, and changes nothing a reader takes', () => {
    const whole = seenRecordOf(MINI, { s1: [1, 2] });
    const one = seenSessionRecordOf(MINI, 's1', { s1: [1, 2] });
    for (const record of [whole, one]) {
      const noted: unknown = JSON.parse(JSON.stringify(withSaidAt(record, 7)));
      expect(saidAtOf(record)).toBeNull();
      expect(saidAtOf(noted)).toBe(7);
      expect(withSaidAt(noted, 9)).toBeNull();
      expect(asSeenRecord(noted)).toEqual(asSeenRecord(record));
      expect(asSeenSessionRecord(noted)).toEqual(asSeenSessionRecord(record));
    }
  });

  it('is noted on no other record, and one that is no number is none', () => {
    expect(withSaidAt({ kind: 'offers' }, 7)).toBeNull();
    expect(withSaidAt(null, 7)).toBeNull();
    expect(saidAtOf({ at: '7' })).toBeNull();
    expect(saidAtOf({ at: -1 })).toBeNull();
  });

  it('never makes a record longer, whatever its computer is called and however large the number', () => {
    for (const name of ['', 'M', 'Mac mini', 'Büro 🖥️']) for (const seq of [1, 987_654_321, 9_999_999_999]) {
      for (const record of [seenRecordOf({ id: 'mini', name }, { s1: [1, 2] }, true), seenSessionRecordOf({ id: 'mini', name }, 's1', { s1: [1, 2] })]) {
        const noted = withSaidAt(record, seq);
        expect(saidAtOf(noted)).toBe(seq);
        expect(Buffer.byteLength(JSON.stringify(noted))).toBeLessThanOrEqual(Buffer.byteLength(JSON.stringify(record)));
      }
    }
  });

  it('leaves a record as it was when there is no room for the number', () => {
    expect(withSaidAt({ kind: 'seen', machine: { id: 'mini' }, marks: {} }, 7)).toBeNull();
  });
});
