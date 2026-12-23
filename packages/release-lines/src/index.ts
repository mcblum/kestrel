// Release lines (docs/designs/release-lines-plan.md, section B): the pure rules. Configuration, branch and tag
// patterns, semver, next versions, backport commits and branch names, and a version in a JSON file's text. Generic for
// any project; no I/O. Git, hosts and files are read by the caller.

export type { Result } from './result.ts';
export { compareVersions, formatVersion, parseVersion, prereleaseOf, releaseOf, sameLine, VERSION_MAX, type Identifier, type LineNumbers, type Version } from './semver.ts';
export { branchPatternProblem, lineBranch, listLines, matchBranch, matchTag, newestTagFor, PATTERN_MAX, tagFor, tagForProblem, tagPatternProblem, type LineBranch } from './pattern.ts';
export { LABEL_MAX, NOTES_NEW_FILE_FOR, prereleaseLabelProblem, readReleaseLineConfig, releaseLineConfigProblem, type NotesNewFileFor, type ReleaseLineConfig, type ReleaseNotesStub, type VersionSource } from './config.ts';
export { fieldProblem, relativePathProblem, FIELD_MAX, PATH_MAX } from './paths.ts';
export { refNameProblem } from './ref-name.ts';
export { cutVersionProblem, cutVersionTextProblem, nextVersions, patchBumpVersion, startLineBranch, startVersionProblem, type CutLine, type CutRules, type NextSettings, type Proposal } from './next.ts';
export { notesFileFor, notesPathFor } from './notes.ts';
export { BACKPORT_COMMITS_MAX, backportBranch, backportBranchProblem, backportCommits, cutBranch, cutBranchProblem, type CherryPick, type CommitRef, type MergedRequestShape } from './backport.ts';
export { readVersionField, writeVersionField } from './version-file.ts';
