// The background runner (runner.ts) and the server's registry (registry.ts): one pass at a time, one more after it
// when asked meanwhile, debounces where the earlier time wins, settled() that waits out a debounce too, errors said
// and never thrown, close, and quiesce across runners that set each other going.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Inflight } from './inflight.ts';
import { Background, quiesceAll } from './registry.ts';
import { manualTimers, Runner, type PassContext, PROMPT_MS } from './runner.ts';

/** A pass a test lets finish when it chooses. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Runner', () => {
  it('runs one pass at a time, and one more after it for every request made meanwhile, merged', async () => {
    const seen: boolean[] = [];
    const first = gate();
    const runner = new Runner<boolean>({
      name: 't',
      failure: 'failed',
      registry: null,
      merge: (a, b) => a || b,
      pass: async (read) => {
        seen.push(read);
        if (seen.length === 1) await first.opened;
      },
    });
    const one = runner.run(false);
    const two = runner.run(true);
    const three = runner.run(false);
    expect(runner.running).toBe(true);
    first.open();
    await Promise.all([one, two, three]);
    expect(seen).toEqual([false, true]);
    expect(runner.busy()).toBe(false);
  });

  it('resolves a request made during a pass only when the pass that answers it has ended', async () => {
    const order: string[] = [];
    const first = gate();
    let count = 0;
    const runner = new Runner({
      name: 't',
      failure: 'failed',
      registry: null,
      pass: async () => {
        const n = ++count;
        if (n === 1) await first.opened;
        order.push(`pass ${n}`);
      },
    });
    void runner.run();
    const queued = runner.run().then(() => order.push('queued answered'));
    first.open();
    await queued;
    expect(order).toEqual(['pass 1', 'pass 2', 'queued answered']);
  });

  it('joins the pass under way when it already covers the request', async () => {
    const first = gate();
    let count = 0;
    const runner = new Runner<string>({
      name: 't',
      failure: 'failed',
      registry: null,
      covers: (running, asked) => running === asked,
      pass: async () => {
        count++;
        await first.opened;
      },
    });
    void runner.run('a');
    void runner.run('a');
    expect(runner.busy()).toBe(true);
    first.open();
    await runner.settled();
    expect(count).toBe(1);
  });

  it('logs a failed pass with its words and goes on; run never rejects', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let count = 0;
    const runner = new Runner({
      name: 't',
      failure: 'could not do the thing',
      registry: null,
      pass: async () => {
        count++;
        if (count === 1) throw new Error('boom');
      },
    });
    await expect(runner.run()).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith('[kestrel] could not do the thing: boom');
    await runner.run();
    expect(count).toBe(2);
  });

  it('hands a failure to onError, and a pass that throws before its first await is a failure like any other', async () => {
    const said: unknown[] = [];
    const runner = new Runner({
      name: 't',
      failure: 'unused',
      registry: null,
      onError: (e) => said.push((e as Error).message),
      pass: () => {
        throw new Error('at once');
      },
    });
    await runner.run();
    expect(said).toEqual(['at once']);
  });

  it('a failing onError is said too, never thrown', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const runner = new Runner({
      name: 't',
      failure: 'could not',
      registry: null,
      onError: () => {
        throw new Error('log broke');
      },
      pass: async () => {
        throw new Error('boom');
      },
    });
    await runner.run();
    expect(error.mock.calls[0]?.[0]).toContain('log broke');
  });

  it('waits a debounce: the earlier time wins, requests merge, and nothing runs before it is due', async () => {
    const timers = manualTimers();
    const seen: number[][] = [];
    const runner = new Runner<number[]>({
      name: 't',
      failure: 'failed',
      registry: null,
      timers,
      merge: (a, b) => [...a, ...b],
      pass: async (arg) => void seen.push(arg),
    });
    runner.later(100, [1]);
    runner.later(500, [2]);
    timers.advance(50);
    runner.later(10, [3]);
    expect(timers.pending()).toBe(1);
    timers.advance(9);
    expect(seen).toEqual([]);
    timers.advance(1);
    await runner.settled();
    expect(seen).toEqual([[1, 2, 3]]);
  });

  it('settled() waits out a pending debounce, not only the pass under way', async () => {
    const timers = manualTimers();
    let count = 0;
    const runner = new Runner({ name: 't', failure: 'failed', registry: null, timers, pass: async () => void count++ });
    runner.later(1000, undefined);
    let settled = false;
    const waiting = runner.settled().then(() => (settled = true));
    await turn();
    expect(settled).toBe(false);
    timers.advance(1000);
    await waiting;
    expect(count).toBe(1);
  });

  it('flush runs a waiting debounce now', async () => {
    const timers = manualTimers();
    let count = 0;
    const runner = new Runner({ name: 't', failure: 'failed', registry: null, timers, pass: async () => void count++ });
    runner.later(60_000, undefined);
    runner.flush();
    await runner.settled();
    expect(count).toBe(1);
    expect(timers.pending()).toBe(0);
  });

  it('a retry timer is not work owed: settled() does not wait for it and flush leaves it', async () => {
    const timers = manualTimers();
    let count = 0;
    const runner = new Runner({ name: 't', failure: 'failed', registry: null, timers, pass: async () => void count++ });
    runner.later(30_000, undefined, { retry: true });
    expect(runner.busy()).toBe(false);
    await runner.settled();
    runner.flush();
    expect(count).toBe(0);
    expect(timers.pending()).toBe(1);
    // A debounce asked for meanwhile is owed again.
    runner.later(10, undefined);
    expect(runner.busy()).toBe(true);
    timers.advance(10);
    await runner.settled();
    expect(count).toBe(1);
  });

  it('with againAfter, a pass asked for during one waits that long after it, and the caller waits only for the pass under way', async () => {
    const timers = manualTimers();
    const first = gate();
    let count = 0;
    const runner = new Runner({
      name: 't',
      failure: 'failed',
      registry: null,
      timers,
      againAfter: () => 1000,
      pass: async () => {
        count++;
        if (count === 1) await first.opened;
      },
    });
    void runner.run();
    const during = runner.run();
    first.open();
    await during;
    expect(count).toBe(1);
    expect(runner.busy()).toBe(true);
    timers.advance(1000);
    await runner.settled();
    expect(count).toBe(2);
  });

  it('tells a pass when another was asked for after it began, so it can stop acting on what it read', async () => {
    const acted: string[] = [];
    const reached = gate();
    const go = gate();
    const runner = new Runner({
      name: 't',
      failure: 'failed',
      registry: null,
      pass: async (_arg: void, ctx: PassContext) => {
        for (const item of ['a', 'b', 'c']) {
          if (ctx.superseded) return;
          acted.push(item);
          if (item === 'a' && acted.length === 1) {
            reached.open();
            await go.opened;
          }
        }
      },
    });
    void runner.run();
    await reached.opened;
    void runner.run();
    go.open();
    await runner.settled();
    // The first pass stopped after `a`; the next read everything again.
    expect(acted).toEqual(['a', 'a', 'b', 'c']);
  });

  it('close cancels a waiting debounce, drops a queued pass, waits for the one under way, and runs nothing after', async () => {
    const timers = manualTimers();
    const first = gate();
    let count = 0;
    const background = new Background();
    const runner = new Runner({
      name: 't',
      failure: 'failed',
      registry: background,
      timers,
      pass: async () => {
        count++;
        await first.opened;
      },
    });
    expect(background.all()).toEqual([runner]);
    void runner.run();
    const queued = runner.run();
    runner.later(10, undefined);
    const closing = runner.close();
    expect(timers.pending()).toBe(0);
    first.open();
    await closing;
    await queued;
    expect(count).toBe(1);
    await runner.run();
    runner.later(0, undefined);
    expect(count).toBe(1);
    expect(runner.busy()).toBe(false);
    expect(background.all()).toEqual([]);
  });
});

describe('Background', () => {
  it('quiesce waits until runners that set each other going are all settled, flushing their debounces', async () => {
    const background = new Background();
    const log: string[] = [];
    const b = new Runner({ name: 'b', failure: 'failed', registry: background, pass: async () => void log.push('b') });
    const a = new Runner({
      name: 'a',
      failure: 'failed',
      registry: background,
      pass: async () => {
        log.push('a');
        // As an event listener would: not awaited by anyone, set going after the pass.
        setImmediate(() => b.later(60_000, undefined));
      },
    });
    a.later(60_000, undefined);
    await background.quiesce();
    expect(log).toEqual(['a', 'b']);
    expect(background.busy()).toEqual([]);
  });

  it('each server has its own: one registry does not wait on another', () => {
    const one = new Background();
    const two = new Background();
    const runner = new Runner({ name: 'one', failure: 'failed', registry: one, pass: async () => undefined });
    expect(one.all()).toEqual([runner]);
    expect(two.all()).toEqual([]);
  });

  it('gives up after its rounds, not its time limit, and names what was still busy', async () => {
    const timers = manualTimers();
    const background = new Background();
    let passes = 0;
    // Never settles: each pass asks for another a minute on. No timer fires by itself; only quiesce's flushes run them.
    const runner: Runner = new Runner({
      name: 'restless',
      failure: 'failed',
      registry: background,
      timers,
      pass: async () => {
        passes++;
        runner.later(60_000, undefined);
      },
    });
    void runner.run();
    const started = Date.now();
    await expect(background.quiesce({ rounds: 3, timeoutMs: 60_000 })).rejects.toThrow(/never settled: restless \(waiting on a debounce\)/);
    expect(Date.now() - started).toBeLessThan(5_000);
    // The first pass (it armed its debounce before quiesce began), then one flushed by each of the three rounds.
    expect(passes).toBe(4);
    await runner.close();
  });

  it('flushes a debounce a pass armed again, round after round, without waiting for its time', async () => {
    const timers = manualTimers();
    const background = new Background();
    let passes = 0;
    const again: Runner = new Runner({
      name: 'again',
      failure: 'failed',
      registry: background,
      timers,
      pass: async () => {
        if (++passes < 4) again.later(60_000, undefined);
      },
    });
    let queuedRuns = 0;
    const first = gate();
    // A pass asked for during one waits `againAfter` after it: quiesce flushes that too.
    const after = new Runner({
      name: 'after',
      failure: 'failed',
      registry: background,
      timers,
      againAfter: () => 60_000,
      pass: async () => {
        if (++queuedRuns === 1) await first.opened;
      },
    });
    again.later(60_000, undefined);
    void after.run();
    void after.run();
    first.open();
    await background.quiesce({ timeoutMs: 60_000 });
    expect([passes, queuedRuns]).toEqual([4, 2]);
    expect(timers.pending()).toBe(0);
  });

  it('quiesceAll takes anything that settles, beside the runners', async () => {
    let busy = true;
    const other = { name: 'steps', busy: () => busy, settled: async () => void (busy = false) };
    await quiesceAll(() => [other]);
    expect(busy).toBe(false);
  });
});

describe('Runner answer: under-way', () => {
  it('a request made during a pass waits only for the pass under way; the queued pass still runs after it', async () => {
    const first = gate();
    const second = gate();
    let count = 0;
    const runner = new Runner({
      name: 't',
      failure: 'failed',
      registry: null,
      answer: 'under-way',
      pass: async () => {
        count++;
        await (count === 1 ? first.opened : second.opened);
      },
    });
    const one = runner.run();
    const two = runner.run();
    first.open();
    await Promise.all([one, two]);
    expect(count).toBe(2);
    expect(runner.busy()).toBe(true);
    second.open();
    await runner.settled();
  });
});

describe('quiesce, leaving debounces', () => {
  it('waits for what runs or is queued and leaves a debounce waiting', async () => {
    const timers = manualTimers();
    const background = new Background();
    let count = 0;
    const runner = new Runner({ name: 't', failure: 'failed', registry: background, timers, pass: async () => void count++ });
    runner.later(1000, undefined);
    void runner.run();
    await background.quiesce({ debounces: 'leave' });
    expect(count).toBe(1);
    expect(runner.busy()).toBe(true);
    await runner.close();
  });
});

describe('Inflight', () => {
  it('tracks work set going from a listener until it ends, and logs a failure instead of leaving it unhandled', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const background = new Background();
    const inflight = new Inflight('listener', background);
    const done = gate();
    inflight.track(done.opened, 'could not');
    inflight.track(Promise.reject(new Error('boom')), 'could not take a frame');
    inflight.track(undefined, 'nothing');
    expect(background.busy()).toEqual(['listener (2 under way)']);
    done.open();
    await background.quiesce();
    expect(inflight.busy()).toBe(false);
    expect(error).toHaveBeenCalledWith('[kestrel] could not take a frame: boom');
    inflight.close();
    expect(background.all()).toEqual([]);
  });

  it('lets a change after a quiet time go almost at once, and keeps passes a settle time apart while changes go on', async () => {
    const timers = manualTimers(10_000);
    let passes = 0;
    const runner = new Runner({ name: 'prompt', failure: 'no', pass: async () => void passes++, timers, registry: null });
    const change = () => runner.later(runner.promptly(1_000), undefined);
    change();
    timers.advance(PROMPT_MS);
    await runner.passEnded();
    expect(passes).toBe(1);
    for (let i = 0; i < 9; i++) { change(); timers.advance(100); await runner.passEnded(); }
    expect(passes).toBe(1);
    timers.advance(100);
    await runner.passEnded();
    expect(passes).toBe(2);
    timers.advance(5_000);
    change();
    timers.advance(PROMPT_MS);
    await runner.passEnded();
    expect(passes).toBe(3);
  });
});
