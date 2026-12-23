import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeRunDir } from './code-run.ts';
import { testTempDir } from '../test-temp.ts';

// A sandboxed agent or CI job often has a /tmp it may not write to; a run must still get a folder.
describe('makeRunDir', () => {
  const places = () => {
    const root = testTempDir();
    const short = join(root, 'short');
    const system = join(root, 'system');
    mkdirSync(short);
    mkdirSync(system);
    return { root, short, system };
  };

  it('uses the short folder when one can be made there', () => {
    const { short, system } = places();
    expect(dirname(makeRunDir('linux', system, short))).toBe(short);
    expect(dirname(makeRunDir('mac', system, short))).toBe(short);
  });

  it('uses the system temp folder on Windows', () => {
    const { short, system } = places();
    expect(dirname(makeRunDir('windows', system, short))).toBe(system);
  });

  it('falls back when the short folder is missing or is not a folder', () => {
    const { root, system } = places();
    const file = join(root, 'a-file');
    writeFileSync(file, '');
    expect(dirname(makeRunDir('linux', system, join(root, 'missing')))).toBe(system);
    expect(dirname(makeRunDir('linux', system, file))).toBe(system);
  });

  // chmod cannot stop a folder taking children on Windows, and root ignores it: only a non-root POSIX host can test this.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('falls back when the short folder cannot be written to', () => {
    const { short, system } = places();
    chmodSync(short, 0o500);
    try {
      expect(dirname(makeRunDir('linux', system, short))).toBe(system);
    } finally {
      chmodSync(short, 0o700);
    }
  });
});
