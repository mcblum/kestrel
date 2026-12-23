// What version a cut proposes, and whether a version someone chose may be cut. A release line proposes its next
// patch; the develop line proposes its next prerelease (or the first one of the next minor) and starting a new line.
// Generic semver: no project's own numbering. Pure.

import { lineBranch, tagForProblem } from './pattern.ts';
import { compareVersions, formatVersion, parseVersion, prereleaseOf, releaseOf, sameLine, type LineNumbers, type Version } from './semver.ts';
import { cutBranchProblem } from './backport.ts';
import { accept, refuse, type Result } from './result.ts';

/** The line a cut is on: a release line by its numbers, or the develop line. */
export type CutLine = { readonly kind: 'release'; readonly major: number; readonly minor: number } | { readonly kind: 'develop' };

export type Proposal =
  | { readonly kind: 'patch' | 'prerelease' | 'first-prerelease'; readonly version: string }
  /** A new release line cut from the develop branch, and the version it starts at. */
  | { readonly kind: 'start-line'; readonly version: string; readonly line: LineNumbers & { readonly branch: string } };

export interface NextSettings {
  readonly branchPattern: string;
  readonly prerelease: string;
}

const lineName = (line: LineNumbers): string => `${line.major}.${line.minor}`;
const version = (major: number, minor: number, patch: number, prerelease: Version['prerelease'] = []): Version => ({ major, minor, patch, prerelease, build: [] });

function notOfLine(current: Version, line: LineNumbers, settings: NextSettings): string {
  return `${lineBranch(settings.branchPattern, line)} says ${formatVersion(current)}, which is not a ${lineName(line)} version. Fix the version on the line before cutting a release.`;
}

/** n + 1, or null when that is past the numbers a version can hold exactly. */
const plusOne = (n: number): number | null => (Number.isSafeInteger(n + 1) ? n + 1 : null);

function prereleaseCandidate(current: Version, label: string): { kind: 'prerelease' | 'first-prerelease'; v: Version } | null {
  const pre = prereleaseOf(current);
  if (!current.prerelease.length) {
    const nextMinor = plusOne(current.minor);
    return nextMinor === null ? null : { kind: 'first-prerelease', v: version(current.major, nextMinor, 0, [label, 1]) };
  }
  if (pre?.label !== label) return { kind: 'first-prerelease', v: version(current.major, current.minor, current.patch, [label, 1]) };
  const nextNumber = plusOne(pre.number ?? 0);
  return nextNumber === null ? null : { kind: 'prerelease', v: version(current.major, current.minor, current.patch, [label, nextNumber]) };
}

function prereleaseProposal(current: Version, label: string): Proposal | null {
  const candidate = label ? prereleaseCandidate(current, label) : null;
  return candidate && compareVersions(candidate.v, current) > 0 ? { kind: candidate.kind, version: formatVersion(candidate.v) } : null;
}

function startLineProposal(current: Version, settings: NextSettings, existing: readonly LineNumbers[]): Proposal | null {
  const nextMinor = plusOne(current.minor);
  if (!current.prerelease.length && nextMinor === null) return null;
  const start = current.prerelease.length ? releaseOf(current) : version(current.major, nextMinor!, 0);
  const line = { major: start.major, minor: start.minor };
  if (existing.some(l => sameLine(start, l))) return null;
  return { kind: 'start-line', version: formatVersion(start), line: { ...line, branch: lineBranch(settings.branchPattern, line) } };
}

/**
 * The versions a cut on `line` proposes, given the version the line says now. `existingLines` are the release lines
 * the project has, so starting one that exists is not proposed. Refused when `current` is not semver, or is not a
 * version of the release line it is on. `settings.branchPattern` must be valid.
 */
export function nextVersions(current: string, line: CutLine, settings: NextSettings, existingLines: readonly LineNumbers[] = []): Result<readonly Proposal[]> {
  const parsed = parseVersion(current);
  if (!parsed.ok) return parsed;
  const v = parsed.value;
  if (line.kind === 'release') {
    if (!sameLine(v, line)) return refuse(notOfLine(v, line, settings));
    const nextPatch = plusOne(v.patch);
    if (!v.prerelease.length && nextPatch === null) return refuse(`${current} is the highest patch a version can count to exactly. Choose the next version by hand.`);
    const next = v.prerelease.length ? releaseOf(v) : version(v.major, v.minor, nextPatch!);
    return accept([{ kind: 'patch', version: formatVersion(next) }]);
  }
  return accept([prereleaseProposal(v, settings.prerelease), startLineProposal(v, settings, existingLines)].filter((p): p is Proposal => p !== null));
}

/**
 * Why `chosen` cannot be cut on `line`, whose version is `current` (null when the line has none yet), or null when it
 * can: it must be semver, newer than `current`, and on a release line a version of that line. With the project's
 * `tagPattern` (when its versions are tags), the tag of `chosen` must be one git can store.
 */
export function cutVersionProblem(chosen: string, current: string | null, line: CutLine, tagPattern: string | null = null): string | null {
  const textProblem = cutVersionTextProblem(chosen);
  if (textProblem) return textProblem;
  const parsed = parseVersion(chosen);
  if (!parsed.ok) return parsed.reason;
  const tagProblem = tagPattern === null ? null : tagForProblem(tagPattern, parsed.value);
  if (tagProblem) return tagProblem;
  if (line.kind === 'release' && !sameLine(parsed.value, line)) return `${chosen} is not a version of this line: choose a ${lineName(line)}.x version.`;
  if (current === null) return null;
  const now = parseVersion(current);
  if (!now.ok) return `The line says ${JSON.stringify(current)}, which is not a version, so there is nothing to compare ${chosen} with. Fix the version on the line first.`;
  return compareVersions(parsed.value, now.value) > 0 ? null : `Choose a version newer than ${formatVersion(now.value)}.`;
}

/** Why `version` cannot be cut at all, on any line (not semver, or not usable in the cut's branch name), or null. */
export const cutVersionTextProblem = (version: string): string | null => cutBranchProblem(version);
