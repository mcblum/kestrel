import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FILE_MARK, FILE_PREFIX, isStaleRun, RUN_PREFIX, runBase, runFolderName, runStartedAt, STALE_MS, testTempDir } from './test-temp.ts';

const DAY = STALE_MS;
const NOW = Date.UTC(2026, 11, 11, 12);

describe('test temp folders', () => {
  it('puts a test file inside its own folder within the run folder', () => {
    const fileDir = tmpdir();
    expect(basename(fileDir).startsWith(FILE_PREFIX)).toBe(true);
    expect(basename(dirname(fileDir)).startsWith(RUN_PREFIX)).toBe(true);
    expect(readFileSync(`${fileDir}${FILE_MARK}`, 'utf8')).toContain('test-temp.test.ts');
  });

  it('makes test temp folders inside the test file folder', () => {
    const dir = testTempDir('kestrel-x-');
    expect(existsSync(dir)).toBe(true);
    expect(basename(dir).startsWith('kestrel-x-')).toBe(true);
    expect(dir.includes(`${sep}${basename(tmpdir())}${sep}`)).toBe(true);
    expect(join(dir, '..').endsWith(basename(tmpdir()))).toBe(true);
  });

  it('keeps the system temp folder on Windows, which has no /tmp', () => {
    expect(runBase('win32', 'C:\\Temp')).toBe('C:\\Temp');
  });

  it('falls back to the system temp folder when /tmp cannot take a folder', () => {
    const root = testTempDir();
    const system = join(root, 'system');
    const short = join(root, 'short');
    mkdirSync(system);
    mkdirSync(short);
    expect(runBase('linux', system, short)).toBe(short);
    expect(runBase('linux', system, join(root, 'missing'))).toBe(system);
    // chmod cannot stop a folder taking children on Windows, and root ignores it: only a non-root POSIX host can test this.
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      chmodSync(short, 0o500);
      try {
        expect(runBase('darwin', system, short)).toBe(system);
      } finally {
        chmodSync(short, 0o700);
      }
    }
  });

  it('reads back when a run began from its folder name', () => {
    expect(runStartedAt(runFolderName(NOW))).toBe(NOW);
    expect(runStartedAt('kestrel-git-abc')).toBeUndefined();
    expect(runStartedAt(`${RUN_PREFIX}`)).toBeUndefined();
  });

  it('removes only an old run of this user whose owner has gone', () => {
    const me = { uid: 501, alive: (pid: number) => pid === 42 };
    expect(isStaleRun({ startedAt: NOW - 2 * DAY, ownerPid: 7, uid: 501 }, NOW, me)).toBe(true);
    expect(isStaleRun({ startedAt: NOW - 2 * DAY, uid: 501 }, NOW, me)).toBe(true);
    expect(isStaleRun({ startedAt: NOW - 2 * DAY, ownerPid: 42, uid: 501 }, NOW, me)).toBe(false);
    expect(isStaleRun({ startedAt: NOW - DAY / 2, ownerPid: 7, uid: 501 }, NOW, me)).toBe(false);
    expect(isStaleRun({ startedAt: NOW - 2 * DAY, ownerPid: 7, uid: 502 }, NOW, me)).toBe(false);
  });
});
