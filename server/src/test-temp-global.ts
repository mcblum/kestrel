// Vitest's global setup for test temp folders (`test-temp.ts` says the scheme). Before the workers start: remove the
// folders interrupted runs of this user left more than a day ago, make this run's folder and hand it to the workers.
// When the run ends: say which test files left folders behind, say which `kestrel-*` folders appeared in the temp
// folders themselves during the run (something wrote outside its test file's folder), and remove this run's folder
// whole. The second is a failure on CI, where nothing else makes such folders, and a warning elsewhere, where the
// Kestrel app itself may be making them at the same moment.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';
import {
  FILE_MARK,
  isStaleRun,
  kestrelEntries,
  OWNER_FILE,
  processAlive,
  removeQuietly,
  RUN_ENV,
  RUN_PREFIX,
  runFolderName,
  runBase,
  runStartedAt,
  uidOf,
} from './test-temp.ts';

/** The app's and release scripts' tests run alongside under `pnpm test`, in a folder of their own (app/scripts/test-temp.mjs). */
const APP_TEST_PREFIX = 'kestrel-apptest-';

declare module 'vitest' {
  export interface ProvidedContext {
    kestrelTestRunDir: string;
  }
}

function sweepStaleRuns(base: string, now: number): void {
  const me = { uid: process.getuid?.(), alive: processAlive };
  for (const name of kestrelEntries(base)) {
    const startedAt = runStartedAt(name);
    if (startedAt === undefined) continue;
    const dir = join(base, name);
    let ownerPid: number | undefined;
    try {
      ownerPid = Number.parseInt(readFileSync(join(dir, OWNER_FILE), 'utf8'), 10);
    } catch {
      ownerPid = undefined;
    }
    if (!isStaleRun({ startedAt, ownerPid, uid: uidOf(dir) }, now, me)) continue;
    const failed = removeQuietly(dir);
    if (failed) console.warn(`[test temp] Could not remove ${name}, left by an earlier test run: ${failed}`);
  }
}

/** The test files whose folders are still in the run's folder: their own removal failed. */
function leftByFiles(runDir: string): string[] {
  const left: string[] = [];
  for (const name of readdirSync(runDir)) {
    if (!name.endsWith(FILE_MARK)) continue;
    try {
      left.push(readFileSync(join(runDir, name), 'utf8').trim() || name);
    } catch {
      left.push(name);
    }
  }
  return left.sort();
}

export default function setup(project: TestProject): () => void {
  const base = runBase();
  const watched = [...new Set([base, tmpdir()])];
  const startedAt = Date.now();
  sweepStaleRuns(base, startedAt);
  const before = new Set(watched.flatMap((dir) => kestrelEntries(dir).map((name) => join(dir, name))));
  const runDir = join(base, runFolderName(startedAt));
  mkdirSync(runDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(runDir, OWNER_FILE), String(process.pid));
  process.env[RUN_ENV] = runDir;
  project.provide('kestrelTestRunDir', runDir);

  return () => {
    const files = leftByFiles(runDir);
    if (files.length > 0) {
      console.warn(`[test temp] ${files.length} test file(s) could not remove their temp folder when they finished (removed now with the run's folder):\n  ${files.join('\n  ')}`);
    }
    const failed = removeQuietly(runDir);
    if (failed) console.warn(`[test temp] Could not remove this run's temp folder ${runDir}: ${failed}`);
    const outside = watched.flatMap((dir) => kestrelEntries(dir).filter((name) => !name.startsWith(RUN_PREFIX) && !name.startsWith(APP_TEST_PREFIX)).map((name) => join(dir, name))).filter((path) => !before.has(path));
    if (outside.length === 0) return;
    const message = `[test temp] ${outside.length} kestrel-* folder(s) appeared in the temp folder during this run, outside the run's folder (something ignored TMPDIR or wrote to /tmp directly):\n  ${outside.sort().join('\n  ')}`;
    if (process.env.CI) throw new Error(message);
    console.warn(message);
  };
}
