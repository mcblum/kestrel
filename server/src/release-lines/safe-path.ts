// Writing inside a release worktree without following links (review round 1, finding 1): a version file or notes path
// from a project's settings is walked component by component with lstat, so a checked-in symlink (in the file or any
// folder above it) or a path that leaves the worktree is refused before anything is written.
import { lstat, mkdir } from 'node:fs/promises';
import { isAbsolute, join, normalize, sep } from 'node:path';
import { Refused } from '@kestrel/agent-contract/core';

const outside = (rel: string): string => `${rel} is not a path inside the project, so Kestrel does not write it.`;
const linked = (rel: string, part: string): string => `${part} in ${rel} is a symbolic link, so Kestrel does not write through it. Keep the release files as plain files in the repository.`;

function partsOf(rel: string): string[] {
  const norm = normalize(rel);
  if (!rel || isAbsolute(rel) || norm.startsWith('..') || norm.split(sep).includes('..')) throw new Refused(outside(rel));
  return norm.split(sep).filter((p) => p && p !== '.');
}

const statOf = (path: string) => lstat(path).catch((error: NodeJS.ErrnoException) => (error.code === 'ENOENT' ? null : Promise.reject(error)));

/** The absolute path of an existing regular file `rel` inside `worktree`, a checkout of `branch`, no part of it a link. */
export async function regularFileIn(worktree: string, rel: string, branch: string): Promise<string> {
  const parts = partsOf(rel);
  let at = worktree;
  for (const [i, part] of parts.entries()) {
    at = join(at, part);
    const stat = await statOf(at);
    if (!stat) throw new Refused(`There is no ${rel} on ${branch}, so Kestrel cannot write its version.`);
    if (stat.isSymbolicLink()) throw new Refused(linked(rel, parts.slice(0, i + 1).join('/')));
    if (i < parts.length - 1 ? !stat.isDirectory() : !stat.isFile()) throw new Refused(`${rel} is not a plain file on ${branch}, so Kestrel cannot write its version.`);
  }
  return at;
}

/**
 * Where a new file `rel` goes inside `worktree`: its folders made one at a time, none of them a link. Null when the
 * file is there already (a stub is never overwritten); refused when it is there as anything but a plain file.
 */
export async function newFileIn(worktree: string, rel: string): Promise<string | null> {
  const parts = partsOf(rel);
  let at = worktree;
  for (const [i, part] of parts.entries()) {
    at = join(at, part);
    const last = i === parts.length - 1;
    const stat = await statOf(at);
    if (stat?.isSymbolicLink()) throw new Refused(linked(rel, parts.slice(0, i + 1).join('/')));
    if (last) {
      if (!stat) return at;
      if (stat.isFile()) return null;
      throw new Refused(`${rel} is there but not a plain file, so Kestrel does not write it.`);
    }
    if (!stat) await mkdir(at);
    else if (!stat.isDirectory()) throw new Refused(`${parts.slice(0, i + 1).join('/')} in ${rel} is not a folder, so Kestrel does not write there.`);
  }
  return at;
}
