import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { endOrphan, type OrphanSystem, type Seen } from './orphan.ts';

const MARK = { pid: 4242, start: '100' };
/** A system where the id is `seen`, and signals come to what `signal` says. */
const fake = (seen: () => Seen, signal: OrphanSystem['signal']) => {
  const sent: (string | number)[] = [];
  const sys: OrphanSystem = { see: async () => seen(), signal: (pid, what) => { if (what !== 0) sent.push(what); return signal(pid, what); } };
  return { sys, sent };
};

describe('ending a command whose helper is gone', () => {
  const started: ReturnType<typeof spawn>[] = [];
  const sleeper = () => {
    const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
    started.push(child);
    return { child, mark: { pid: child.pid! } };
  };
  afterEach(() => {
    vi.useRealTimers();
    for (const child of started.splice(0)) child.kill('SIGKILL');
  });
  const ended = async (sys: OrphanSystem) => {
    vi.useFakeTimers();
    const answer = endOrphan(MARK, sys);
    await vi.advanceTimersByTimeAsync(10_000);
    return answer;
  };

  it('one it may not signal is never said to be gone', async () => {
    const { sys, sent } = fake(() => 'same', () => 'refused');
    expect(await ended(sys)).toBe(false);
    expect(sent).toEqual(['SIGTERM', 'SIGKILL']);
  });

  it('one that is not known to be the command is not signalled, nor said to be gone while the id is in use', async () => {
    const { sys, sent } = fake(() => 'unsure', () => 'sent');
    expect(await ended(sys)).toBe(false);
    expect(sent).toEqual([]);
  });

  it('an id given to another process between the two signals is left alone from then on', async () => {
    let seen: Seen = 'same';
    const { sys, sent } = fake(() => seen, (_pid, what) => { if (what === 'SIGTERM') seen = 'gone'; return 'sent'; });
    expect(await ended(sys)).toBe(true);
    expect(sent).toEqual(['SIGTERM']);
  });

  it.runIf(process.platform === 'linux')('by /proc: the same id with another start is another process and lives on; its own start ends it', async () => {
    const { child, mark } = sleeper();
    const stat = readFileSync(`/proc/${mark.pid}/stat`, 'latin1');
    const start = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]!;
    expect(await endOrphan({ ...mark, start: String(Number(start) - 1) })).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect([child.exitCode, child.signalCode]).toEqual([null, null]);
    expect(await endOrphan({ ...mark, start })).toBe(true);
    await vi.waitFor(() => expect(child.signalCode).toBe('SIGTERM'), { timeout: 20_000 });
  }, 30_000);

  it('without its start the process may be another, however near in time: it is left alone and not said to be gone', async () => {
    const { child, mark } = sleeper();
    expect(await endOrphan(mark)).toBe(false);
    expect([child.exitCode, child.signalCode]).toEqual([null, null]);
    child.kill('SIGKILL');
    await new Promise((resolve) => child.once('exit', resolve));
    expect(await endOrphan(mark)).toBe(true);
  }, 15_000);
});
