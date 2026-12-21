// The one place a worker node puts its git settings (shared/node-git.ts) into the environment its git and its
// sessions' agents run in: at start (run.ts) and whenever `kestrel node git` is done (the socket's `git`). The
// environment is the server's own (process.env in a running node), changed in place so every holder of it (git.ts,
// each agent's adapter) sees the change. Nothing is written into the user's git configuration.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { hostPlatform } from '@kestrel/agent-host/host';
import type { Platform } from '@kestrel/agent-contract/shared/platform';
import type { KestrelKind } from '@kestrel/agent-contract/shared/host-kind';
import { gitSshWrapper, identityIncludes, pathWithFirst, isKestrelGitEnvKey, kestrelGitEnv, nodeGitPaths, parseNodeGitSettings, withKestrelGitEnv, type NodeGitPaths, type NodeGitSettings } from '@kestrel/agent-contract/shared/node-git';

type Env = Record<string, string | undefined>;

/** What `kestrel node git` kept, read now. Never throws: a missing or broken file is no settings. */
export function readNodeGitSettings(dataDir: string): NodeGitSettings {
  try {
    return parseNodeGitSettings(readFileSync(nodeGitPaths(dataDir).settings, 'utf8'));
  } catch {
    return parseNodeGitSettings(null);
  }
}

/** Whether the node has its own key that its git uses: made by `kestrel node git` and kept in its settings (as `kestrelGitEnv` decides). */
export function nodeKeyReady(dataDir: string, keyIsThere: (path: string) => boolean = existsSync): boolean {
  return keyIsThere(nodeGitPaths(dataDir).key) && readNodeGitSettings(dataDir).key !== null;
}

/** Writes each host's identity file (`identityIncludes`), mode 600, and removes those of hosts that no longer have one. */
export function writeIdentityIncludes(settings: NodeGitSettings, paths: NodeGitPaths): void {
  const files = identityIncludes(settings, paths);
  if (files.length > 0) mkdirSync(paths.identity, { recursive: true, mode: 0o700 });
  const keep = new Set(files.map((f) => f.path));
  for (const file of files) {
    const was = existsSync(file.path) ? readFileSync(file.path, 'utf8') : null;
    if (was !== file.text) writeFileSync(file.path, file.text, { mode: 0o600 });
  }
  if (!existsSync(paths.identity)) return;
  for (const name of readdirSync(paths.identity)) if (!keep.has(join(paths.identity, name))) rmSync(join(paths.identity, name), { force: true });
}

/**
 * Writes the `ssh` git's calls go through on a node (`gitSshWrapper`), mode 700, when the node has its key; removes it
 * when it has none. Windows has no such sandbox and no POSIX shell to run it: nothing there. Whether it is there now.
 */
export function writeSshWrapper(paths: NodeGitPaths, hasKey: boolean, platform: Platform = hostPlatform()): boolean {
  const file = join(paths.sshBin, 'ssh');
  if (!hasKey || platform === 'windows') {
    rmSync(paths.sshBin, { recursive: true, force: true });
    return false;
  }
  const text = gitSshWrapper(paths);
  mkdirSync(paths.sshBin, { recursive: true, mode: 0o700 });
  if (!existsSync(file) || readFileSync(file, 'utf8') !== text) writeFileSync(file, text, { mode: 0o700 });
  chmodSync(file, 0o700);
  return true;
}

/** Puts the node's git settings into `env`, in place, taking away what it set before. Answers the names now set. */
export function applyNodeGitEnv(env: Env, dataDir: string, kind: KestrelKind, keyIsThere: (path: string) => boolean = existsSync): string[] {
  const paths = nodeGitPaths(dataDir);
  const settings = readNodeGitSettings(dataDir);
  if (kind === 'node') {
    writeIdentityIncludes(settings, paths);
    writeSshWrapper(paths, keyIsThere(paths.key) && settings.key !== null);
  }
  const next = withKestrelGitEnv(env, kestrelGitEnv(kind, settings, paths, keyIsThere(paths.key)));
  for (const key of Object.keys(env)) if (isKestrelGitEnvKey(key)) delete env[key];
  Object.assign(env, next);
  return Object.keys(env).filter(isKestrelGitEnvKey).sort();
}

/**
 * The git environment of one session's agent: the node's, with the commit identity of the host of the session's own
 * repository (`kestrelGitEnv`). Read from the settings file each time a session starts or resumes, so a change made by
 * `kestrel node git` holds from the next turn. With the node's key, its `ssh` wrapper's folder first on PATH
 * (`gitSshWrapper`), so git keeps the node's key where the agent's sandbox replaces `GIT_SSH_COMMAND`; a project's own
 * PATH keeps it first too (`withProjectEnv`). The app: nothing.
 */
export function sessionGitEnv(dataDir: string, kind: KestrelKind, repoHost: string | null, keyIsThere: (path: string) => boolean = existsSync,
  basePath: string | undefined = process.env.PATH, platform: Platform = hostPlatform()): Record<string, string> {
  if (kind !== 'node') return {};
  const paths = nodeGitPaths(dataDir);
  const settings = readNodeGitSettings(dataDir);
  const env = kestrelGitEnv(kind, settings, paths, keyIsThere(paths.key), repoHost);
  if (!env.GIT_SSH_COMMAND || !writeSshWrapper(paths, true, platform)) return env;
  return { ...env, PATH: pathWithFirst(paths.sshBin, basePath, delimiter) };
}

/**
 * A session's environment: its git variables (`sessionGitEnv`) under the project's own, the person's choice winning,
 * except that a project PATH keeps the node's ssh wrapper folder at its start, or git there would lose the node's key.
 */
export function withProjectEnv(gitEnv: Record<string, string>, projectEnv: Record<string, string>): Record<string, string> {
  const env = { ...gitEnv, ...projectEnv };
  const wrapper = gitEnv.PATH?.split(delimiter)[0];
  return wrapper && projectEnv.PATH !== undefined ? { ...env, PATH: pathWithFirst(wrapper, projectEnv.PATH, delimiter) } : env;
}
