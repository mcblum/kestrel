// What version a cut proposes, and whether a version someone chose may be cut. A release line proposes its next
// patch, or its first release while it still carries the older version it was branched with; the develop line proposes
// its next prerelease (without a prerelease label, its next minor release) and starting a new line. The one definition
// the dialogs show and the computer holding the checkout enforces.
// Semver is counted here; other versions made of numbers are counted in numbered.ts, and a version Kestrel cannot order
// gets no proposal and no claim about which is newer. Generic: no project's own numbering. Pure but for the default of
// `today`, which only a dated version's suggestion uses.

import { isFixedBranch, lineBranch, lineBranchProblem, matchBranch, tagForText } from './pattern.ts';
import { compareVersions, formatVersion, parseVersion, prereleaseOf, releaseOf, sameLine, type LineNumbers, type Version } from './semver.ts';
import { newestTagByName } from './newest-tag.ts';
import { cutBranchProblem } from './backport.ts';
import { accept, refuse, type Result } from './result.ts';
import { awaitsFirstNumbered, numberedProposals } from './numbered.ts';
import { compareVersionText, numbersOf, numbersOfLine, todayOf, versionFormatOf, type Today } from './version-text.ts';

/** A release branch a cut or backport goes to: a line by its numbers, or the project's one branch, named outright. */
export type ReleaseCutLine = { readonly kind: 'release'; readonly major: number; readonly minor: number } | { readonly kind: 'fixed' };

/** The line a cut is on: a release branch, or the develop line. */
export type CutLine = ReleaseCutLine | { readonly kind: 'develop' };

/** The release line `branch` is under `pattern`, or null when it is none. */
export function releaseLineOf(pattern: string, branch: string): ReleaseCutLine | null {
  if (isFixedBranch(pattern)) return pattern === branch ? { kind: 'fixed' } : null;
  const line = matchBranch(pattern, branch);
  return line && { kind: 'release', ...line };
}

export type Proposal =
  | { readonly kind: 'patch' | 'prerelease' | 'first-prerelease'; readonly version: string }
  /** The next version made of numbers that are not semver: the next count, or today's date. */
  | { readonly kind: 'next'; readonly version: string }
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

function notOfLine(current: string, line: LineNumbers, settings: NextSettings): string {
  return `${lineBranch(settings.branchPattern, line)} says ${current}, which is not a ${lineName(line)} version. Fix its version before cutting a release.`;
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
  return [cut, stable && !isFixedBranch(settings.branchPattern) ? startLineProposal(stable, settings) : null].filter((p): p is Proposal => p !== null);
}

/** Whether the line still says the older version of another line it was branched with: its first release is x.y.0. */
const awaitsFirstRelease = (current: Version, line: LineNumbers): boolean => !sameLine(current, line) && compareVersions(current, version(line.major, line.minor, 0)) < 0;

function releaseLineProposal(current: Version, line: ReleaseCutLine, settings: NextSettings): Result<Proposal> {
  if (line.kind === 'release' && awaitsFirstRelease(current, line)) return accept({ kind: 'first-release', version: formatVersion(version(line.major, line.minor, 0)) });
  if (line.kind === 'release' && !sameLine(current, line)) return refuse(notOfLine(formatVersion(current), line, settings));
  if (current.prerelease.length) return accept({ kind: 'patch', version: formatVersion(releaseOf(current)) });
  const nextPatch = plusOne(current.patch);
  if (nextPatch === null) return refuse(`${formatVersion(current)} is the highest patch a version can count to exactly. Choose the next version by hand.`);
  return accept({ kind: 'patch', version: formatVersion(version(current.major, current.minor, nextPatch)) });
}

/**
 * Whether `current` is counted as numbers (numbered.ts) rather than semver: numbers that are not semver, and a date
 * that happens to be semver too (2026.12.9), whose next version is a day and not a next minor. A date on a numbered
 * line, or on develop with a prerelease label, keeps the semver rules those names are made of.
 */
function countsAsNumbers(current: string, line: CutLine, settings: NextSettings): boolean {
  if (!parseVersion(current).ok) return numbersOf(current) !== null;
  return versionFormatOf(current) === 'calendar' && line.kind !== 'release' && !(line.kind === 'develop' && settings.prerelease);
}

/**
 * The versions a cut on `line` proposes, given the version the line says now; none when Kestrel cannot tell what comes
 * after it (`noNextVersion` says so). `existingLines` are the release lines the project has, so neither starting one
 * that exists nor a stable develop version of it is proposed. A release line that still says an older version of
 * another line proposes its first release. Refused when the line says a newer version of another line.
 * `settings.branchPattern` must be valid.
 */
