import { describe, expect, it } from 'vitest';
import { LOAD_ROUTING_PUSH_NOTICE, sanitizeLoadRouting } from './load-routing.ts';

describe('load-based routing prefs', () => {
  it('is off unless it was turned on', () => {
    for (const value of [null, undefined, {}, { on: 'true' }, { on: 1 }, 'on']) expect(sanitizeLoadRouting(value)).toEqual({ on: false });
    expect(sanitizeLoadRouting({ on: true, other: 1 })).toEqual({ on: true });
  });
  it('says that changes are pushed and that nothing is asked first', () => {
    expect(LOAD_ROUTING_PUSH_NOTICE).toMatch(/commits/);
    expect(LOAD_ROUTING_PUSH_NOTICE).toMatch(/pushes its branch to origin/);
    expect(LOAD_ROUTING_PUSH_NOTICE).toMatch(/not asked/);
  });
});
