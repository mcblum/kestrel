// How this computer reads and writes a project's version (release-lines-plan.md, B.13), put together once for every use:
// scratch copies, the project's own commands, and the versions those commands gave.
import { createHash } from 'node:crypto';
import type { ReleaseLineConfig } from '@kestrel/agent-contract/projects';
import type { CommandSource } from '@kestrel/release-lines';
import { VersionCommands } from './commands.ts';
import { prepareVersion, readVersionAt, type PrepareDeps, type PreparedVersion, type PrepareWords, type WrittenSource } from './prepare.ts';
import { repoGit } from './git.ts';
import { copiedRefs, ScratchTrees } from './scratch.ts';
import { VersionReads } from './version-reads.ts';
import type { ReadCommand } from './versions.ts';

export class ProjectVersions {
  private readonly deps: PrepareDeps;
  readonly reads: VersionReads;

  constructor(scratchDir: string, commands: VersionCommands = new VersionCommands()) {
    this.deps = { scratch: new ScratchTrees(scratchDir), commands };
    this.reads = new VersionReads((repo, sha, source) => readVersionAt(this.deps, repo, sha, source), async (repo) => createHash('sha256').update(await copiedRefs(repoGit(repo))).digest('hex'));
  }

  /** The read command of `source`, for lines of the repository at `repo`: `wait` for it, or `peek` at what is known. */
  command(repo: string, source: { from: string }, how: 'wait' | 'peek'): ReadCommand {
    return async (sha) => (source.from !== 'commands' ? null : how === 'wait' ? this.reads.read(repo, sha, source as CommandSource) : this.reads.peek(repo, sha, source as CommandSource));
  }

  /** The version at `sha` written and read back in a scratch copy (prepare.ts). `says`: what a refusal names. */
  prepare(repo: string, sha: string, source: WrittenSource, notes: ReleaseLineConfig['notes'], choose: (current: string) => string | null, says: PrepareWords): Promise<PreparedVersion | { current: string; version: null }> {
    return prepareVersion(this.deps, repo, sha, source, notes, choose, says);
  }

  /** Clears copies a stopped Kestrel left behind. */
  sweep(): Promise<void> {
    return this.deps.scratch.sweep();
  }

  settled(): Promise<void> {
    return this.reads.settled();
  }
}
