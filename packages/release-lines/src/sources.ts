// Where a project keeps its version: a place in a file, two commands, or Git tags. The common ecosystems are presets
// over the same file source, so a preset is never stored: it is a file, how the file is written, and the place in it.
// Pure: files are read and commands run by the computer that holds the checkout.

import { fieldProblem, FIELD_MAX, relativePathProblem } from './paths.ts';
import { accept, refuse, type Result } from './result.ts';

/**
 * How a version file is written. `json`, `toml`, `yaml` and `xml` name the version by keys separated by dots; the
 * others name it their own way (`FIELD_HINTS`). A source without a format is JSON, as sources were first stored.
 */
export const FILE_FORMATS = ['json', 'toml', 'yaml', 'xml', 'properties', 'gradle', 'xcode', 'text', 'pattern'] as const;
export type FileFormat = (typeof FILE_FORMATS)[number];

export interface FileSource {
  readonly from: 'file';
  readonly path: string;
  /** The place in the file; empty for `text`, where the version is all the file holds. */
  readonly field: string;
  /** Left out for JSON. */
  readonly format?: Exclude<FileFormat, 'json'>;
}

export interface CommandSource {
  readonly from: 'commands';
  /** Prints the version on one line. */
  readonly read: string;
  /** Writes the version it finds in the environment variable KESTREL_VERSION. */
  readonly set: string;
  /** Every file the set command changes: what a cut commits, and where Kestrel looks for the last change of the version. */
  readonly files: readonly string[];
}

export interface TagSource {
  readonly from: 'tag';
  readonly pattern: string;
}

export const VERSION_VARIABLE = 'KESTREL_VERSION';
export const COMMAND_MAX = 2_000;
export const COMMAND_FILES_MAX = 50;

export interface VersionPreset {
  readonly id: string;
  readonly label: string;
  readonly path: string;
  readonly field: string;
  readonly format: FileFormat;
}

/** The file presets, in the order the settings list them. The generic ones are last. */
export const VERSION_PRESETS: readonly VersionPreset[] = [
  { id: 'npm', label: 'JavaScript / TypeScript · npm', path: 'package.json', field: 'version', format: 'json' },
  { id: 'cargo', label: 'Rust · Cargo', path: 'Cargo.toml', field: 'package.version', format: 'toml' },
  { id: 'cargo-workspace', label: 'Rust · Cargo workspace', path: 'Cargo.toml', field: 'workspace.package.version', format: 'toml' },
  { id: 'python', label: 'Python · Project', path: 'pyproject.toml', field: 'project.version', format: 'toml' },
  { id: 'poetry', label: 'Python · Poetry', path: 'pyproject.toml', field: 'tool.poetry.version', format: 'toml' },
  { id: 'gradle-properties', label: 'Java / Kotlin · gradle.properties', path: 'gradle.properties', field: 'version', format: 'properties' },
  { id: 'gradle', label: 'Java / Kotlin · Gradle build file', path: 'build.gradle.kts', field: 'version', format: 'gradle' },
  { id: 'maven', label: 'Java · Maven', path: 'pom.xml', field: 'project.version', format: 'xml' },
  { id: 'dotnet', label: '.NET · MSBuild', path: 'Directory.Build.props', field: 'Project.PropertyGroup.Version', format: 'xml' },
  { id: 'pubspec', label: 'Dart / Flutter · pubspec', path: 'pubspec.yaml', field: 'version', format: 'yaml' },
  { id: 'helm', label: 'Helm · Chart', path: 'Chart.yaml', field: 'version', format: 'yaml' },
  { id: 'xcode', label: 'Apple · Xcode', path: 'App.xcodeproj/project.pbxproj', field: 'MARKETING_VERSION', format: 'xcode' },
  { id: 'text', label: 'Plain text', path: 'VERSION', field: '', format: 'text' },
  { id: 'json', label: 'JSON', path: '', field: 'version', format: 'json' },
  { id: 'toml', label: 'TOML', path: '', field: 'version', format: 'toml' },
  { id: 'yaml', label: 'YAML', path: '', field: 'version', format: 'yaml' },
  { id: 'pattern', label: 'Text pattern', path: '', field: 'version = "{version}"', format: 'pattern' },
];

export const formatOfSource = (source: FileSource): FileFormat => source.format ?? 'json';

/** The preset a stored file source was most likely made from: its format, place and file name; else its format's generic one, or the first of that format. */
export function presetOf(source: FileSource): VersionPreset {
  const format = formatOfSource(source);
  const name = (path: string): string => path.split('/').at(-1)!;
  const same = VERSION_PRESETS.filter(p => p.format === format);
  return same.find(p => p.path && name(p.path) === name(source.path) && (format === 'gradle' || format === 'xcode' || p.field === source.field))
    ?? same.find(p => p.path === '')
    ?? same[0]!;
}

