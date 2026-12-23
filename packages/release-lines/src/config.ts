// A project's release-line settings: how its line branches are named, where its version is kept, and what a cut writes.
// One rule, `releaseLineConfigProblem`, decides whether settings can be saved; `readReleaseLineConfig` returns the
// settings as they are kept, and also takes stored settings that rules added since would no longer let be saved. Generic: no project's own branches or files are assumed. Pure.

import { branchPatternProblem, isFixedBranch, isLineBranch, readableBranchPatternProblem, readableTagPatternProblem, tagPatternProblem } from './pattern.ts';
import { fill, placeholderProblem, splitPattern } from './placeholders.ts';
import { relativePathProblem } from './paths.ts';
import { refNameProblem } from './ref-name.ts';
import { accept, refuse, type Result } from './result.ts';
import { readCommandSource, readFileSource, type CommandSource, type FileSource, type TagSource } from './sources.ts';

export type VersionSource = FileSource | CommandSource | TagSource;

export const NOTES_NEW_FILE_FOR = ['every', 'minor', 'none'] as const;
export type NotesNewFileFor = (typeof NOTES_NEW_FILE_FOR)[number];

export interface ReleaseNotesStub {
  /** Placeholders {version} {major} {minor}. */
  readonly path: string;
  readonly newFileFor: NotesNewFileFor;
}

export interface ReleaseLineConfig {
  readonly enabled: boolean;
  /** Placeholders {major} {minor}, or a branch's own name (`stable`) when releases always come from one branch. */
  readonly branchPattern: string;
  /** Where next-version work lands; '' = the project's base branch (Git defaults) or the host's default. */
  readonly developBranch: string;
  readonly version: VersionSource;
  /** Prerelease label for the develop line ("beta" -> x.y.z-beta.n); '' for none. */
  readonly prerelease: string;
  /** The release-notes file a cut writes, or null for none. */
  readonly notes: ReleaseNotesStub | null;
}

export const LABEL_MAX = 40;
const NOTES_PLACEHOLDERS = ['version', 'major', 'minor'] as const;

type Fields = Record<string, unknown>;
const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);
const trimmed = (value: unknown): string | null => (typeof value === 'string' ? value.trim() : null);

/** Why `label` cannot be a prerelease label, or null when it can ('' is none). */
export function prereleaseLabelProblem(label: string): string | null {
  if (!label) return null;
  if (label.length > LABEL_MAX || !/^[0-9A-Za-z-]+$/.test(label) || /^\d+$/.test(label)) {
    return `"${label.slice(0, LABEL_MAX)}" cannot be a prerelease label: use letters, digits and "-" (at least one letter), at most ${LABEL_MAX} characters, such as beta.`;
  }
  return null;
}

function readVersionSource(value: unknown): Result<VersionSource> {
  if (!isObject(value)) return refuse('Send version as { from: "file", path, field, format }, { from: "commands", read, set, files } or { from: "tag", pattern }.');
  if (value.from === 'file') return readFileSource(value);
  if (value.from === 'commands') return readCommandSource(value);
  if (value.from === 'tag') {
    const pattern = trimmed(value.pattern);
    if (pattern === null) return refuse('Send the tag pattern as text, such as v{version}.');
    const problem = readableTagPatternProblem(pattern);
    return problem ? refuse(problem) : accept({ from: 'tag', pattern });
  }
  return refuse('The version comes from "file", "commands" or "tag".');
}

function readNotes(value: unknown): Result<ReleaseNotesStub | null> {
  if (value === null) return accept(null);
  if (!isObject(value)) return refuse('Send notes as { path, newFileFor }, or null for no release notes.');
  const path = trimmed(value.path);
  if (path === null) return refuse('Send the release notes path as text.');
  const newFileFor = NOTES_NEW_FILE_FOR.find(n => n === value.newFileFor);
  if (!newFileFor) return refuse('Release notes are written for "every" cut, each "minor" cut, or "none".');
  const split = splitPattern(path, 'release notes path');
  if ('problem' in split) return refuse(split.problem);
  const problem = placeholderProblem(split.pieces, 'release notes path', NOTES_PLACEHOLDERS, [])
    ?? relativePathProblem(fill(split.pieces, { version: '1.0.0', major: '1', minor: '0' }), 'release notes path');
  return problem ? refuse(problem) : accept({ path, newFileFor });
}

/**
 * The settings as they are kept: text trimmed, fields this version does not know dropped (a newer Kestrel may send
 * more), or the reason they cannot be read. Patterns are held to what reading existing branches and tags needs, so
 * settings saved before a stricter rule still read; `releaseLineConfigProblem` adds the checks for saving.
 */
export function readReleaseLineConfig(value: unknown): Result<ReleaseLineConfig> {
  if (!isObject(value)) return refuse('Send the release-line settings as an object.');
  if (typeof value.enabled !== 'boolean') return refuse('Send enabled as true or false.');
  const branchPattern = trimmed(value.branchPattern);
  if (branchPattern === null) return refuse('Send branchPattern as text, such as release/{major}.{minor} or stable.');
  const patternProblem = readableBranchPatternProblem(branchPattern);
  if (patternProblem) return refuse(patternProblem);
  const developBranch = trimmed(value.developBranch);
  if (developBranch === null) return refuse('Send developBranch as text; empty for the project\'s base branch.');
  const developProblem = developBranch ? refNameProblem(developBranch) : null;
  if (developProblem) return refuse(developProblem);
  if (developBranch && isLineBranch(branchPattern, developBranch)) return refuse(isFixedBranch(branchPattern)
    ? `${developBranch} is both the release branch and the develop branch, so it would be a release line. Choose another branch for one of them.`
    : `The develop branch ${developBranch} matches the branch pattern, so it would be a release line. Choose another develop branch or pattern.`);
  if (!('version' in value)) return refuse('Send version: where the project keeps its version.');
  const version = readVersionSource(value.version);
  if (!version.ok) return version;
  const prerelease = trimmed(value.prerelease);
  if (prerelease === null) return refuse('Send prerelease as text; empty for no prerelease label.');
  const labelProblem = prereleaseLabelProblem(prerelease);
  if (labelProblem) return refuse(labelProblem);
  if (!('notes' in value)) return refuse('Send notes as { path, newFileFor }, or null for no release notes.');
  const notes = readNotes(value.notes);
  if (!notes.ok) return notes;
  return accept({ enabled: value.enabled, branchPattern, developBranch, version: version.value, prerelease, notes: notes.value });
}

/**
 * Why these settings cannot be saved, or null when they can. `value` is what a client sent. On top of what reading
 * needs, every line, backport and proposed version's tag the patterns can make must have a name git can store.
 */
export function releaseLineConfigProblem(value: unknown): string | null {
  const read = readReleaseLineConfig(value);
  if (!read.ok) return read.reason;
  const { branchPattern, version, prerelease } = read.value;
  return branchPatternProblem(branchPattern) ?? (version.from === 'tag' ? tagPatternProblem(version.pattern, prerelease) : null);
}

/**
 * Whether a Kestrel from before other formats, commands and fixed release branches reads these settings as they are
 * (a JSON file or tags, and a pattern with numbers). The store keeps the others where such a Kestrel cannot misread them.
 */
export function isFirstFormatConfig(config: ReleaseLineConfig): boolean {
  const { version } = config;
  return !isFixedBranch(config.branchPattern) && (version.from === 'tag' || (version.from === 'file' && version.format === undefined));
}
