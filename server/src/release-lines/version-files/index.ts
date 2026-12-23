// Reading and writing the version in a project's version file (release-lines-plan.md, B.13), for each format a file
// source names. A write replaces only the characters of the version, in the file's own quoting, and is read back before
// anyone uses it: a version the format cannot hold is refused, and every other byte stays as it was.
import { formatOfSource, readVersionField, versionTextProblem, writeVersionField, type FileFormat, type FileSource, type Result } from '@kestrel/release-lines';
import { gradlePlaces } from './gradle.ts';
import { refuse, type Places } from './place.ts';
import { propertiesPlaces } from './properties.ts';
import { patternPlaces, wholeFilePlaces } from './text.ts';
import { tomlPlaces } from './toml.ts';
import { xcodePlaces } from './xcode.ts';
import { xmlPlaces } from './xml.ts';
import { yamlPlaces } from './yaml.ts';

const FINDERS: Record<Exclude<FileFormat, 'json'>, (text: string, path: string, field: string) => Places> = {
  toml: tomlPlaces,
  yaml: yamlPlaces,
  xml: xmlPlaces,
  properties: propertiesPlaces,
  gradle: gradlePlaces,
  xcode: xcodePlaces,
  text: wholeFilePlaces,
  pattern: patternPlaces,
};

/** A byte-order mark is the file's own first character, never part of what a format parses. */
const unmarked = (text: string): { mark: string; body: string } => (text.startsWith('\uFEFF') ? { mark: '\uFEFF', body: text.slice(1) } : { mark: '', body: text });

const hold = (path: string, version: string): string => `${path} cannot hold the version ${JSON.stringify(version)} as it is written there. Choose another version, or use custom commands.`;

/** The version the file's text says under `source`, exactly as the project writes it, or why it cannot be read. */
export function readFileVersion(text: string, source: FileSource): Result<string> {
  const { body } = unmarked(text);
  const format = formatOfSource(source);
  const places = format === 'json' ? null : FINDERS[format](body, source.path, source.field);
  if (places && !places.ok) return places;
  const read = places ? { ok: true as const, value: places.value[0]!.value } : readVersionField(body, source.field);
  if (!read.ok) return read;
  const { value } = read;
  const problem = versionTextProblem(value);
  return problem ? refuse(`${source.path} says ${JSON.stringify(value.slice(0, 80))}, which is not a version. ${problem}`) : { ok: true, value };
}

/** The file's text with its version replaced by `version` and nothing else changed, or why it cannot be written. */
export function writeFileVersion(text: string, source: FileSource, version: string): Result<string> {
  const { mark, body } = unmarked(text);
  const format = formatOfSource(source);
  let next: string;
  if (format === 'json') {
    const written = writeVersionField(body, source.field, version);
    if (!written.ok) return written;
    next = written.value;
  } else {
    const places = FINDERS[format](body, source.path, source.field);
    if (!places.ok) return places;
    // Last place first, so the ones before it keep their offsets.
    next = [...places.value].sort((a, b) => b.start - a.start).reduce((t, p) => t.slice(0, p.start) + p.write(version) + t.slice(p.end), body);
  }
  const back = readFileVersion(next, source);
  return back.ok && back.value === version ? { ok: true, value: mark + next } : refuse(hold(source.path, version));
}

/** A file's bytes as text, or null when they are not UTF-8 text Kestrel could write back unchanged. */
export function textOfBytes(bytes: Buffer): string | null {
  const text = bytes.toString('utf8');
  return Buffer.from(text, 'utf8').equals(bytes) ? text : null;
}

export const notUtf8 = (path: string): string => `${path} is not UTF-8 text, so Kestrel cannot change its version without changing the rest. Save it as UTF-8, or use custom commands.`;