export function nextVersions(current: string, line: CutLine, settings: NextSettings, existingLines: readonly LineNumbers[] = [], today: Today = todayOf(new Date())): Result<readonly Proposal[]> {
  const existing = isFixedBranch(settings.branchPattern) ? [] : existingLines;
  if (countsAsNumbers(current, line, settings)) {
    const proposals = numberedProposals(current, line, existing, today, isFixedBranch(settings.branchPattern) ? null : (l) => lineBranch(settings.branchPattern, l));
    return proposals ? accept(proposals) : refuse(notOfLine(current, line as LineNumbers, settings));
  }
  const parsed = parseVersion(current);
  if (!parsed.ok) return accept([]);
  if (line.kind === 'develop') return accept(developProposals(parsed.value, settings, existing));
  const next = releaseLineProposal(parsed.value, line, settings);
  return next.ok ? accept([next.value]) : next;
}

/** Why nothing automatic can pick the version after `current`. */
export const noNextVersion = (current: string): string => `Kestrel cannot tell which version comes after ${JSON.stringify(current)}, so it cannot choose one. Cut the release with the version you want instead.`;

/**
 * The version a backport's patch bump sets on a release line, or why there is none. Only a stable version of the line
 * is patched. From another line's version, or a prerelease, the next one is a stable release a person cuts, never the
 * side effect of shipping one change. `branch` is the line's, for the reason.
 */
export function patchBumpVersion(current: string, line: ReleaseCutLine, settings: NextSettings, today: Today = todayOf(new Date())): Result<string> {
  const next = nextVersions(current, line, settings, [], today);
  if (!next.ok) return next;
  const [proposal] = next.value;
  if (!proposal) return refuse(noNextVersion(current));
  const now = parseVersion(current);
  const patches = proposal.kind === 'next' || (proposal.kind === 'patch' && now.ok && !now.value.prerelease.length);
  if (patches) return accept(proposal.version);
  const branch = line.kind === 'fixed' ? settings.branchPattern : lineBranch(settings.branchPattern, line);
  return refuse(`${branch} still says ${current}, so it has no release to patch. Backport without the patch bump, or cut ${proposal.version} on it first.`);
}

export interface CutRules extends NextSettings {
  /** The tag pattern when the project's versions are tags: the tag of the chosen version must be one git can store. */
  readonly tagPattern?: string;
  /** The branch's own name, for the reasons; the develop line's is not in the settings. */
  readonly branch?: string;
}

function developCutProblem(chosen: Version, current: Version | null, settings: NextSettings): string | null {
  if (!settings.prerelease || chosen.prerelease.length) return null;
  const example = current && prereleaseProposal(current, settings.prerelease);
  return `Only prereleases are cut on the development branch: choose one${example ? ` such as ${example.version}` : ''}, or start a release line for ${formatVersion(chosen)}.`;
}

const branchName = (line: CutLine, rules: CutRules): string =>
  rules.branch ?? (line.kind === 'release' ? lineBranch(rules.branchPattern, line) : line.kind === 'fixed' ? rules.branchPattern : 'the development branch');

/** A version of the line's own, as far as its text says: the reason when it plainly belongs to another line. */
function ofAnotherLine(chosen: string, line: CutLine, rules: CutRules): string | null {
  if (line.kind !== 'release') return null;
  const parsed = parseVersion(chosen);
  const own = parsed.ok ? sameLine(parsed.value, line) : numbersOfLine(chosen, line) !== false;
  return own ? null : `${chosen} is not a version of ${branchName(line, rules)}: choose a ${lineName(line)}.x version.`;
}

const newerThan = (chosen: string, current: string): string | null => {
  if (chosen === current) return `${current} is already the current version. Choose another.`;
  const order = compareVersionText(chosen, current);
  return order !== null && order <= 0 ? `Choose a version newer than ${current}.` : null;
};

/**
 * Whether a tag for `chosen` would be passed over when the line is read again: beside a version with an order, a name
 * (or a number of another kind) is never the newest, so the line would go on saying `current`.
 */
function tagNotRead(chosen: string, current: string, line: CutLine, pattern: string, rules: CutRules): string | null {
  const now = tagForText(pattern, current);
  const next = tagForText(pattern, chosen);
  if (!now.ok || !next.ok || versionFormatOf(current) === null) return null;
  const read = newestTagByName(pattern, [now.value, next.value], line.kind === 'release' ? line : null);
  return read?.tag === next.value ? null : `${chosen} does not follow from ${current}: Kestrel cannot order the two, so ${branchName(line, rules)} would still say ${current} after it. Choose a version of the same kind, or give the new versions a tag pattern of their own in project settings.`;
}

/** The cut of a semver version on a line that says a semver version, or none yet. */
function semverCutProblem(chosen: string, current: string | null, line: CutLine, rules: CutRules): string | null {
  const parsed = parseVersion(chosen);
  if (!parsed.ok) return parsed.reason;
  const other = ofAnotherLine(chosen, line, rules);
  if (other) return other;
  const read = current === null ? null : parseVersion(current);
  const now = read?.ok ? read.value : null;
  if (line.kind === 'release' && now && !sameLine(now, line) && !awaitsFirstRelease(now, line)) return notOfLine(formatVersion(now), line, rules);
  const developProblem = line.kind === 'develop' ? developCutProblem(parsed.value, now, rules) : null;
  if (developProblem) return developProblem;
  return now && compareVersions(parsed.value, now) <= 0 ? `Choose a version newer than ${formatVersion(now)}.` : null;
}

