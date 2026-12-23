// The release notes file a cut starts (release-lines-plan.md, B.6): whether one is due, and
// where it goes.
import { writeFile } from 'node:fs/promises';
import type { ReleaseLineConfig } from '@kestrel/agent-contract/projects';
import { notesFileFor } from '@kestrel/release-lines';
import { newFileIn } from './safe-path.ts';

/** The notes file a cut of `version` starts, its place checked and not there yet; null when none is due. */
export async function notesStub(worktree: string, notes: ReleaseLineConfig['notes'], version: string): Promise<{ write(): Promise<string> } | null> {
  const path = notesFileFor(notes, version);
  const at = path ? await newFileIn(worktree, path) : null;
  if (!path || !at) return null;
  return { write: async () => (await writeFile(at, `# ${version}\n`, { flag: 'wx' }), path) };
}