/** What the place in the file is called for `format`, and an example of one; null when the file has no place to name. */
export const FIELD_HINTS: Readonly<Record<FileFormat, { readonly label: string; readonly example: string } | null>> = {
  json: { label: 'Field', example: 'package.version' },
  toml: { label: 'Field', example: 'package.version' },
  yaml: { label: 'Field', example: 'app.version' },
  xml: { label: 'Element', example: 'project.version' },
  properties: { label: 'Property', example: 'version' },
  gradle: { label: 'Property', example: 'android.defaultConfig.versionName' },
  xcode: { label: 'Build setting', example: 'MARKETING_VERSION' },
  text: null,
  pattern: { label: 'Text pattern', example: 'version = "{version}"' },
};

const CONTROL = /[\u0000-\u001f\u007f]/;

/** Why `field` names no place in a file of `format`, or null when it does. */
export function sourceFieldProblem(format: FileFormat, field: string): string | null {
  if (format === 'text') return field ? 'A plain text file holds only the version, so it has no field.' : null;
  if (format === 'json') return fieldProblem(field);
  if (!field) return `Enter where the version is in the file, such as ${FIELD_HINTS[format]!.example}.`;
  if (field.length > FIELD_MAX) return `The place of the version can be at most ${FIELD_MAX} characters.`;
  if (CONTROL.test(field)) return 'The place of the version is one line of text.';
  if (format === 'pattern') return field.split('{version}').length === 2 && field !== '{version}' ? null : 'Write the text around the version, with {version} once where the version stands, such as version = "{version}".';
  if (format === 'properties') return /[\s=:#!\\]/.test(field) ? `"${field}" is not a property name, such as version.` : null;
  if (format === 'xcode') return /^[A-Za-z_][A-Za-z0-9_]*$/.test(field) ? null : `"${field}" is not a build setting's name, such as MARKETING_VERSION.`;
  return field.split('.').some(part => part === '') ? `"${field}" is not a place in the file: write names separated by dots, such as ${FIELD_HINTS[format]!.example}.` : null;
}

type Fields = Readonly<Record<string, unknown>>;
const trimmed = (value: unknown): string | null => (typeof value === 'string' ? value.trim() : null);

/** Whether a stored source is one this version knows: a newer Kestrel's must be kept and said, never replaced. */
export const isKnownSource = (value: Fields): boolean => (value.from === 'file' && (value.format === undefined || FILE_FORMATS.some(f => f === value.format))) || value.from === 'commands' || value.from === 'tag';

export function readFileSource(value: Fields): Result<FileSource> {
  const path = trimmed(value.path);
  const field = trimmed(value.field);
  if (path === null || field === null) return refuse('Send the version file\'s path and field as text.');
  const format = value.format === undefined ? 'json' : FILE_FORMATS.find(f => f === value.format);
  if (!format) return refuse(`A version file is one of: ${FILE_FORMATS.join(', ')}.`);
  const problem = relativePathProblem(path, 'version file') ?? sourceFieldProblem(format, field);
  if (problem) return refuse(problem);
  return accept({ from: 'file', path, field, ...(format === 'json' ? {} : { format }) });
}

function commandProblem(command: string | null, what: string): string | null {
  if (!command) return `Enter the ${what} command.`;
  if (command.length > COMMAND_MAX) return `The ${what} command can be at most ${COMMAND_MAX} characters. Put a longer one in a script in the repository.`;
  return CONTROL.test(command) ? `The ${what} command is one line. Put a longer one in a script in the repository.` : null;
}

export function readCommandSource(value: Fields): Result<CommandSource> {
  const read = trimmed(value.read);
  const set = trimmed(value.set);
  const problem = commandProblem(read, 'read') ?? commandProblem(set, 'set');
  if (problem) return refuse(problem);
  if (!Array.isArray(value.files) || !value.files.every((f): f is string => typeof f === 'string')) return refuse('Send files as the list of files the set command changes.');
  const files = [...new Set(value.files.map(f => f.trim()).filter(Boolean))];
  if (!files.length) return refuse('List the files the set command changes, such as Cargo.toml, Cargo.lock.');
  if (files.length > COMMAND_FILES_MAX) return refuse(`List at most ${COMMAND_FILES_MAX} version files.`);
  const bad = files.map(f => relativePathProblem(f, 'version file')).find(p => p !== null);
  return bad ? refuse(bad) : accept({ from: 'commands', read: read!, set: set!, files });
}
