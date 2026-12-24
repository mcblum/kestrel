// The Release lines settings form (a project's Settings tab): the fields as typed, turned into the settings the account
// keeps and back, each field's problem in the library's own words, and a preview of the names the patterns make.
// Every rule is `@kestrel/release-lines`'; this only says which field it is about. Pure.
import {
  branchPatternProblem, isFixedBranch, isLineBranch, lineBranch, notesPathFor, prereleaseLabelProblem, presetOf, refNameProblem, relativePathProblem,
  releaseLineConfigProblem, sourceFieldProblem, tagForText, tagPatternProblem, VERSION_PRESETS, type NotesNewFileFor, type ReleaseLineConfig, type VersionPreset, type VersionSource,
} from '@kestrel/release-lines';
import type { SourceCheck } from '@kestrel/agent-contract/projects';

export interface ConfigDraft {
  developBranch: string;
  branchPattern: string;
  /** A file preset's id (`VERSION_PRESETS`), `commands` or `tag`. Only what it stands for is kept in the settings. */
  source: string;
  versionPath: string;
  versionField: string;
  readCommand: string;
  setCommand: string;
  /** Paths separated by commas. */
  versionFiles: string;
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

export const COMMANDS = 'commands';
export const TAG = 'tag';
const NPM = VERSION_PRESETS[0]!;
export const presetNamed = (id: string): VersionPreset => VERSION_PRESETS.find(p => p.id === id) ?? NPM;

const DEFAULT_TAG = 'v{version}';
const DEFAULT_NOTES = 'notes/{version}.md';

/** The draft's fields a version source fills; the fields of the other sources keep what was typed. */
export function sourceFields(version: VersionSource): Partial<ConfigDraft> {
  if (version.from === 'commands') return { source: COMMANDS, readCommand: version.read, setCommand: version.set, versionFiles: version.files.join(', ') };
  if (version.from === 'tag') return { source: TAG, tagPattern: version.pattern };
  return { source: presetOf(version).id, versionPath: version.path, versionField: version.field };
}

/** The draft after another source is picked: a preset brings its usual file and place, or those already saved with it. */
export function withSource(draft: ConfigDraft, source: string, stored: ConfigDraft): ConfigDraft {
  if (source === COMMANDS || source === TAG) return { ...draft, source };
  const from = source === stored.source ? { path: stored.versionPath, field: stored.versionField } : presetNamed(source);
  return { ...draft, source, versionPath: from.path, versionField: from.field };
}

export function draftOf(config: ReleaseLineConfig): ConfigDraft {
  return {
    developBranch: config.developBranch,
    branchPattern: config.branchPattern,
    source: NPM.id,
    versionPath: NPM.path,
    versionField: NPM.field,
    readCommand: '',
    setCommand: '',
    versionFiles: '',
    tagPattern: DEFAULT_TAG,
    prerelease: config.prerelease,
    notesFor: config.notes?.newFileFor ?? 'none',
    notesPath: config.notes?.path ?? DEFAULT_NOTES,
    ...sourceFields(config.version),
  };
}

function versionOf(draft: ConfigDraft): VersionSource {
  if (draft.source === TAG) return { from: 'tag', pattern: draft.tagPattern.trim() };
  if (draft.source === COMMANDS) {
    return { from: 'commands', read: draft.readCommand.trim(), set: draft.setCommand.trim(), files: draft.versionFiles.split(',').map(f => f.trim()).filter(Boolean) };
  }
  const { format } = presetNamed(draft.source);
  return { from: 'file', path: draft.versionPath.trim(), field: format === 'text' ? '' : draft.versionField.trim(), ...(format === 'json' ? {} : { format }) };
}

/** The settings as sent to be kept: text trimmed, notes left out when no notes are started. */
export function configOf(draft: ConfigDraft, enabled: boolean): ReleaseLineConfig {
  return {
    enabled,
    branchPattern: draft.branchPattern.trim(),
    developBranch: draft.developBranch.trim(),
    version: versionOf(draft),
    prerelease: draft.prerelease.trim(),
    // A release by tag commits nothing, so it starts no notes file.
    notes: draft.notesFor === 'none' || draft.source === TAG ? null : { path: draft.notesPath.trim(), newFileFor: draft.notesFor },
  };
}

export const sameConfig = (a: ReleaseLineConfig, b: ReleaseLineConfig): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Why the notes path cannot be kept, asked of the library with every other setting at a value it accepts. */
function notesProblem(draft: ConfigDraft): string | null {
  if (draft.notesFor === 'none' || draft.source === TAG) return null;
  // The save check, not the lenient reading rules: it is what the server applies when the settings are saved.
  return releaseLineConfigProblem({ ...STARTING_CONFIG, notes: { path: draft.notesPath.trim(), newFileFor: draft.notesFor } });
}

/** Why one part of a command source cannot be kept, asked of the library with the other parts at values it accepts. */
const commandsProblem = (part: { read?: string; set?: string; files?: readonly string[] }): string | null =>
  releaseLineConfigProblem({ ...STARTING_CONFIG, version: { from: 'commands', read: 'read', set: 'set', files: ['VERSION'], ...part } });

/** Each field's problem, in the library's words; only fields with one are listed. */
export function fieldProblems(draft: ConfigDraft): Partial<Record<DraftField, string>> {
  const t = configOf(draft, true);
  const problems: Partial<Record<DraftField, string | null>> = {
    developBranch: t.developBranch ? refNameProblem(t.developBranch) : null,
    branchPattern: branchPatternProblem(t.branchPattern),
    prerelease: prereleaseLabelProblem(t.prerelease),
    notesPath: notesProblem(draft),
  };
  if (!problems.developBranch && !problems.branchPattern && t.developBranch && isLineBranch(t.branchPattern, t.developBranch)) {
    problems.developBranch = isFixedBranch(t.branchPattern) ? `${t.developBranch} is the release branch too. Choose another branch for one of them.` : `The development branch ${t.developBranch} matches the release branch pattern, so it would be a release line. Choose another branch or pattern.`;
  }
  if (t.version.from === 'file') {
    problems.versionPath = relativePathProblem(t.version.path, 'version file');
    problems.versionField = sourceFieldProblem(t.version.format ?? 'json', t.version.field);
  } else if (t.version.from === 'commands') {
    const { read, set, files } = t.version;
    problems.readCommand = commandsProblem({ read });
    problems.setCommand = commandsProblem({ set });
    problems.versionFiles = commandsProblem({ files });
  } else {
    problems.tagPattern = tagPatternProblem(t.version.pattern, t.prerelease);
  }
  return Object.fromEntries(Object.entries(problems).filter(([, p]) => p)) as Partial<Record<DraftField, string>>;
}

/** Why these settings cannot be saved, or null: the field's own problem first, then whatever the whole check finds. */
export function draftProblem(draft: ConfigDraft): string | null {
  const [first] = Object.entries(fieldProblems(draft)) as [DraftField, string][];
  // An empty field is asked for by name; it is not marked as wrong before anything was typed.
  if (first) return draft[first[0]].trim() ? 'Fix the highlighted field before saving.' : first[1];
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
  if (!branchPatternProblem(t.branchPattern) && !isFixedBranch(t.branchPattern)) out.branchPattern = lineBranch(t.branchPattern, example);
  if (t.version.from === 'tag' && !tagPatternProblem(t.version.pattern)) {
    const tag = tagForText(t.version.pattern, example.version);
    if (tag.ok) out.tagPattern = tag.value;
  }
  if (t.notes && !notesProblem(draft)) out.notesPath = notesPathFor(t.notes.path, example.version);
  return out;
}

/**
 * What a version check is good for: the source, the branches it is read on, and for commands the notes a release starts,
 * since a read command may look at them. A check passed for one of these says
 * nothing about another, so Save goes by it.
 */
export function checkKey(config: ReleaseLineConfig): string {
  // Through the draft and back, so one source has one key whichever way it was written (a format left out or named).
  const { version, developBranch, branchPattern, notes } = configOf(draftOf(config), true);
  return JSON.stringify([version, developBranch, version.from === 'tag' ? branchPattern : null, version.from === 'commands' ? notes : null]);
}

/** The settings as a check is asked with: only what it reads, so a half-typed notes path stops no other source's. */
export const checkConfig = (config: ReleaseLineConfig): ReleaseLineConfig => ({ ...config, prerelease: '', notes: config.version.from === 'commands' ? config.notes : null });

/** Why a check could not finish without a value from the person: the tag in the way and where it is, or a version nothing follows. */
export function valueNeeded(check: Extract<SourceCheck, { state: 'needs-value' }>): string {
  if (check.taken) return `The tag ${check.taken} is on the host already, so a release could not create it. Enter a test value whose tag is free.`;
  if (check.local) return `The project’s checkout has a tag ${check.local} that is not on the host, so a release could not create it. Enter another test value, or delete that tag and test again.`;
  return `The current version is ${check.current}. Kestrel can’t tell which version comes next, so enter a test value.`;
}

/** What an agent starts from: the branches as typed where they hold; the source is what it is asked for. */
export function setupConfig(draft: ConfigDraft): ReleaseLineConfig {
  const t = configOf(draft, true);
  const problems = fieldProblems(draft);
  return {
    ...STARTING_CONFIG,
    branchPattern: problems.branchPattern || problems.developBranch ? STARTING_CONFIG.branchPattern : t.branchPattern,
    developBranch: problems.developBranch ? '' : t.developBranch,
  };
}

const SOURCE_FIELDS: readonly DraftField[] = ['versionPath', 'versionField', 'readCommand', 'setCommand', 'versionFiles', 'tagPattern', 'developBranch', 'branchPattern'];
/** Whether the source as typed can be checked at all. */
export const checkable = (draft: ConfigDraft, problems: Partial<Record<DraftField, string>>): boolean =>
  !SOURCE_FIELDS.some(f => problems[f]) && !(draft.source === COMMANDS && problems.notesPath);
