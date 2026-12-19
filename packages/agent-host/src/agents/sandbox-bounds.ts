import { realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Bounds } from '@kestrel/agent-contract/sandbox-allow/match';
import type { SandboxAllowEntry } from '@kestrel/agent-contract/shared/sandbox-allow';
import { worktreeRepo } from '../worktree-repo.ts';
import type { StartOptions } from '@kestrel/agent-contract';

export type Confined = Pick<StartOptions, 'directory' | 'permission' | 'confineShell' | 'sandboxAllow' | 'commitSigning' | 'sandboxSupport' | 'protectedFiles'>;

/** The temporary folders, which the sandbox's own rules let commands write. Windows has no /tmp. */
const TEMP_FOLDERS = [...new Set([...(process.platform === 'win32' ? [] : ['/tmp', '/private/tmp']), tmpdir(), realpathSync(tmpdir())])];

/** The folders the user put on the always-allowed list, by access (Settings → Workflow). */
export function allowedFolders(entries: readonly SandboxAllowEntry[]): { read: string[]; write: string[] } {
  const folders = entries.flatMap((e) => (e.kind === 'folder' ? [e] : []));
  return { read: folders.map((f) => f.path), write: folders.filter((f) => f.access === 'read-write').map((f) => f.path) };
}

/** The folders a session's own commands write in: its folder and, for a worktree, its repository's `.git`. */
export function ownFolders(directory: string, repoOf: (worktree: string) => string | null): string[] {
  const repo = repoOf(directory);
  return [directory, ...(repo ? [join(repo, '.git')] : [])];
}

/** Where a command's path arguments may point for it to be covered by a command entry (sandbox-allow/match.ts). */
export function sandboxBounds(opts: Confined, repoOf: (worktree: string) => string | null = worktreeRepo, home: string = homedir()): Bounds {
  const listed = allowedFolders(opts.sandboxAllow?.entries() ?? []);
  return { cwd: opts.directory, home, folders: [...ownFolders(opts.directory, repoOf), ...TEMP_FOLDERS, ...listed.write] };
}
