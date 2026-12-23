// Branch and tag patterns of release lines. A branch pattern names each line by `{major}` and `{minor}`
// (`release/{major}.{minor}`, `stable-{major}-{minor}`); a tag pattern names each version by `{version}` (`v{version}`).
// A branch pattern without placeholders is a branch's own name (`stable`): the project's one release line.
// The fixed text is matched literally. Pure: the branches and tags themselves come from the caller.

import { backportBranchProblem } from './backport.ts';
import { refNameProblem } from './ref-name.ts';
import { escapeRegExp, fill, placeholderProblem, splitPattern, type Piece } from './placeholders.ts';
import { accept, refuse, type Result } from './result.ts';
import { compareVersions, formatVersion, parseVersion, sameLine, type LineNumbers, type Version } from './semver.ts';

export const PATTERN_MAX = 200;
const NUMBER = '(0|[1-9]\\d*)';
/** The longest number a line or version can carry exactly: every name a pattern makes must fit with it. */
const LARGEST = String(Number.MAX_SAFE_INTEGER);

/** A release line found among branches. */
export interface LineBranch extends LineNumbers {
  readonly branch: string;
  /** The one release branch of a project that names it outright; its numbers are 0 and mean nothing. */
  readonly fixed?: true;
}

/** Whether a branch pattern is a branch's own name rather than a pattern of numbers. */
export const isFixedBranch = (pattern: string): boolean => typeof pattern === 'string' && pattern.trim() !== '' && !/[{}]/.test(pattern);

function readPattern(pattern: string, what: string, allowed: readonly string[], once: readonly string[]): { readonly pieces: readonly Piece[] } | { readonly problem: string } {
  if (typeof pattern !== 'string' || !pattern.trim()) return { problem: `Enter a ${what}.` };
  if (pattern.length > PATTERN_MAX) return { problem: `A ${what} can be at most ${PATTERN_MAX} characters.` };
  const split = splitPattern(pattern, what);
  if ('problem' in split) return split;
  const problem = placeholderProblem(split.pieces, what, allowed, once);
  return problem ? { problem } : split;
}

function gitProblem(pieces: readonly Piece[], values: Readonly<Record<string, string>>, what: string): string | null {
  const sample = fill(pieces, values);
  const problem = refNameProblem(sample);
  return problem ? `The ${what} makes names such as "${sample}", which is not a name git accepts: ${problem}` : null;
}

function branchPieces(pattern: string): { readonly pieces: readonly Piece[] } | { readonly problem: string } {
  const what = 'branch pattern';
  const read = readPattern(pattern, what, ['major', 'minor'], ['major', 'minor']);
  if ('problem' in read) return read;
  const { pieces } = read;
  const at = (name: string) => pieces.findIndex(p => 'name' in p && p.name === name);
  if (Math.abs(at('major') - at('minor')) === 1) return { problem: 'Put fixed text between {major} and {minor} in the branch pattern, such as a dot.' };
  const nextToNumber = pieces.some((p, i) => 'text' in p && ((i > 0 && /^\d/.test(p.text)) || (i < pieces.length - 1 && /\d$/.test(p.text))));
  if (nextToNumber) return { problem: 'A digit cannot sit right beside {major} or {minor} in the branch pattern; put a dot, dash or slash there.' };
  const outer = [pieces[0], pieces.at(-1)].flatMap(p => (p && 'text' in p ? [p.text] : [])).join('');
  if (!/[A-Za-z]/.test(outer)) return { problem: 'Add fixed text such as release/ to the branch pattern, so it does not match ordinary branches.' };
  const problem = gitProblem(pieces, { major: '0', minor: '0' }, what);
  return problem ? { problem } : read;
}

/** Every line of the pattern must make a branch git can store, and one a backport of any request can be named after. */
function largestBranchProblem(pieces: readonly Piece[]): string | null {
  const largest = fill(pieces, { major: LARGEST, minor: LARGEST });
  const named = refNameProblem(largest);
  if (named) return `The branch pattern makes names too long for large line numbers (up to ${LARGEST}): ${named}`;
  const backport = backportBranchProblem(Number.MAX_SAFE_INTEGER, largest);
  return backport ? `The branch pattern makes names too long to backport to with large line and request numbers (up to ${LARGEST}): ${backport}` : null;
}

