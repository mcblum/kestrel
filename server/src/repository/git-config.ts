// Writing a repository's git config. All worktrees of a repository share one config file, and git does not wait for its
// lock (`config.lock`): a second writer fails at once. Two kinds of holder:
// - another git, for a moment. Kestrel's own queue (git.ts `oneAtATime`) cannot cover an agent's or the user's.
// - an agent's command sandbox on Linux, for as long as its command runs, which can be many minutes: to protect the config
//   it puts an empty, read-only file there and mounts over it. One session's command so stops every other session of the
//   repository, and a sandbox that was killed can leave the file behind.
// So a held lock is waited for briefly, and what is still not written then is put off (`writeWhenFree`) and written once the lock
// is gone: nothing a person asked for fails or waits for it. Anything else that fails is reported at once. The lock file is
// never removed: it may be another git's, or a running sandbox's mount.
import { constants, existsSync, realpathSync } from 'node:fs';
import { access } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { inBackground } from '@kestrel/agent-host/commands';
import { hostPlatform } from '@kestrel/agent-host/host';
import { Refused, type Platform } from '@kestrel/agent-contract/core';
import { Runner } from '../background/runner.ts';
import { git, gitRefusal, runGit } from './git-run.ts';

export interface ConfigWait {
  /** How long a lock held by another is waited for. */
  waitMs?: number;
}

const WAIT_MS = 2_000;
const FIRST_PAUSE_MS = 25;
const LONGEST_PAUSE_MS = 400;
/** How often what was put off is tried: at first, and at most. */
const PUT_OFF_FIRST_MS = 1_000;
const PUT_OFF_LONGEST_MS = 60_000;

/** Git's messages untranslated, for the commands whose failure is read here. `LC_ALL` alone wins over every other setting but `LANGUAGE`. */
export const GIT_IN_ENGLISH: Record<string, string> = { LC_ALL: 'C', LANGUAGE: '' };

/** The lock outlasted the wait. */
export class ConfigLocked extends Refused {}

/**
 * What git said (in English) about the config's lock: 'held' by another, 'unsaid' (it could not be taken; git gives no
 * reason when it renames or removes a section), or null when the failure is not about it. A folder that cannot be written
 * is no held lock; but Windows answers "Permission denied" for a lock file that is just being deleted. Pure.
 */
export function configLockSaid(stderr: string, platform: Platform = hostPlatform()): 'held' | 'unsaid' | null {
  const line = stderr.split(/\r?\n/).find((l) => l.includes('could not lock config file '));
  if (!line) return null;
  if (line.endsWith(': File exists') || (platform === 'windows' && line.endsWith(': Permission denied'))) return 'held';
  return line.endsWith('config') ? 'unsaid' : null;
}

