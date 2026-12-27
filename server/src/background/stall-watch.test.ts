import { describe, expect, it } from 'vitest';
import { Background } from './registry.ts';
import { Runner } from './runner.ts';
import { STALL_SAY_MS, StallWatch } from './stall-watch.ts';

function watch(background = new Background(), commands: { what: string }[] = []) {
  const clock = { now: 0, worked: 0 };
  const lines: string[] = [];
  const watching = new StallWatch({ background, commands: () => commands, say: (line) => void lines.push(line), now: () => clock.now, worked: () => clock.worked });
  /** The timer fires after `ms`, the loop having worked for `worked` of it. */
  const after = (ms: number, worked: number) => {
    clock.now += ms;
    clock.worked += worked;
    watching.look();
  };
  return { after, lines };
}

describe('the stall watch', () => {
  it('names the pass that held the thread, one that ended in the same stretch too, and the commands under way', async () => {
    const background = new Background();
    const held = () => { const until = performance.now() + 30; while (performance.now() < until); };
    const lines: string[] = [];
    // The real clock, with what the loop worked taken as all of it.
    let shift = 0;
    const watching = new StallWatch({ background, commands: () => [{ what: 'git status' }, { what: 'git status' }], say: (line) => void lines.push(line), now: () => performance.now() + shift, worked: () => performance.now() + shift });
    const runner = new Runner({ name: 'agents-book-sync', failure: 'no', pass: async () => { held(); shift = 2_000; }, registry: background });
    await runner.run();
    watching.look();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\[kestrel\] nothing was answered for \d+\.\d s\. Background passes then: agents-book-sync\. Commands: git status\.$/);
  });

  it('says nothing for a computer that slept, a late timer or a busy stretch that is short', () => {
    const { after, lines } = watch();
    after(3_600_000, 3);
    after(400, 400);
    after(100, 100);
    expect(lines).toEqual([]);
  });

  it('says one line a minute, and counts what it left out', () => {
    const { after, lines } = watch();
    after(1_100, 1_100);
    after(900, 900);
    after(2_100, 2_100);
    expect(lines).toHaveLength(1);
    after(STALL_SAY_MS, 10);
    after(700, 700);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('2 more since the last such line, the longest 2.0 s.');
  });
});
