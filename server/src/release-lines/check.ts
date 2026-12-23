// The version check before settings are saved (release-lines-plan.md, B.13): the unsaved source is tried on the project
// as the host has it now. A version file or command is read, written and read back in a scratch copy of the develop
// branch; for tags the check says which tag a release would create, and pushes nothing. Nothing is saved, and a source
// that does not work is refused with what to change.
import { Refused } from '@kestrel/agent-contract/core';
import { VERSION_FIELD, type ReleaseLineConfig, type SourceCheck, type SourceCheckRequest } from '@kestrel/agent-contract/projects';
import { listLines, nextNumbered, nextVersions, releaseLineConfigProblem, releaseLineOf, tagForText, todayOf, type CutLine, type NextSettings } from '@kestrel/release-lines';
import { commitOf, developBranchOf, fetchOriginOrRefuse, onHost, publishTo, remoteBranches, remoteRef, repoGit, type RepoGit } from './git.ts';
import type { ProjectVersions } from './project-versions.ts';
import { refuseTag, tagRef } from './tag-rules.ts';
import { versionOfLine } from './versions.ts';
import { noDevelopBranch } from './views.ts';

export interface CheckDeps {
  checkout(projectId: string): Promise<{ projectId: string; path: string }>;
  baseBranch(projectId: string): Promise<string>;
  versions: ProjectVersions;
}

/** The version a line with no tag yet is tested with. */
const firstVersion = (line: CutLine, prerelease: string): string =>
  line.kind === 'release' ? `${line.major}.${line.minor}.0` : line.kind === 'develop' && prerelease ? `1.0.0-${prerelease}.1` : '1.0.0';

/** The version the test writes after `current`: the next one, as far as Kestrel can tell; null when it cannot. */
export function testVersionAfter(current: string, line: CutLine = { kind: 'fixed' }, settings: NextSettings = { branchPattern: 'stable', prerelease: '' }): string | null {
  const next = nextVersions(current, line, settings);
  if (!next.ok) throw new Refused(next.reason);
  const cut = next.value.find((p) => p.kind !== 'start-line');
  if (cut) return cut.version;
  // Today's date is already the version: any later day tests the format as well.
  const now = new Date();
  return nextNumbered(current, todayOf(new Date(now.getFullYear(), now.getMonth() + 1, now.getDate())));
}

export const sameTestValue = (value: string): string => `The test needs a version other than ${value}, the current one.`;

export async function checkSource(deps: CheckDeps, req: SourceCheckRequest): Promise<SourceCheck> {
  const problem = releaseLineConfigProblem(req.config);
  if (problem) throw new Refused(problem);
  const checkout = await deps.checkout(req.projectId);
  const git = repoGit(checkout.path);
  await fetchOriginOrRefuse(git, 'test the version source');
  const develop = await developBranchOf(git, req.config.developBranch, await deps.baseBranch(checkout.projectId));
  const tip = await commitOf(git, remoteRef(develop));
  if (!tip) throw new Refused(noDevelopBranch(develop));
  if (req.config.version.from === 'tag') return checkTags(git, req.config, req.config.version.pattern, develop, tip, req.testValue);
  const choose = (current: string): string | null => {
    const test = testVersionAfter(current) ?? req.testValue ?? null;
    if (test === current) throw new Refused(sameTestValue(current));
    return test;
  };
  const tried = await deps.versions.prepare(checkout.path, tip, req.config.version, req.config.notes, choose, { branch: develop, outcome: 'Nothing was saved.' });
  if (tried.version === null) return { state: 'needs-value', branch: develop, commit: tip, current: tried.current };
  return { state: 'passed', branch: develop, commit: tip, current: tried.current, test: tried.version, files: tried.files };
}

/** Tags are read where releases come from: the newest release line, or the develop branch while there is none. */
async function checkTags(git: RepoGit, config: ReleaseLineConfig, pattern: string, develop: string, tip: string, given: string | undefined): Promise<SourceCheck> {
  const newest = listLines(config.branchPattern, await remoteBranches(git)).find((l) => l.branch !== develop);
  const branch = newest?.branch ?? develop;
  const commit = newest ? ((await commitOf(git, remoteRef(branch))) ?? tip) : tip;
  const target = newest ? releaseLineOf(config.branchPattern, branch) : null;
  const line: CutLine = target ?? { kind: 'develop' };
  const { version: current } = await versionOfLine(git, commit, branch, config.version, target, async () => null);
  const test = given ?? (current === null ? firstVersion(line, config.prerelease) : testVersionAfter(current, line, config));
  if (test === null) return { state: 'needs-value', branch, commit, current };
  if (test === current) throw new Refused(sameTestValue(test));
  const tag = tagForText(pattern, test);
  if (!tag.ok) throw new Refused(tag.reason);
  // Asked of the host itself: a tag on another branch, or one never fetched, stops a release just the same.
  const taken = await onHost(git, await publishTo(git), tag.value, branch);
  if (taken.tag) return { state: 'needs-value', branch, commit, current, taken: tag.value };
  // Kestrel's own pick is in the way of a tag only this checkout has: another value may do. One a person gave is refused below, as a cut is.
  if (given === undefined && (await commitOf(git, tagRef(tag.value)))) return { state: 'needs-value', branch, commit, current, local: tag.value };
  // Exactly what a cut of it would be held to. A value of Kestrel's own picking that will not do is asked for instead.
  const refused = await refuseTag(git, config, pattern, { branch, target, tip: commit }, { version: test, tag: tag.value, sha: commit }).then(() => null, (error: unknown) => error);
  if (refused && given === undefined && refused instanceof Refused && refused.field === VERSION_FIELD) return { state: 'needs-value', branch, commit, current };
  if (refused) throw refused;
  return { state: 'passed', branch, commit, current, test, files: [], tag: tag.value };
}
