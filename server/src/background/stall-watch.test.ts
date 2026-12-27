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
    expect(lines[0]).toMatch(/^\[kestrel\] nothing was answered for \d+\.\d s, \d+\.\d s of it waiting rather than working\. Background passes then: agents-book-sync\. Commands: git status\.$/);
  });

  it('says how long the thread was in the database, by its longest call, and how long it only waited', () => {
    let now = 0;
    let ran = 0;
    let database: { ms: number; longest: { what: string; ms: number } | null } = { ms: 0, longest: null };
    const lines: string[] = [];
    const watching = new StallWatch({ background: new Background(), database: () => database, ran: () => ran, say: (line) => void lines.push(line), now: () => now, worked: () => now });
    now += 12_200;
    ran += 100;
    database = { ms: 11_900, longest: { what: 'commit', ms: 11_800 } };
    watching.look();
    expect(lines[0]).toContain('nothing was answered for 12.1 s, 12.0 s of it waiting rather than working. The database took 11.9 s of it, the longest call 11.8 s (commit).');
    // A stall in which the database had little part does not name it.
    now += STALL_SAY_MS;
    ran += STALL_SAY_MS;
    database = { ms: 20, longest: { what: 'getSetting', ms: 1 } };
    watching.look();
    expect(lines[1]).toContain('0.0 s of it waiting');
    expect(lines[1]).not.toContain('database');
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
