import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cpuQuotaOf, memoryLimitOf, MEMORY_PER_WORKER, MEMORY_RESERVED, readLimits, workersFor } from './test-workers.ts';
import { testTempDir } from './test-temp.ts';

const GiB = 2 ** 30;

describe('workersFor', () => {
  it('uses one worker per CPU less one when nothing limits it, as Vitest does', () => {
    expect(workersFor({ cpus: 16 })).toBe(15);
  });

  it('follows the CPU quota, not the machine, in a limited container', () => {
    expect(workersFor({ cpus: 24, cpuQuota: 4 })).toBe(3);
    expect(workersFor({ cpus: 24, cpuQuota: 12.5 })).toBe(11);
  });

  it('never goes past the machine when the quota is larger', () => {
    expect(workersFor({ cpus: 8, cpuQuota: 16 })).toBe(7);
  });

  it('fits the workers into the memory limit', () => {
    const memoryLimit = MEMORY_RESERVED + 3 * MEMORY_PER_WORKER;
    expect(workersFor({ cpus: 24, cpuQuota: 16, memoryLimit })).toBe(3);
  });

  it('keeps at least one worker however small the limits', () => {
    expect(workersFor({ cpus: 1 })).toBe(1);
    expect(workersFor({ cpus: 8, cpuQuota: 0.5, memoryLimit: GiB / 2 })).toBe(1);
  });
});

describe('reading the cgroup', () => {
  it('reads cgroup v2 quotas and limits', () => {
    expect(cpuQuotaOf('400000 100000\n', undefined, undefined)).toBe(4);
    expect(cpuQuotaOf('max 100000\n', undefined, undefined)).toBeUndefined();
    expect(memoryLimitOf(`${4 * GiB}\n`, undefined)).toBe(4 * GiB);
    expect(memoryLimitOf('max\n', undefined)).toBeUndefined();
  });

  it('reads cgroup v1 quotas and limits', () => {
    expect(cpuQuotaOf(undefined, '600000\n', '100000\n')).toBe(6);
    expect(cpuQuotaOf(undefined, '-1\n', '100000\n')).toBeUndefined();
    expect(memoryLimitOf(undefined, '9223372036854771712\n')).toBeUndefined();
    expect(memoryLimitOf(undefined, `${8 * GiB}\n`)).toBe(8 * GiB);
  });

  it('reads the files of a cgroup v2 folder', () => {
    const root = testTempDir('cgroup-');
    writeFileSync(join(root, 'cpu.max'), '800000 100000\n');
    writeFileSync(join(root, 'memory.max'), `${16 * GiB}\n`);
    expect(readLimits(root)).toMatchObject({ cpuQuota: 8, memoryLimit: 16 * GiB });
  });

  it('reads the files of a cgroup v1 folder', () => {
    const root = testTempDir('cgroup-');
    mkdirSync(join(root, 'cpu'));
    mkdirSync(join(root, 'memory'));
    writeFileSync(join(root, 'cpu', 'cpu.cfs_quota_us'), '200000\n');
    writeFileSync(join(root, 'cpu', 'cpu.cfs_period_us'), '100000\n');
    writeFileSync(join(root, 'memory', 'memory.limit_in_bytes'), `${2 * GiB}\n`);
    expect(readLimits(root)).toMatchObject({ cpuQuota: 2, memoryLimit: 2 * GiB });
  });

  it('finds no limits where there is no cgroup', () => {
    const limits = readLimits(join(testTempDir('cgroup-'), 'missing'));
    expect(limits.cpuQuota).toBeUndefined();
    expect(limits.memoryLimit).toBeUndefined();
  });
});