/** The lock file of the repository's config, beside the file itself when `config` is a link. */
async function configLockPath(cwd: string): Promise<string> {
  const common = (await git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'], { allowFail: true })).trim() || join(cwd, '.git');
  const config = join(common, 'config');
  try {
    return `${realpathSync(config)}.lock`;
  } catch {
    return `${config}.lock`;
  }
}

const canWrite = (path: string): Promise<boolean> => access(path, constants.W_OK).then(() => true, () => false);

async function isHeld(cwd: string, error: unknown): Promise<boolean> {
  const stderr = (error as { stderr?: unknown } | null)?.stderr;
  const said = typeof stderr === 'string' ? configLockSaid(stderr) : null;
  return said === 'held' || (said === 'unsaid' && (await canWrite(dirname(await configLockPath(cwd)))));
}

function stillLocked(cwd: string, lock: string, waitMs: number): ConfigLocked {
  const seconds = Math.max(1, Math.round(waitMs / 1000));
  return new ConfigLocked(`The git settings of ${cwd} could not be written: their lock file ${lock} was there for more than ${seconds} second${seconds === 1 ? '' : 's'}. A command running in another session of this repository can hold it until it ends, and so can another git command. Only when no session is running a command there and no git is: the file was left behind, and you can remove it.`);
}

/**
 * `attempt`, made again while it fails because another holds the config's lock. It must be safe to make again after such
 * a failure, and reject with git's own error (`stderr`, in English). Any other failure is thrown at once, as it is.
 */
export async function whileConfigLocked<T>(cwd: string, attempt: () => Promise<T>, { waitMs = WAIT_MS }: ConfigWait = {}): Promise<T> {
  const until = performance.now() + waitMs;
  for (let pause = FIRST_PAUSE_MS; ; pause = Math.min(pause * 2, LONGEST_PAUSE_MS)) {
    try {
      return await attempt();
    } catch (error) {
      if (!(await isHeld(cwd, error))) throw error;
      const left = until - performance.now();
      if (left <= 0) throw stillLocked(cwd, await configLockPath(cwd), waitMs);
      // Uneven, so that several waiting for one lock do not all come back at the same moment.
      await sleep(Math.min(left, pause * (0.5 + Math.random() / 2)));
    }
  }
}

/** Sets one value in the repository's config. */
export async function writeConfig(cwd: string, key: string, value: string, wait?: ConfigWait): Promise<void> {
  const args = ['config', key, value];
  try {
    await whileConfigLocked(cwd, () => runGit(cwd, args, GIT_IN_ENGLISH), wait);
  } catch (error) {
    throw error instanceof ConfigLocked ? error : gitRefusal(cwd, args, error);
  }
}

interface PutOff {
  cwd: string;
  what: string;
  attempt: () => Promise<void>;
}

/** What waits for a config's lock, by what it settles: a later write of the same thing takes the place of an earlier one. */
const putOff = new Map<string, PutOff>();
let pause = PUT_OFF_FIRST_MS;

const lateWrites = new Runner({
  name: 'git-config-put-off', failure: 'could not write git settings that were put off', registry: null,
  pass: () => inBackground(async () => {
    for (const [key, item] of [...putOff]) {
      // Its repository or worktree is gone. A lock that is there is seen without starting git.
      if (!existsSync(item.cwd)) putOff.delete(key);
      else if (!existsSync(await configLockPath(item.cwd))) await tryPutOff(key, item);
    }
    if (putOff.size === 0) return;
    pause = Math.min(pause * 2, PUT_OFF_LONGEST_MS);
    lateWrites.later(pause, undefined, { retry: true });
  }),
});

async function tryPutOff(key: string, item: PutOff): Promise<void> {
  try {
    await whileConfigLocked(item.cwd, item.attempt, { waitMs: 0 });
  } catch (error) {
    if (error instanceof ConfigLocked) return;
    notWritten(item.what, error);
  }
  if (putOff.get(key) === item) putOff.delete(key);
}

const notWritten = (what: string, error: unknown): void => console.error(`[kestrel] could not ${what}:`, error instanceof Error ? error.message : error);

/**
 * Bookkeeping in the config that nothing a person asked for may fail over: written now, or, while the lock stays, put off
 * and written once it is gone (as long as this Kestrel runs). Never throws; what fails is logged. `attempt` is made again
 * any time later, so it looks at the repository first and does nothing when that has moved on; it rejects as
 * `whileConfigLocked` needs. `what` finishes "could not …".
 */
export async function writeWhenFree(cwd: string, key: string, what: string, attempt: () => Promise<void>, wait?: ConfigWait): Promise<void> {
  const id = JSON.stringify([cwd, key]);
  putOff.delete(id);
  try {
    await whileConfigLocked(cwd, attempt, wait);
  } catch (error) {
    notWritten(what, error);
    if (!(error instanceof ConfigLocked)) return;
    putOff.set(id, { cwd, what, attempt });
    pause = PUT_OFF_FIRST_MS;
    lateWrites.later(pause, undefined, { retry: true });
  }
}
