import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { testTempDir } from '../test-temp.ts';
import { LOOK_MS, OwnLoad, parseStat } from './own-load.ts';

const statLine = (id: number, name: string, state: string, ticks: number, threads: number) =>
  `${id} (${name}) ${state} 1 1 1 0 -1 4194560 10 0 0 0 ${ticks} 0 0 0 20 0 ${threads} 0 100 1000 10 0`;

/** A folder that looks like a container's `/proc`: each process with the state of each of its threads. */
function fakeProc(mounts = 'proc /proc proc rw,nosuid 0 0', own = '/app.service') {
  const root = testTempDir('kestrel-proc-');
  mkdirSync(join(root, 'self'));
  writeFileSync(join(root, 'self', 'mounts'), `overlay / overlay rw 0 0\n${mounts}\n`);
  writeFileSync(join(root, 'self', 'cgroup'), `0::${own}\n`);
  const cgroups = join(root, 'cgroups');
  mkdirSync(join(cgroups, 'app.service'), { recursive: true });
  for (const folder of ['.', 'app.service']) writeFileSync(join(cgroups, folder, 'cgroup.procs'), '');
  const put = (pid: number, states: string, { name = 'app', ticks = 0, group = '/app.service' } = {}) => {
    rmSync(join(root, String(pid)), { recursive: true, force: true });
    [...states].forEach((state, i) => {
      mkdirSync(join(root, String(pid), 'task', String(pid + i)), { recursive: true });
      writeFileSync(join(root, String(pid), 'task', String(pid + i), 'stat'), statLine(pid + i, name, state, ticks, states.length));
    });
    writeFileSync(join(root, String(pid), 'stat'), statLine(pid, name, states[0]!, ticks, states.length));
    writeFileSync(join(root, String(pid), 'comm'), `${name}\n`);
    writeFileSync(join(root, String(pid), 'cgroup'), `0::${group}\n`);
  };
  put(1, 'S', { name: 'init' });
  let clock = 0;
  const load = new OwnLoad({ root, cgroups, pid: 50, ownBusy: () => 0, now: () => clock });
  const looks = async (n: number, ms = LOOK_MS) => {
    for (let i = 0; i < n; i++) {
      await load.look();
      clock += ms;
    }
    clock -= ms;
  };
  return { root, cgroups, put, load, looks, pass: (ms: number) => void (clock += ms), gone: (pid: number) => rmSync(join(root, String(pid)), { recursive: true }) };
}

describe('a container’s own load average', () => {
  it('counts every running and uninterruptible thread, and no sleeping, idle or ended one', async () => {
    const p = fakeProc();
    p.put(100, 'R');
    p.put(200, 'SRDS');
    p.put(300, 'Z');
    p.put(400, 'SSI');
    await p.looks(13);
    expect(p.load.value()).toBeCloseTo(3);
  });

  it('says nothing before it has seen a minute, nor when it has not looked for a while', async () => {
    const p = fakeProc();
    p.put(100, 'R');
    await p.looks(12);
    expect(p.load.value()).toBeNull();
    p.pass(LOOK_MS);
    await p.looks(1);
    expect(p.load.value()).toBeCloseTo(1);
    p.pass(31_000);
    expect(p.load.value()).toBeNull();
    // Looked at again after the gap: a new minute, not one look standing for the time in between.
    await p.looks(2);
    expect(p.load.value()).toBeNull();
  });

  it('decays over a minute as the kernel’s does', async () => {
    const p = fakeProc();
    for (let i = 0; i < 4; i++) p.put(100 + i, 'R');
    await p.looks(121);
    expect(p.load.value()).toBeCloseTo(4);
    for (let i = 0; i < 4; i++) p.gone(100 + i);
    p.pass(LOOK_MS);
    await p.looks(12);
    expect(p.load.value()).toBeCloseTo(4 / Math.E, 2);
  });

  it('counts its own main thread by how busy it is, not as running because it is the one reading', async () => {
    const p = fakeProc();
    p.put(50, 'RSR');
    const load = new OwnLoad({ root: p.root, cgroups: p.cgroups, pid: 50, ownBusy: () => 0.25, now: (() => { let t = 0; return () => (t += LOOK_MS / 2); })() });
    for (let i = 0; i < 40; i++) await load.look();
    expect(load.value()).toBeCloseTo(1.25);
  });

  it('reads an idle process’s threads once a minute, and finds one stuck without having used CPU time', async () => {
    const p = fakeProc();
    p.put(200, 'SS', { ticks: 7 });
    await p.looks(13);
    expect(p.load.value()).toBe(0);
    p.put(200, 'SD', { ticks: 7 });
    p.pass(LOOK_MS);
    await p.looks(12);
    expect(p.load.value()).toBeGreaterThan(0);
  });

  it.each([
    ['the host’s processes are the ones listed', 'proc /proc proc rw 0 0', 'kthreadd'],
    ['other users’ processes are hidden', 'proc /proc proc rw,hidepid=2 0 0', 'app'],
    ['other users’ processes are hidden, said in words', 'proc /proc proc rw,hidepid=invisible 0 0', 'app'],
  ])('is not known where %s', async (_what, mounts, second) => {
    const p = fakeProc(mounts);
    p.put(2, 'R', { name: second });
    await p.looks(20);
    expect(p.load.value()).toBeNull();
  });

  it('leaves out the busy processes of another container that shares its process namespace', async () => {
    const p = fakeProc(undefined, '/');
    p.put(100, 'R', { group: '/' });
    p.put(200, 'RRR', { group: '/../sidecar' });
    await p.looks(13);
    expect(p.load.value()).toBeCloseTo(1);
  });

  it.each([
    ['groups are named from the host’s root, not this container’s', '/pods/pod-a/app'],
    ['its own group is outside the tree in sight', '/../app'],
  ])('is not known where %s: another container’s could not be told apart', async (_what, own) => {
    const p = fakeProc(undefined, own);
    p.put(100, 'R', { group: own });
    await p.looks(20);
    expect(p.load.value()).toBeNull();
  });

  it('is not known where the first process cannot be read', async () => {
    const p = fakeProc();
    p.put(100, 'R');
    p.gone(1);
    await p.looks(20);
    expect(p.load.value()).toBeNull();
  });

  it('reads a stat line whose name holds spaces and brackets', () => {
    expect(parseStat(statLine(9, 'a) R (b', 'D', 5, 3))).toEqual({ state: 'D', ticks: 5, threads: 3 });
    expect(parseStat('')).toBeNull();
  });
});
