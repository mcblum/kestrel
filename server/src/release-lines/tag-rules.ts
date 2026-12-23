// Whether a tag may be the next release of a line (release-lines-plan.md, B.13), by what the last fetch left: the one
// definition a push goes by, first and again right before it, and the version check in the settings.
import { Refused } from '@kestrel/agent-contract/core';
import type { ReleaseLineConfig } from '@kestrel/agent-contract/projects';
import type { ReleaseCutLine } from '@kestrel/release-lines';
import { commitOf, type RepoGit } from './git.ts';
import { refuseCutVersion, versionRefused } from './version-refusal.ts';
import { tagWouldLead, versionOfLine } from './versions.ts';

export interface TagLine {
  branch: string;
  /** Null for the develop branch. */
  target: ReleaseCutLine | null;
  /** The branch's newest commit. */
  tip: string;
}

export const short = (sha: string): string => sha.slice(0, 12);
export const tagRef = (tag: string): string => `refs/tags/${tag}`;

/** Refuses a tag that is not on the host but cannot be the line's next release, though its name is free. */
export async function refuseTag(git: RepoGit, config: ReleaseLineConfig, pattern: string, line: TagLine, next: { version: string; tag: string; sha: string }): Promise<void> {
  // The line is judged by the host's tags; the checkout's own is looked at only for this name, which would mean two commits.
  const local = await commitOf(git, tagRef(next.tag));
  if (local) throw new Refused(`This checkout has a tag ${next.tag} of its own at ${short(local)} that is not on the host. Kestrel does not push or replace it: delete it (git tag --delete ${next.tag}) or choose another version.`);
  const current = await versionOfLine(git, line.tip, line.branch, { from: 'tag', pattern }, line.target, async () => null);
  refuseCutVersion(next.version, current.version, line.target ?? { kind: 'develop' }, { ...config, tagPattern: pattern, branch: line.branch });
  // The line is read by its tags again after this: a tag it would pass over leaves it saying the old version.
  if (!(await tagWouldLead(git, line.tip, pattern, line.target, next))) throw versionRefused(`After ${next.tag} at ${short(next.sha)}, ${line.branch} would still say ${current.version ?? 'an older version'}: another tag is newer, or as near to the branch's end. Choose a newer commit or another version.`);
}
