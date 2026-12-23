// The Release lines settings form (a project's Settings tab): the fields as typed, turned into the settings the account
// keeps and back, each field's problem in the library's own words, and a preview of the names the patterns make.
// Every rule is `@kestrel/release-lines`'; this only says which field it is about. Pure.
import {
  branchPatternProblem, fieldProblem, lineBranch, matchBranch, prereleaseLabelProblem, refNameProblem, relativePathProblem,
  releaseLineConfigProblem, tagFor, tagPatternProblem, parseVersion, type NotesNewFileFor, type ReleaseLineConfig,
} from '@kestrel/release-lines';
import { notesPathFor } from './model.ts';

export interface ConfigDraft {
  developBranch: string;
  branchPattern: string;
  versionFrom: 'file' | 'tag';
  versionPath: string;
  versionField: string;
  tagPattern: string;
  prerelease: string;
  notesFor: NotesNewFileFor;
  notesPath: string;
}

export type DraftField = keyof ConfigDraft;

/** What a project starts with when the user turns release lines on: a JSON version file and release/x.y branches. */
export const STARTING_CONFIG: ReleaseLineConfig = {
  enabled: true,
  branchPattern: 'release/{major}.{minor}',
  developBranch: '',
  version: { from: 'file', path: 'package.json', field: 'version' },
  prerelease: '',
  notes: null,
};

const DEFAULT_TAG = 'v{version}';
const DEFAULT_NOTES = 'notes/{version}.md';

export function draftOf(config: ReleaseLineConfig): ConfigDraft {
  return {
    developBranch: config.developBranch,
    branchPattern: config.branchPattern,
    versionFrom: config.version.from,
    versionPath: config.version.from === 'file' ? config.version.path : 'package.json',
    versionField: config.version.from === 'file' ? config.version.field : 'version',
    tagPattern: config.version.from === 'tag' ? config.version.pattern : DEFAULT_TAG,
    prerelease: config.prerelease,
    notesFor: config.notes?.newFileFor ?? 'none',
    notesPath: config.notes?.path ?? DEFAULT_NOTES,
  };
}

/** The settings as sent to be kept: text trimmed, notes left out when no notes are started. */
export function configOf(draft: ConfigDraft, enabled: boolean): ReleaseLineConfig {
  return {
    enabled,
    branchPattern: draft.branchPattern.trim(),
    developBranch: draft.developBranch.trim(),
    version: draft.versionFrom === 'file'
      ? { from: 'file', path: draft.versionPath.trim(), field: draft.versionField.trim() }
      : { from: 'tag', pattern: draft.tagPattern.trim() },
    prerelease: draft.prerelease.trim(),
    notes: draft.notesFor === 'none' ? null : { path: draft.notesPath.trim(), newFileFor: draft.notesFor },
  };
}

export const sameConfig = (a: ReleaseLineConfig, b: ReleaseLineConfig): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Why the notes path cannot be kept, asked of the library with every other setting at a value it accepts. */
function notesProblem(draft: ConfigDraft): string | null {
  if (draft.notesFor === 'none') return null;
  // The save check, not the lenient reading rules: it is what the server applies when the settings are saved.
  return releaseLineConfigProblem({ ...STARTING_CONFIG, notes: { path: draft.notesPath.trim(), newFileFor: draft.notesFor } });
}

/** Each field's problem, in the library's words; only fields with one are listed. */
export function fieldProblems(draft: ConfigDraft): Partial<Record<DraftField, string>> {
  const t = configOf(draft, true);
  const problems: Partial<Record<DraftField, string | null>> = {
    developBranch: t.developBranch ? refNameProblem(t.developBranch) : null,
    branchPattern: branchPatternProblem(t.branchPattern),
    prerelease: prereleaseLabelProblem(t.prerelease),
    notesPath: notesProblem(draft),
  };
  if (!problems.developBranch && !problems.branchPattern && t.developBranch && matchBranch(t.branchPattern, t.developBranch)) {
    problems.developBranch = `The development branch ${t.developBranch} matches the release branch pattern, so it would be a release line. Choose another branch or pattern.`;
  }
  if (t.version.from === 'file') {
    problems.versionPath = relativePathProblem(t.version.path, 'version file');
    problems.versionField = fieldProblem(t.version.field);
  } else {
    problems.tagPattern = tagPatternProblem(t.version.pattern);
  }
  return Object.fromEntries(Object.entries(problems).filter(([, p]) => p)) as Partial<Record<DraftField, string>>;
}

/** Why these settings cannot be saved, or null: the field's own problem first, then whatever the whole check finds. */
export function draftProblem(draft: ConfigDraft): string | null {
  const fields = fieldProblems(draft);
  if (Object.keys(fields).length) return 'Fix the highlighted field before saving.';
  return releaseLineConfigProblem(configOf(draft, true));
}

/** A version to show the patterns with: the project's newest line's when known. */
export interface Example {
  major: number;
  minor: number;
  version: string;
}

export const FALLBACK_EXAMPLE: Example = { major: 1, minor: 4, version: '1.4.2' };

/** The names the patterns make for `example`, for those patterns that can make one. */
export function previews(draft: ConfigDraft, example: Example = FALLBACK_EXAMPLE): Partial<Record<DraftField, string>> {
  const t = configOf(draft, true);
  const out: Partial<Record<DraftField, string>> = {};
  if (!branchPatternProblem(t.branchPattern)) out.branchPattern = lineBranch(t.branchPattern, example);
  if (t.version.from === 'tag' && !tagPatternProblem(t.version.pattern)) {
    const parsed = parseVersion(example.version);
    if (parsed.ok) out.tagPattern = tagFor(t.version.pattern, parsed.value);
  }
  if (t.notes && !notesProblem(draft)) out.notesPath = notesPathFor(t.notes.path, example.version);
  return out;
}