/**
 * Why `chosen` cannot be cut on `line`, whose version is `current` (null when the line has none yet), or null when it
 * can. A project that versions with semver cuts semver: newer than `current`, of the line on a release line whose
 * branch does not say a newer version of another, and a prerelease on the develop line of a project with a label. Any
 * other project cuts any text that is not the current version, held to being newer only where the two can be ordered.
 */
export function cutVersionProblem(chosen: string, current: string | null, line: CutLine, rules: CutRules): string | null {
  const textProblem = cutVersionTextProblem(chosen);
  if (textProblem) return textProblem;
  const tag = rules.tagPattern === undefined ? null : tagForText(rules.tagPattern, chosen);
  const semver = parseVersion(chosen).ok;
  const usesSemver = current === null ? semver : parseVersion(current).ok && (semver || versionFormatOf(current) !== 'calendar');
  const tagProblem = tag && !tag.ok ? tag.reason : null;
  if (usesSemver) return (semver ? tagProblem : null) ?? semverCutProblem(chosen, current, line, rules);
  const problem = tagProblem ?? ofAnotherLine(chosen, line, rules);
  if (problem || current === null) return problem;
  if (line.kind === 'release' && numbersOfLine(current, line) === false && !awaitsFirstNumbered(current, line)) return notOfLine(current, line, rules);
  return newerThan(chosen, current) ?? (tag?.ok ? tagNotRead(chosen, current, line, rules.tagPattern!, rules) : null);
}

/** Whether a `cutVersionProblem` is about what the line says now, so that no version could be cut on it. */
export function isLineProblem(problem: string, current: string | null, line: CutLine, settings: NextSettings): boolean {
  const next = current === null ? null : nextVersions(current, line, settings);
  return !!next && !next.ok && next.reason === problem;
}

/** The line a new release line at `chosen` would be, and whether it starts there: x.y.0, or x.y with only zeros after. */
function lineStart(chosen: string): Result<LineNumbers> {
  const parsed = parseVersion(chosen);
  if (parsed.ok) return accept({ major: parsed.value.major, minor: parsed.value.minor });
  const parts = numbersOf(chosen);
  if (!parts || parts.length < 2 || chosen.includes('-')) return refuse(parsed.reason);
  if (parts.slice(0, 2).some(p => p.length > 1 && p.startsWith('0'))) return refuse(`${chosen} has a leading zero, which a branch made from {major} and {minor} cannot carry. Name one release branch in the project's settings instead.`);
  return accept({ major: Number(parts[0]), minor: Number(parts[1]) });
}

/** The branch of the release line `chosen` belongs to under `branchPattern`, or why there is none. */
export function startLineBranch(chosen: string, branchPattern: string): Result<string> {
  if (isFixedBranch(branchPattern)) return refuse(`This project releases from ${branchPattern} alone, so it starts no other release lines.`);
  const line = lineStart(chosen);
  if (!line.ok) return line;
  const problem = lineBranchProblem(branchPattern, line.value);
  return problem ? refuse(problem) : accept(lineBranch(branchPattern, line.value));
}

function startsLine(chosen: string): boolean {
  const parsed = parseVersion(chosen);
  if (parsed.ok) return parsed.value.patch === 0 && !parsed.value.prerelease.length && !parsed.value.build.length;
  return (numbersOf(chosen) ?? []).slice(2).every(p => /^0+$/.test(p));
}

/**
 * Why a release line cannot start at `chosen`, or null when it can: a stable x.y.0 (a branch records only major and
 * minor), of a line the project does not have, newer than `current`, the version the new branch will say, since its
 * first cut could not succeed otherwise. `current` is null when there is none to compare with. Where develop says a
 * version that is not semver, x.y starts a line too, and it is held to being newer only where the two can be ordered.
 */
export function startVersionProblem(chosen: string, current: string | null, branchPattern: string, existingLines: readonly LineNumbers[] = []): string | null {
  const textProblem = cutVersionTextProblem(chosen);
  if (textProblem) return textProblem;
  const parsed = parseVersion(chosen);
  if (!parsed.ok && current !== null && parseVersion(current).ok) return parsed.reason;
  const branch = startLineBranch(chosen, branchPattern);
  const line = lineStart(chosen);
  if (!line.ok) return line.reason;
  if (!startsLine(chosen)) return `A release line starts at a stable version ending in .0, such as ${line.value.major}.${line.value.minor}.0.`;
  if (!branch.ok) return branch.reason;
  if (existingLines.some(l => l.major === line.value.major && l.minor === line.value.minor)) return `${branch.value} already exists. Choose another major or minor version.`;
  const order = current === null ? null : compareVersionText(chosen, current);
  return order !== null && order <= 0 ? `Choose a version newer than ${current}, the version on the development branch.` : null;
}

/** Why `version` cannot be cut at all, on any line (not one line of text, or too long for the cut's branch name), or null. */
export const cutVersionTextProblem = (version: string): string | null => cutBranchProblem(version);
