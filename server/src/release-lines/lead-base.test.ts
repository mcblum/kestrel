// The base a run's request opens against is the one its own lead was cut from (review round 2, finding 14).
import { describe, expect, it } from 'vitest';
import { keptBaseFor } from './lead-base.ts';

describe('keptBaseFor', () => {
  it('answers the kept branch only for the run that cut the lead', () => {
    const kept = { run: 'run-1', branch: 'release/1.0' };
    expect(keptBaseFor(kept, 'run-1')).toBe('release/1.0');
    // A later run on the same session, asking for develop, resolves its own base instead.
    expect(keptBaseFor(kept, 'run-2')).toBeUndefined();
  });

  it('ignores a value kept before it was keyed by run, or none', () => {
    expect(keptBaseFor('release/1.0', 'run-1')).toBeUndefined();
    expect(keptBaseFor(undefined, 'run-1')).toBeUndefined();
  });
});
