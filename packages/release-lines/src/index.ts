// Release lines (docs/designs/release-lines-plan.md, section B): the pure rules. Configuration, branch and tag
// patterns, version sources, versions of any format, next versions, backport commits and branch names, and a version in a JSON file's text. Generic for
// any project; no I/O. Git, hosts and files are read by the caller.

export type { Result } from './result.ts';
export { compareVersions, formatVersion, parseVersion, prereleaseOf, releaseOf, sameLine, VERSION_MAX, type Identifier, type LineNumbers, type Version } from './semver.ts';
export { branchPatternProblem, isFixedBranch, isLineBranch, lineBranch, listLines, matchBranch, matchTag, newestTagFor, PATTERN_MAX, tagFor, tagForProblem, tagForText, tagPatternProblem, versionTextOfTag, type LineBranch } from './pattern.ts';
export { isFirstFormatConfig, LABEL_MAX, NOTES_NEW_FILE_FOR, prereleaseLabelProblem, readReleaseLineConfig, releaseLineConfigProblem, type NotesNewFileFor, type ReleaseLineConfig, type ReleaseNotesStub, type VersionSource } from './config.ts';
export { COMMAND_FILES_MAX, FIELD_HINTS, FILE_FORMATS, formatOfSource, isKnownSource, presetOf, sourceFieldProblem, VERSION_PRESETS, VERSION_VARIABLE, type CommandSource, type FileFormat, type FileSource, type TagSource, type VersionPreset } from './sources.ts';
export { compareVersionText, nextNumbered, numbersOfLine, numbersOfVersion, todayOf, versionFormatOf, versionTextProblem, type Today, type VersionFormat } from './version-text.ts';
export { fieldProblem, relativePathProblem, FIELD_MAX, PATH_MAX } from './paths.ts';
export { refNameProblem } from './ref-name.ts';
export { cutVersionProblem, cutVersionTextProblem, isLineProblem, nextVersions, noNextVersion, patchBumpVersion, releaseLineOf, startLineBranch, startVersionProblem, type CutLine, type CutRules, type NextSettings, type Proposal, type ReleaseCutLine } from './next.ts';
export { newestTagByName, type TagVersion } from './newest-tag.ts';
export { notesFileFor, notesPathFor } from './notes.ts';
export { BACKPORT_COMMITS_MAX, backportBranch, backportBranchProblem, backportCommits, cutBranch, cutBranchProblem, type CherryPick, type CommitRef, type MergedRequestShape } from './backport.ts';
export { jsonTextSpan, readVersionField, writeVersionField, type TextSpan } from './version-file.ts';
