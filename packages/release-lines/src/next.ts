// What version a cut proposes, and whether a version someone chose may be cut. A release line proposes its next
// patch, or its first release while it still carries the older version it was branched with; the develop line proposes
// its next prerelease (without a prerelease label, its next minor release) and starting a new line. The one definition
// the dialogs show and the computer holding the checkout enforces.
// Generic semver: no project's own numbering. Pure.

import { lineBranch, lineBranchProblem, tagForProblem } from './pattern.ts';
import { compareVersions, formatVersion, parseVersion, prereleaseOf, releaseOf, sameLine, type LineNumbers, type Version } from './semver.ts';
import { cutBranchProblem } from './backport.ts';
import { accept, refuse, type Result } from './result.ts';

/** The line a cut is on: a release line by its numbers, or the develop line. */
export type CutLine = { readonly kind: 'release'; readonly major: number; readonly minor: number } | { readonly kind: 'develop' };

export type Proposal =
  | { readonly kind: 'patch' | 'prerelease' | 'first-prerelease'; readonly version: string }
  /** The x.y.0 of a release line whose branch still says the older version of another line it was started from. */
  | { readonly kind: 'first-release'; readonly version: string }
  /** The develop line's next stable release, in a project that cuts no prereleases. */
  | { readonly kind: 'next-release'; readonly version: string }
  /** A new release line cut from the develop branch, and the version it starts at. */
  | { readonly kind: 'start-line'; readonly version: string; readonly line: LineNumbers & { readonly branch: string } };

