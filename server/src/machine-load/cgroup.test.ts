import { describe, expect, it } from 'vitest';
import { cgroupCpu, cgroupFolders, cgroupMemory, cpuListCount, quotaCores } from './cgroup.ts';

const STAT = 'usage_usec 1234567\nuser_usec 1000000\nsystem_usec 234567\n';
const files = (held: Record<string, string>) => (name: string) => held[name] ?? null;

describe('the cgroup root’s CPU', () => {
  it('counts the CPUs of a list, and none of one it cannot read', () => {
    expect(cpuListCount('13,35-36,44\n')).toBe(4);
    expect(cpuListCount('0-63')).toBe(64);
    expect(cpuListCount('')).toBeNull();
  });

  it('reads a quota as cores, and max as none', () => {
    expect(quotaCores('150000 100000\n')).toBe(1.5);
    expect(quotaCores('max 100000\n')).toBeNull();
  });

  it('is a container’s when the root has limits of its own, over the smaller of its CPUs and its quota', () => {
    expect(cgroupCpu(files({ 'cpu.stat': STAT, 'cpu.max': 'max 100000', 'cpuset.cpus.effective': '13,15,39,54' }))).toEqual({ usedUs: 1234567, cores: 4, contained: true });
    expect(cgroupCpu(files({ 'cpu.stat': STAT, 'cpu.max': '200000 100000', 'cpuset.cpus.effective': '0-63' }))).toEqual({ usedUs: 1234567, cores: 2, contained: true });
  });

  it('is the computer’s own when the root has no limits, and null without cgroup v2', () => {
    expect(cgroupCpu(files({ 'cpu.stat': STAT, 'cpuset.cpus.effective': '0-7' }))).toEqual({ usedUs: 1234567, cores: 8, contained: false });
    expect(cgroupCpu(files({}))).toBeNull();
  });
});

describe('the memory limits on this process', () => {
  const MB = 1024 ** 2;
  const held = { 'memory.max': `${4096 * MB}\n`, 'memory.high': 'max\n', 'memory.current': `${4000 * MB}\n` };

  it('is what is left under the limit, with file cache and reclaimable kernel memory counted as left', () => {
    expect(cgroupMemory(files({ ...held, 'memory.stat': 'anon 1\n' }), '0::/\n')).toEqual({ limit: 4096 * MB, available: 96 * MB });
    const stat = `anon 1\nfile 9\nactive_file ${1000 * MB}\ninactive_file ${500 * MB}\nslab_reclaimable ${100 * MB}\n`;
    expect(cgroupMemory(files({ ...held, 'memory.stat': stat }), '0::/\n')).toEqual({ limit: 4096 * MB, available: 1696 * MB });
  });

  it('goes by the lower of memory.max and memory.high, and is never below nothing', () => {
    expect(cgroupMemory(files({ ...held, 'memory.high': `${2048 * MB}\n` }), '0::/\n')).toEqual({ limit: 2048 * MB, available: 0 });
  });

  it('finds the limit of a group under an unlimited root: a nearly full service or container beside a roomy host', () => {
    const at = (folder: string, group: Record<string, string>) => Object.fromEntries(Object.entries(group).map(([name, text]) => [`${folder}/${name}`, text]));
    const child = at('system.slice/worker.scope', { ...held, 'memory.stat': 'anon 1\n' });
    const self = '0::/system.slice/worker.scope\n';
    expect(cgroupMemory(files(child), self)).toEqual({ limit: 4096 * MB, available: 96 * MB });
    // The process is in a group of its own below it, without a limit there.
    expect(cgroupMemory(files(child), '0::/system.slice/worker.scope/app\n')).toEqual({ limit: 4096 * MB, available: 96 * MB });
    // One above with more allowed but less left holds too.
    const slice = at('system.slice', { 'memory.max': `${8192 * MB}\n`, 'memory.current': `${8152 * MB}\n` });
    expect(cgroupMemory(files({ ...child, ...slice }), self)).toEqual({ limit: 4096 * MB, available: 40 * MB });
    // Another group's limit is not this process's.
    expect(cgroupMemory(files(child), '0::/user.slice\n')).toBeNull();
  });

  it('looks in its own group and those above, and only at the root when its own is not in sight', () => {
    expect(cgroupFolders('0::/a/b\n')).toEqual(['a/b', 'a', '']);
    expect(cgroupFolders('12:memory:/v1\n0::/a\n')).toEqual(['a', '']);
    for (const none of ['0::/\n', '0::/../other\n', '12:memory:/v1\n', '', null]) expect(cgroupFolders(none)).toEqual(['']);
  });

  it('is null without a limit, on a computer of its own and without cgroup v2', () => {
    expect(cgroupMemory(files({ ...held, 'memory.max': 'max\n' }), '0::/\n')).toBeNull();
    expect(cgroupMemory(files({ 'memory.stat': 'anon 1\n' }), '0::/\n')).toBeNull();
    expect(cgroupMemory(files({}), '0::/\n')).toBeNull();
  });
});
