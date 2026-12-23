import { describe, expect, it } from 'vitest';
import { asMachineLoad, isLive, LIVE_BEATS } from './machine-load.ts';

const GOOD = { v: 1, cpu: 0.25, cores: 8, load1: 2.5, memTotal: 16e9, memAvailable: 4e9 };

describe('asMachineLoad', () => {
  it('takes a well-formed status, and only its known fields', () => {
    expect(asMachineLoad({ ...GOOD, extra: 'x' })).toEqual(GOOD);
    expect(asMachineLoad({ ...GOOD, load1: null })).toEqual({ ...GOOD, load1: null });
  });

  it.each([
    ['another version', { ...GOOD, v: 2 }],
    ['cpu above 1', { ...GOOD, cpu: 1.01 }],
    ['negative cpu', { ...GOOD, cpu: -0.1 }],
    ['cpu not a number', { ...GOOD, cpu: '0.5' }],
    ['no cores', { ...GOOD, cores: 0 }],
    ['fractional cores', { ...GOOD, cores: 1.5 }],
    ['too many cores', { ...GOOD, cores: 5000 }],
    ['negative load', { ...GOOD, load1: -1 }],
    ['infinite load', { ...GOOD, load1: Infinity }],
    ['missing load1', { v: 1, cpu: 0, cores: 1, memTotal: 1, memAvailable: 0 }],
    ['no memory', { ...GOOD, memTotal: 0 }],
    ['more available than total', { ...GOOD, memAvailable: 17e9 }],
    ['negative available', { ...GOOD, memAvailable: -1 }],
    ['fractional bytes', { ...GOOD, memTotal: 1.5 }],
    ['an array', [GOOD]],
    ['null', null],
    ['a string', 'load'],
  ])('drops %s', (_why, value) => {
    expect(asMachineLoad(value)).toBeNull();
  });
});

describe('isLive', () => {
  it(`counts a status as live for ${LIVE_BEATS} beats`, () => {
    expect(isLive(0, 2.5 * 15_000, 15_000)).toBe(true);
    expect(isLive(0, 2.5 * 15_000 + 1, 15_000)).toBe(false);
  });
});
