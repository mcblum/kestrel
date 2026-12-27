import { describe, expect, it, vi } from 'vitest';
import { KEY_SHAPES, keyShapeIn } from '../connect/setup-record.ts';
import { deepFrozen, memoByText } from './text-memo.ts';

describe('what a text says, remembered by the text', () => {
  it('is worked out once per text, and again for one that changed by a character', () => {
    const make = vi.fn((text: string) => ({ length: text.length }));
    const read = memoByText(make, { chars: 1000 });
    const first = read('abc');
    expect(read(['a', 'bc'].join(''))).toBe(first);
    expect(read('abd')).not.toBe(first);
    expect(make).toHaveBeenCalledTimes(2);
  });

  it('remembers an answer of nothing too', () => {
    const make = vi.fn((): null => null);
    const read = memoByText(make, { chars: 1000 });
    read('abc');
    read('abc');
    expect(make).toHaveBeenCalledTimes(1);
  });

  it('is bounded, and lets go of what was asked for longest ago first', () => {
    const make = vi.fn((text: string) => text.length);
    const read = memoByText(make, { chars: 10 });
    for (let i = 0; i < 50; i++) {
      read('always');
      read(`text${i}`);
    }
    expect(make.mock.calls.filter(([t]) => t === 'always')).toHaveLength(1);
    read('text0');
    expect(make.mock.calls.filter(([t]) => t === 'text0')).toHaveLength(2);
  });

  it('never holds a text larger than all it may hold, nor lets go of others for one', () => {
    const make = vi.fn((text: string) => text.length);
    const read = memoByText(make, { chars: 10 });
    read('small');
    for (let i = 0; i < 3; i++) read('far too long to be held');
    read('small');
    expect(make.mock.calls.map(([t]) => t)).toEqual(['small', ...Array(3).fill('far too long to be held')]);
  });

  it('is frozen through and through', () => {
    const value = deepFrozen({ a: [{ b: 1 }] });
    expect(() => { value.a[0]!.b = 2; }).toThrow(TypeError);
  });
});

describe('the look for a key', () => {
  const long = (text: string) => `${'Some words. '.repeat(40)}${text}`;
  const TOKEN = `ghp_${'a1B2c3D4e5'.repeat(3)}`;

  it('is made of every text: one that gained a key is found though the one before was clean', () => {
    expect(keyShapeIn(long('the token'))).toBeNull();
    expect(keyShapeIn(long('the token'))).toBeNull();
    expect(keyShapeIn(long(`the token ${TOKEN}`))).toBe('a GitHub token');
    expect(keyShapeIn(long(`the token ${TOKEN}`))).toBe('a GitHub token');
    expect(keyShapeIn(long('the token'))).toBeNull();
  });

  it('looks past a placeholder at the matches after it, in short and long texts, any number of times', () => {
    for (const wrap of [(t: string) => t, long]) for (let i = 0; i < 3; i++) {
      expect(keyShapeIn(wrap(`ghp_${'x'.repeat(30)}`))).toBeNull();
      expect(keyShapeIn(wrap(`ghp_${'x'.repeat(30)} and ${TOKEN}`))).toBe('a GitHub token');
      expect(keyShapeIn(wrap('password: hunter2hunter2'))).toBe('a secret given a value');
    }
    // The shapes keep no place between texts (`g`, `y`), which the quick look relies on.
    expect(KEY_SHAPES.filter(({ pattern }) => pattern.global || pattern.sticky)).toEqual([]);
  });
});
