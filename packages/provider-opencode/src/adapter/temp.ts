// A temp folder Kestrel owns for every OpenCode program it starts. OpenCode 1.14 is one compiled program that unpacks a
// native library (a hidden `.<hash>-00000000.so`, about 4.5 MB on Linux) into the temp folder each time it starts and
// never removes it: a worker node that started OpenCode once a minute filled /tmp with 31 GiB in two weeks. So each
// program gets its own folder under Kestrel's data folder, as TMPDIR, TMP, TEMP and BUN_TMPDIR (the names Node, Bun and
// the platforms read; setting all of them is harmless where one is unused), and the folder goes when the program ends.
//
// Folders whose program is gone without that (Kestrel stopped hard, or a file Windows still held) are swept on start and
// at most every `SWEEP_EVERY_MS` as programs start: a folder of this process that no live program holds, and one whose
// process is no longer running. A folder of another running process is never removed, however old: a session's server
// can run for days without touching it, and the node's terminal sweeps the same root as its server. (A process id reused
// by an unrelated process only keeps that folder until it ends.) Only folders named as `lease` names them, `<pid>-<12 hex>`,
// are ever removed; anything else in the root, and anything outside it, is left alone.
import { randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

type Env = Record<string, string | undefined>;

/** How often starting programs sweeps orphaned folders. */
export const SWEEP_EVERY_MS = 10 * 60_000;

/** Where OpenCode's temp folders are, in Kestrel's data folder. */
export const opencodeTempRoot = (dataDir: string): string => join(dataDir, 'tmp', 'opencode');

/** The environment that points a program's temp folder at `folder`. */
export const tempEnv = (folder: string): Env => ({ TMPDIR: folder, TMP: folder, TEMP: folder, BUN_TMPDIR: folder });

/** One program's folder: its environment, and its removal once the program has ended (safe to call more than once). */
export interface TempLease {
  folder: string;
  env: Env;
  release(): void;
}

export interface TempFolders {
  /** Makes a folder for one program about to start. */
  lease(): TempLease;
  /** Removes orphaned folders now. */
  sweep(): void;
}

export interface TempOptions {
  now?: () => number;
  pid?: number;
  alive?: (pid: number) => boolean;
}

/** The only names the sweep removes: what `lease` makes, `<pid>-<12 hex digits>`. */
const LEASE_NAME = /^(\d+)-[0-9a-f]{12}$/;

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

const remove = (path: string): void => {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 2 });
  } catch {
    // Still held (Windows keeps a loaded library open): the next sweep takes it.
  }
};

/** The temp folders under `root`. Made on first use; swept once at once. */
export function tempFolders(root: string, options: TempOptions = {}): TempFolders {
  const now = options.now ?? Date.now;
  const pid = options.pid ?? process.pid;
  const alive = options.alive ?? isAlive;
  const live = new Set<string>();
  let swept = -Infinity;

  const orphaned = (name: string): boolean => {
    if (live.has(name)) return false;
    const owner = Number(LEASE_NAME.exec(name)?.[1]);
    if (!Number.isSafeInteger(owner) || owner <= 0) return false;
    try {
      // A real folder, never a link to one (lstat): a link is not something `lease` made.
      if (!lstatSync(join(root, name)).isDirectory()) return false;
    } catch {
      return false;
    }
    return owner === pid || !alive(owner);
  };

  const sweep = (): void => {
    swept = now();
    let names: string[];
    try {
      names = readdirSync(root);
    } catch {
      return;
    }
    for (const name of names) if (orphaned(name)) remove(join(root, name));
  };

  return {
    sweep,
    lease() {
      if (now() - swept >= SWEEP_EVERY_MS) sweep();
      const name = `${pid}-${randomBytes(6).toString('hex')}`;
      const folder = join(root, name);
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      live.add(name);
      let released = false;
      return {
        folder,
        env: tempEnv(folder),
        release() {
          if (released) return;
          released = true;
          live.delete(name);
          remove(folder);
        },
      };
    },
  };
}

const byRoot = new Map<string, TempFolders>();

/** The one set of OpenCode temp folders this process keeps in `dataDir`, shared by every launcher that names it. */
export function opencodeTemp(dataDir: string): TempFolders {
  const root = opencodeTempRoot(dataDir);
  let folders = byRoot.get(root);
  if (!folders) byRoot.set(root, (folders = tempFolders(root)));
  return folders;
}
