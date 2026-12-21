// How long the probe's answer (is OpenCode installed, can it run a model, which models: connect.ts) is kept. Each probe
// starts an `opencode serve`, and every start of OpenCode 1.14 costs seconds and leaves a native library behind in the
// temp folder (temp.ts), so it is not asked on a clock. The answer follows only what it depends on: which program it is
// (its path, modification time and size) and OpenCode's own sign-in and configuration files (their modification times
// and sizes), so signing in, signing out, installing, upgrading or editing the configuration is seen at the next ask.
// What those files cannot show (a provider's key revoked on its side, a newer model catalogue) is caught by asking
// again after `STABLE_MS` at most. A failure that is not one of those answers (another OpenCode program still starting,
// a timeout) is asked again after `RETRY_MS`, as before.
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { findOpencode } from './binary.ts';
import { opencodeDataFolder } from './one-at-a-time.ts';
import { binaryStamp } from '@kestrel/agent-host/agents/find-program';
import { OpencodeUnavailable } from './process.ts';
import { configFiles } from './user-config.ts';

type Env = Record<string, string | undefined>;

/** The longest a settled answer is kept: a model catalogue or a revoked key is seen within half an hour. */
export const STABLE_MS = 30 * 60_000;
/** How soon an answer that was a passing failure is asked again. */
export const RETRY_MS = 60_000;

const fileStamp = (path: string): string => {
  try {
    const stat = statSync(path);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return '-';
  }
};

/** Everything the probe's answer depends on that can change while Kestrel runs, as one string. */
export function probeStamp(env: Env, directory: string, find: (env: Env) => string | null = findOpencode): string {
  const binary = find(env);
  const files = [join(opencodeDataFolder(env), 'auth.json'), ...configFiles(directory, env)];
  return [binary ? binaryStamp(binary) : 'none', ...files.map((f) => `${f}=${fileStamp(f)}`)].join('\n');
}

/** Whether a failed probe is an answer about OpenCode itself (not installed, not signed in) rather than a passing failure. */
const settledFailure = (error: unknown): boolean => error instanceof OpencodeUnavailable;

export interface ProbeCacheOptions {
  now?: () => number;
  stableMs?: number;
  retryMs?: number;
}

/** Keeps one answer of `ask` while `stamp` reads the same and it is not too old. `clear` forgets it. */
export function probeCache<T>(ask: () => Promise<T>, stamp: () => string, options: ProbeCacheOptions = {}): { get(): Promise<T>; clear(): void } {
  const now = options.now ?? Date.now;
  const stableMs = options.stableMs ?? STABLE_MS;
  const retryMs = options.retryMs ?? RETRY_MS;
  let held: { at: number; stamp: string; keepMs: number; result: Promise<T> } | null = null;
  return {
    get() {
      const current = stamp();
      if (held && held.stamp === current && now() - held.at <= held.keepMs) return held.result;
      const result = ask();
      const entry = { at: now(), stamp: current, keepMs: stableMs, result };
      held = entry;
      result.catch((error: unknown) => {
        if (!settledFailure(error)) entry.keepMs = retryMs;
      });
      return result;
    },
    clear() {
      held = null;
    },
  };
}
