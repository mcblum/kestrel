import { describe, expect, it } from 'vitest';
import { cgroupCpu, cpuListCount, quotaCores } from './cgroup.ts';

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
