// Where tests put their temporary folders, and how they are removed (DEVELOPMENT.md, "Test temp folders").
//
// A test run makes one folder, `kestrel-test-<stamp>`, in `/tmp` where it is writable (a short path: a worker node's
// Unix socket path inside it must stay under about 100 bytes, and macOS's own temp folder is long), else in the system
// temp folder (`runBase`) (`test-temp-global.ts`), and every
// test file gets a folder of its own inside it (`test-temp-setup.ts`). The setup file points TMPDIR, TMP and TEMP at
// the test file's folder, so `os.tmpdir()` (and every `mkdtemp(join(tmpdir(), …))`, in a test, a helper, product code
// or a child process a test starts) lands there; the folder is removed when the test file finishes, after the file's
// own hooks closed what it started, and the run's folder is removed whole when the run ends. A test that leaves a
// folder for a later test in the same file keeps it until the file ends.
//
// Pure helpers only: nothing here touches Vitest, so the global setup (which runs outside the workers) can use it.
import { mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** The run's folder's name starts with this; the stamp after it says when the run began. */
export const RUN_PREFIX = 'kestrel-test-';
/** The file in the run's folder naming the process that owns it (`pid`), so a later run leaves a live run alone. */
export const OWNER_FILE = 'owner';
/** A test file's folder inside the run's folder; kept short, because a Unix socket's path is at most about 100 bytes. */
export const FILE_PREFIX = 'f-';
/** Beside each test file's folder, `<folder>.file` names the test file, so whatever is left can be attributed. */
export const FILE_MARK = '.file';
/** The environment variable naming the run's folder, for the workers (also handed over by Vitest's `provide`). */
export const RUN_ENV = 'KESTREL_TEST_RUN_DIR';
/** A run's folder older than this whose owner is gone is removed by the next run. */
export const STALE_MS = 24 * 60 * 60 * 1000;

/**
 * Where a run's folder goes: `/tmp` on macOS and Linux when a folder can really be made there, else the system temp
 * folder. A sandbox may mount `/tmp` read-only or refuse writes there while access() still says yes, so it is tried.
 */
export function runBase(platform: NodeJS.Platform = process.platform, systemTemp: string = tmpdir(), short = '/tmp'): string {
  if (platform === 'win32') return systemTemp;
  try {
    rmSync(mkdtempSync(join(short, 'kestrel-probe-')), { recursive: true, force: true });
    return short;
  } catch {
    return systemTemp;
  }
}

/** Makes a temporary folder for a test, inside the test file's own folder, removed with it. Resolved through symlinks. */
export function testTempDir(prefix = 'kestrel-'): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

/** Removes a folder; never throws. Returns the error's message when it could not. */
export function removeQuietly(path: string): string | undefined {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    return undefined;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

export const runFolderName = (startedAt: number): string => `${RUN_PREFIX}${startedAt.toString(36)}`;

/** When the run named `name` began, or undefined for a name that is not a run's folder. */
export function runStartedAt(name: string): number | undefined {
  if (!name.startsWith(RUN_PREFIX)) return undefined;
  const stamp = Number.parseInt(name.slice(RUN_PREFIX.length), 36);
  return Number.isFinite(stamp) && stamp > 0 ? stamp : undefined;
}

export function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Whether a run's folder left by an earlier, interrupted run should be removed: the user's own, begun more than
 * `STALE_MS` ago, and its owner no longer running. Pure, for tests.
 */
export function isStaleRun(run: { startedAt: number; ownerPid?: number; uid?: number }, now: number, me: { uid?: number; alive: (pid: number) => boolean }): boolean {
  if (me.uid !== undefined && run.uid !== undefined && run.uid !== me.uid) return false;
  if (now - run.startedAt <= STALE_MS) return false;
  return run.ownerPid === undefined || !me.alive(run.ownerPid);
}

/** The names in `dir` that start with `kestrel-`, or none when it cannot be read. */
export function kestrelEntries(dir: string): string[] {
  try {
    return readdirSync(dir).filter((name) => name.startsWith('kestrel-'));
  } catch {
    return [];
  }
}

export function uidOf(path: string): number | undefined {
  try {
    return statSync(path).uid;
  } catch {
    return undefined;
  }
}