export interface NextSettings {
  readonly branchPattern: string;
  /** The develop line's prerelease label; empty when the project cuts no prereleases. */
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

/**
 * The x.y.0 the next release line starts at: the one the develop line's prerelease leads to, or the next minor. A line
 * that exists already has its own releases, so the first free minor after it is taken. Null past the numbers a version
 * can hold.
 */
function nextStable(current: Version, existing: readonly LineNumbers[]): Version | null {
  const taken = new Set(existing.filter(l => l.major === current.major).map(l => l.minor));
  let minor = current.prerelease.length && current.patch === 0 ? current.minor : plusOne(current.minor);
  while (minor !== null && taken.has(minor)) minor = plusOne(minor);
  return minor === null ? null : version(current.major, minor, 0);
}

function startLineProposal(start: Version, settings: NextSettings): Proposal {
  const line = { major: start.major, minor: start.minor };
  return { kind: 'start-line', version: formatVersion(start), line: { ...line, branch: lineBranch(settings.branchPattern, line) } };
}

/** The stable version a project without prereleases cuts next on develop: what its prerelease leads to, else the next minor. */
function nextRelease(current: Version, stable: Version | null, existing: readonly LineNumbers[]): Proposal | null {
  const next = current.prerelease.length && !existing.some(l => sameLine(current, l)) ? releaseOf(current) : stable;
  return next && { kind: 'next-release', version: formatVersion(next) };
}

function developProposals(current: Version, settings: NextSettings, existing: readonly LineNumbers[]): readonly Proposal[] {
  const stable = nextStable(current, existing);
  const cut = settings.prerelease ? prereleaseProposal(current, settings.prerelease) : nextRelease(current, stable, existing);
  return [cut, stable && startLineProposal(stable, settings)].filter((p): p is Proposal => p !== null);
}

/** Whether the line still says the older version of another line it was branched with: its first release is x.y.0. */
const awaitsFirstRelease = (current: Version, line: LineNumbers): boolean => !sameLine(current, line) && compareVersions(current, version(line.major, line.minor, 0)) < 0;

function releaseLineProposal(current: Version, line: LineNumbers, settings: NextSettings): Result<Proposal> {
  if (awaitsFirstRelease(current, line)) return accept({ kind: 'first-release', version: formatVersion(version(line.major, line.minor, 0)) });
  if (!sameLine(current, line)) return refuse(notOfLine(current, line, settings));
  if (current.prerelease.length) return accept({ kind: 'patch', version: formatVersion(releaseOf(current)) });
  const nextPatch = plusOne(current.patch);
  if (nextPatch === null) return refuse(`${formatVersion(current)} is the highest patch a version can count to exactly. Choose the next version by hand.`);
  return accept({ kind: 'patch', version: formatVersion(version(current.major, current.minor, nextPatch)) });
}

/**
 * The versions a cut on `line` proposes, given the version the line says now. `existingLines` are the release lines
 * the project has, so neither starting one that exists nor a stable develop version of it is proposed. A release line
 * that still says an older version of another line proposes its x.y.0. Refused when `current` is not semver, or is a
 * newer version of another line. `settings.branchPattern` must be valid.
 */
export function nextVersions(current: string, line: CutLine, settings: NextSettings, existingLines: readonly LineNumbers[] = []): Result<readonly Proposal[]> {
  const parsed = parseVersion(current);
  if (!parsed.ok) return parsed;
  if (line.kind === 'develop') return accept(developProposals(parsed.value, settings, existingLines));
  const next = releaseLineProposal(parsed.value, line, settings);
  return next.ok ? accept([next.value]) : next;
}

/**
 * The version a backport's patch bump sets on a release line, or why there is none. Only a stable version of the line
 * is patched. From another line's version, or a prerelease, the next one is a stable release a person cuts, never the
 * side effect of shipping one change.
 */
export function patchBumpVersion(current: string, line: LineNumbers, settings: NextSettings): Result<string> {
  const next = nextVersions(current, { kind: 'release', major: line.major, minor: line.minor }, settings);
  if (!next.ok) return next;
  const [proposal] = next.value;
  const now = parseVersion(current);
  if (now.ok && !now.value.prerelease.length && sameLine(now.value, line)) return accept(proposal!.version);
  return refuse(`${lineBranch(settings.branchPattern, line)} still says ${current}, so it has no release to patch. Backport without the patch bump, or cut ${proposal!.version} on it first.`);
}

export interface CutRules extends NextSettings {
  /** The tag pattern when the project's versions are tags: the tag of the chosen version must be one git can store. */
  readonly tagPattern?: string;
}

function developCutProblem(chosen: Version, current: Version | null, settings: NextSettings): string | null {
  if (!settings.prerelease || chosen.prerelease.length) return null;
  const example = current && prereleaseProposal(current, settings.prerelease);
  return `Only prereleases are cut on the development branch: choose one${example ? ` such as ${example.version}` : ''}, or start a release line for ${formatVersion(chosen)}.`;
}

/**
 * Why `chosen` cannot be cut on `line`, whose version is `current` (null when the line has none yet), or null when it
 * can: it must be semver and newer than `current`; on a release line a version of that line, whose branch does not say
 * a newer version of another; on the develop line of a project with a prerelease label, a prerelease.
 */
export function cutVersionProblem(chosen: string, current: string | null, line: CutLine, rules: CutRules): string | null {
  const textProblem = cutVersionTextProblem(chosen);
  if (textProblem) return textProblem;
  const parsed = parseVersion(chosen);
  if (!parsed.ok) return parsed.reason;
  const tagProblem = rules.tagPattern === undefined ? null : tagForProblem(rules.tagPattern, parsed.value);
  if (tagProblem) return tagProblem;
  if (line.kind === 'release' && !sameLine(parsed.value, line)) return `${chosen} is not a version of this line: choose a ${lineName(line)}.x version.`;
  const now = current === null ? null : parseVersion(current);
  if (now && !now.ok) return `The line says ${JSON.stringify(current)}, which is not a version, so there is nothing to compare ${chosen} with. Fix the version on the line first.`;
  if (line.kind === 'release' && now && !sameLine(now.value, line) && !awaitsFirstRelease(now.value, line)) return notOfLine(now.value, line, rules);
  const developProblem = line.kind === 'develop' ? developCutProblem(parsed.value, now?.value ?? null, rules) : null;
  if (developProblem) return developProblem;
  return now && compareVersions(parsed.value, now.value) <= 0 ? `Choose a version newer than ${formatVersion(now.value)}.` : null;
}

/** The branch of the release line `chosen` belongs to under `branchPattern`, or why there is none. */
export function startLineBranch(chosen: string, branchPattern: string): Result<string> {
  const parsed = parseVersion(chosen);
  if (!parsed.ok) return parsed;
  const problem = lineBranchProblem(branchPattern, parsed.value);
  return problem ? refuse(problem) : accept(lineBranch(branchPattern, parsed.value));
}

/**
 * Why a release line cannot start at `chosen`, or null when it can: a stable x.y.0 (a branch records only major and
 * minor), of a line the project does not have, newer than `current`, the version the new branch will say, since its
 * first cut could not succeed otherwise. `current` is null when there is none to compare with.
 */
export function startVersionProblem(chosen: string, current: string | null, branchPattern: string, existingLines: readonly LineNumbers[] = []): string | null {
  const textProblem = cutVersionTextProblem(chosen);
  if (textProblem) return textProblem;
  const parsed = parseVersion(chosen);
  if (!parsed.ok) return parsed.reason;
  const v = parsed.value;
  if (v.patch !== 0 || v.prerelease.length || v.build.length) return `A release line starts at a stable version ending in .0, such as ${v.major}.${v.minor}.0.`;
  const branch = startLineBranch(chosen, branchPattern);
  if (!branch.ok) return branch.reason;
  if (existingLines.some(l => sameLine(v, l))) return `${branch.value} already exists. Choose another major or minor version.`;
  if (current === null) return null;
  const now = parseVersion(current);
  if (!now.ok) return `The development branch says ${JSON.stringify(current)}, which is not a version, so there is nothing to compare ${chosen} with. Fix the version there first.`;
  return compareVersions(v, now.value) > 0 ? null : `Choose a version newer than ${formatVersion(now.value)}, the version on the development branch.`;
}

/** Why `version` cannot be cut at all, on any line (not semver, or not usable in the cut's branch name), or null. */
export const cutVersionTextProblem = (version: string): string | null => (version === '' ? 'Enter a version, such as 1.4.0.' : cutBranchProblem(version));