/** Why `pattern` cannot be read as a branch pattern at all (as stored settings are read), or null when it can. */
export function readableBranchPatternProblem(pattern: string): string | null {
  if (isFixedBranch(pattern)) return pattern.length > PATTERN_MAX ? `A release branch can be at most ${PATTERN_MAX} characters.` : refNameProblem(pattern);
  const read = branchPieces(pattern);
  return 'problem' in read ? read.problem : null;
}

/**
 * Why `pattern` cannot be saved for release-line branches, or null when it can: every line it can make, and a backport
 * of any request to it, must have a name git can store. Reading existing branches (`matchBranch`, `listLines`) needs
 * only a pattern that parses, so a branch that exists is still found under a pattern too long to save now.
 */
export function branchPatternProblem(pattern: string): string | null {
  if (isFixedBranch(pattern)) return readableBranchPatternProblem(pattern) ?? backportBranchProblem(Number.MAX_SAFE_INTEGER, pattern);
  const read = branchPieces(pattern);
  return 'problem' in read ? read.problem : largestBranchProblem(read.pieces);
}

function matcher(pieces: readonly Piece[], groups: Readonly<Record<string, string>>): RegExp {
  return new RegExp(`^${pieces.map(p => ('text' in p ? escapeRegExp(p.text) : groups[p.name]!)).join('')}$`);
}

/** The line `branch` is under `pattern`, or null when it is not a line branch (or the pattern is not valid). */
export function matchBranch(pattern: string, branch: string): LineNumbers | null {
  const read = branchPieces(pattern);
  if ('problem' in read || typeof branch !== 'string') return null;
  const groups = { major: `(?<major>${NUMBER.slice(1, -1)})`, minor: `(?<minor>${NUMBER.slice(1, -1)})` };
  const m = matcher(read.pieces, groups).exec(branch);
  if (!m?.groups) return null;
  const major = Number(m.groups.major);
  const minor = Number(m.groups.minor);
  return Number.isSafeInteger(major) && Number.isSafeInteger(minor) ? { major, minor } : null;
}

/** Whether `branch` is a release branch under `pattern`: one of its lines, or the branch it names outright. */
export const isLineBranch = (pattern: string, branch: string): boolean => (isFixedBranch(pattern) ? pattern === branch : matchBranch(pattern, branch) !== null);

/** Why `line` has no branch git can store under `pattern` (a stored pattern can be too long for large numbers), or null. */
export function lineBranchProblem(pattern: string, line: LineNumbers): string | null {
  const read = branchPieces(pattern);
  if ('problem' in read) return read.problem;
  if (![line.major, line.minor].every(n => Number.isSafeInteger(n) && n >= 0)) return 'A release line needs whole, non-negative major and minor numbers.';
  return refNameProblem(fill(read.pieces, lineValues(line)));
}

const lineValues = (line: LineNumbers): Readonly<Record<string, string>> => ({ major: String(line.major), minor: String(line.minor) });

/** The branch of a line under `pattern`. The pattern must be valid (`branchPatternProblem`). */
export function lineBranch(pattern: string, line: LineNumbers): string {
  const problem = lineBranchProblem(pattern, line);
  if (problem) throw new Error(problem);
  const read = branchPieces(pattern);
  if ('problem' in read) throw new Error(read.problem);
  return fill(read.pieces, lineValues(line));
}

/** The release lines among `branches`, newest first, each once. */
export function listLines(pattern: string, branches: readonly string[]): readonly LineBranch[] {
  if (isFixedBranch(pattern)) return branches.includes(pattern) ? [{ branch: pattern, major: 0, minor: 0, fixed: true }] : [];
  const seen = new Set<string>();
  const lines: LineBranch[] = [];
  for (const branch of branches) {
    const line = matchBranch(pattern, branch);
    if (!line || seen.has(branch)) continue;
    seen.add(branch);
    lines.push({ branch, ...line });
  }
  return lines.sort((a, b) => b.major - a.major || b.minor - a.minor);
}

