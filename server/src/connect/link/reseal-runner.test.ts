// When a re-seal runs, and when what it left is tried again (reseal-runner.ts).
import { describe, expect, it, vi } from 'vitest';
import { manualTimers } from '../../background/runner.ts';
import type { ResealOutcome } from './reseal.ts';
import { RESEAL_RETRY_MAX_MS, RESEAL_RETRY_MS, ResealRunner } from './reseal-runner.ts';

function runner(outcome: () => ResealOutcome) {
  const timers = manualTimers();
  const state = { up: true, passes: 0, syncs: 0 };
  const it = new ResealRunner({
    up: () => state.up, sync: async () => void state.syncs++, registry: null, timers,
    reseal: async () => { state.passes++; return outcome(); },
  });
  const passed = async (ms: number) => {
    timers.advance(ms);
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { it, state, timers, passed };
}
const NONE: ResealOutcome = { resealed: 0, left: 'none' };
const SOME: ResealOutcome = { resealed: 3, left: 'some' };

describe('the re-seal runner', () => {
  it('runs once when nothing is left', async () => {
    const r = runner(() => NONE);
    await r.it.run();
    expect(r.state).toMatchObject({ passes: 1, syncs: 0 });
    expect(r.timers.pending()).toBe(0);
  });

  it('tries what was left again, reading the key first, at growing intervals, until it is done', async () => {
    let outcome = SOME;
    const r = runner(() => outcome);
    await r.it.run();
    await r.passed(RESEAL_RETRY_MS - 1);
    expect(r.state.passes).toBe(1);
    await r.passed(1);
    expect(r.state).toMatchObject({ passes: 2, syncs: 1 });
    await r.passed(RESEAL_RETRY_MS);
    expect(r.state.passes).toBe(2);
    outcome = NONE;
    await r.passed(RESEAL_RETRY_MS);
    expect(r.state.passes).toBe(3);
    expect(r.timers.pending()).toBe(0);
    // Left again after it was done: from the first interval.
    outcome = SOME;
    await r.it.run();
    await r.passed(RESEAL_RETRY_MS);
    expect(r.state.passes).toBe(5);
  });

  it('never waits longer than the longest interval', async () => {
    const r = runner(() => SOME);
    await r.it.run();
    for (let i = 0; i < 12; i++) await r.passed(RESEAL_RETRY_MAX_MS);
    expect(r.state.passes).toBe(13);
  });

  it('tries again after the service failed with the link up, and waits for the next link when it went down', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const r = runner(() => { throw new Error('fetch failed'); });
    await r.it.run();
    expect(r.timers.pending()).toBe(1);
    expect(said).toHaveBeenCalledWith(expect.stringContaining('fetch failed'));
    r.state.up = false;
    await r.passed(RESEAL_RETRY_MS);
    expect(r.state.passes).toBe(1);
    expect(r.timers.pending()).toBe(0);
    said.mockRestore();
  });

  it('does nothing more once closed', async () => {
    const r = runner(() => SOME);
    await r.it.run();
    await r.it.close();
    expect(r.timers.pending()).toBe(0);
    await r.it.run();
    expect(r.state.passes).toBe(1);
  });
});
