// Vitest setup file, run first in every test file (`test-temp.ts` says the scheme): give this test file a temp folder
// of its own inside the run's folder, point TMPDIR, TMP and TEMP at it, and remove it when the file finishes. Its
// afterAll is registered before any of the test file's own hooks, and Vitest runs "after" hooks in reverse order
// (`sequence.hooks: 'stack'`, the default), so it runs last: after the file closed its servers, runtimes, databases
// and child processes. A failed removal does not fail the test; it is logged once, and the run's folder, removed
// whole when the run ends, takes it.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterAll, expect, inject } from 'vitest';
import { FILE_MARK, FILE_PREFIX, removeQuietly, RUN_ENV, runBase, runFolderName } from './test-temp.ts';

function runDir(): string {
  let provided: string | undefined;
  try {
    provided = inject('kestrelTestRunDir');
  } catch {
    provided = undefined;
  }
  const dir = provided || process.env[RUN_ENV];
  if (dir) return dir;
  // Run without the global setup (a config that leaves it out): a run's folder of this process's own.
  const own = join(runBase(), runFolderName(Date.now()));
  mkdirSync(own, { recursive: true, mode: 0o700 });
  process.env[RUN_ENV] = own;
  return own;
}

function testFileName(): string {
  const path = expect.getState().testPath ?? '';
  return path ? relative(process.cwd(), path) : 'unknown test file';
}

const run = runDir();
const fileDir = mkdtempSync(join(run, FILE_PREFIX));
const mark = `${fileDir}${FILE_MARK}`;
writeFileSync(mark, testFileName());
for (const key of ['TMPDIR', 'TMP', 'TEMP']) process.env[key] = fileDir;

afterAll(() => {
  const failed = removeQuietly(fileDir);
  if (failed) {
    console.warn(`[test temp] ${testFileName()} could not remove its temp folder ${fileDir}: ${failed}`);
    return;
  }
  removeQuietly(mark);
});