/** The longest version a cut proposes: the largest numbers, and the prerelease label numbered to the largest too. */
const largestVersion = (prerelease: string): string => `${LARGEST}.${LARGEST}.${LARGEST}${prerelease ? `-${prerelease}.${LARGEST}` : ''}`;

const tagPieces = (pattern: string) => {
  const what = 'tag pattern';
  const read = readPattern(pattern, what, ['version'], ['version']);
  if ('problem' in read) return read;
  const problem = gitProblem(read.pieces, { version: '1.0.0' }, what);
  return problem ? { problem } : read;
};

/** Why `pattern` cannot be read as a tag pattern at all (as stored settings are read), or null when it can. */
export function readableTagPatternProblem(pattern: string): string | null {
  const read = tagPieces(pattern);
  return 'problem' in read ? read.problem : null;
}

/**
 * Why `pattern` cannot be saved for version tags, or null when it can. With the develop line's `prerelease` label,
 * every version a cut proposes (largest numbers included) must make a tag git can store. Reading existing tags
 * (`matchTag`, `newestTagFor`) needs only a pattern that parses.
 */
export function tagPatternProblem(pattern: string, prerelease = ''): string | null {
  const read = tagPieces(pattern);
  if ('problem' in read) return read.problem;
  const longest = largestVersion(prerelease);
  const named = refNameProblem(fill(read.pieces, { version: longest }));
  return named ? `The tag pattern makes names too long for the longest version a cut can propose (${longest}): ${named}` : null;
}

/** Why `version` cannot be tagged under `pattern` (a version chosen by hand can be longer than any proposed), or null. */
export function tagForProblem(pattern: string, version: Version): string | null {
  const read = tagPieces(pattern);
  if ('problem' in read) return read.problem;
  const problem = refNameProblem(fill(read.pieces, { version: formatVersion(version) }));
  return problem ? `Version ${formatVersion(version).slice(0, 80)} cannot be tagged: ${problem}` : null;
}

/** The tag of `version`, whatever its format, under `pattern`, or why git cannot store it. */
export function tagForText(pattern: string, version: string): Result<string> {
  const read = tagPieces(pattern);
  if ('problem' in read) return refuse(read.problem);
  const tag = fill(read.pieces, { version });
  const problem = refNameProblem(tag);
  return problem ? refuse(`Version ${version.slice(0, 80)} cannot be tagged: ${problem}`) : accept(tag);
}

/** The version text `tag` carries under `pattern`, whatever its format, or null when the tag does not fit it. */
export function versionTextOfTag(pattern: string, tag: string): string | null {
  const read = tagPieces(pattern);
  if ('problem' in read || typeof tag !== 'string') return null;
  return matcher(read.pieces, { version: '(?<version>.+)' }).exec(tag)?.groups?.version ?? null;
}

/** The version `tag` names under `pattern`, or null when it names none. */
export function matchTag(pattern: string, tag: string): Version | null {
  const read = tagPieces(pattern);
  if ('problem' in read || typeof tag !== 'string') return null;
  const m = matcher(read.pieces, { version: '(?<version>.+)' }).exec(tag);
  const parsed = m?.groups ? parseVersion(m.groups.version!) : null;
  return parsed?.ok ? parsed.value : null;
}

/** The tag of `version` under `pattern`. The pattern must be valid (`tagPatternProblem`). */
export function tagFor(pattern: string, version: Version): string {
  const problem = tagForProblem(pattern, version);
  if (problem) throw new Error(problem);
  const read = tagPieces(pattern);
  if ('problem' in read) throw new Error(read.problem);
  return fill(read.pieces, { version: formatVersion(version) });
}

/** The newest tag among `tags` that names a version of `line`; with `releasesOnly`, prereleases are passed over. */
export function newestTagFor(pattern: string, tags: readonly string[], line: LineNumbers, options: { readonly releasesOnly?: boolean } = {}): { readonly tag: string; readonly version: string } | null {
  let best: { tag: string; version: Version } | null = null;
  for (const tag of tags) {
    const version = matchTag(pattern, tag);
    if (!version || !sameLine(version, line) || (options.releasesOnly && version.prerelease.length)) continue;
    if (!best || compareVersions(version, best.version) > 0) best = { tag, version };
  }
  return best && { tag: best.tag, version: formatVersion(best.version) };
}
