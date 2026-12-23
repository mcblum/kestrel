// A version in a TOML file (Cargo.toml, pyproject.toml), found with toml-eslint-parser, whose syntax tree keeps every
// value's place in the text. A Cargo member that takes its workspace's version, and a pyproject whose build tool works
// the version out, are refused with where to look instead.
import { getStaticTOMLValue, parseTOML } from 'toml-eslint-parser';
import { computed, missing, notText, one, refuse, repeated, unparsable, type Places } from './place.ts';

type Program = ReturnType<typeof parseTOML>;
type KeyValue = Extract<Program['body'][0]['body'][number], { type: 'TOMLKeyValue' }>;
type Value = KeyValue['value'];

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const at = (value: unknown, keys: readonly string[]): unknown => keys.reduce<unknown>((o, key) => (isObject(o) ? o[key] : undefined), value);
const keysOf = (entry: KeyValue): string[] => entry.key.keys.map((k) => (k.type === 'TOMLBare' ? k.name : k.value));

/** The values at `keys` under these entries, inline tables and dotted keys included. */
function valuesAt(entries: readonly KeyValue[], prefix: readonly (string | number)[], keys: readonly string[]): Value[] {
  return entries.flatMap((entry) => {
    const path = [...prefix, ...keysOf(entry)];
    if (path.length > keys.length || path.some((key, i) => key !== keys[i])) return [];
    if (path.length === keys.length) return [entry.value];
    return entry.value.type === 'TOMLInlineTable' ? valuesAt(entry.value.body, path, keys) : [];
  });
}

/** Why the version is inherited or worked out by a build tool rather than written here; null when it is not. */
function elsewhere(whole: unknown, path: string, field: string, keys: readonly string[]): string | null {
  const value = at(whole, keys);
  if (isObject(value) && value.workspace === true) return computed(path, field, 'It is the Cargo workspace\'s version: choose the Rust · Cargo workspace preset with the workspace\'s root Cargo.toml.');
  const dynamic = at(whole, [...keys.slice(0, -1), 'dynamic']);
  if (Array.isArray(dynamic) && dynamic.includes(keys.at(-1))) return computed(path, field, 'It is listed under "dynamic", so the project\'s build tool sets it: choose the file that tool reads, or use custom commands.');
  return null;
}

const basic = (version: string): string => `"${version.replace(/[\\"]/g, '\\$&')}"`;

export function tomlPlaces(text: string, path: string, field: string): Places {
  let program: Program;
  let whole: unknown;
  try {
    program = parseTOML(text);
    whole = getStaticTOMLValue(program);
  } catch (error) {
    return refuse(unparsable(path, 'TOML', error instanceof Error ? error.message : String(error)));
  }
  const keys = field.split('.');
  const reason = elsewhere(whole, path, field, keys);
  if (reason) return refuse(reason);
  const top = program.body[0].body;
  const found = top.flatMap((entry) => (entry.type === 'TOMLKeyValue' ? valuesAt([entry], [], keys) : valuesAt(entry.body, entry.resolvedKey, keys)));
  if (found.length === 0) return refuse(at(whole, keys) === undefined ? missing(path, field) : notText(path, field));
  if (found.length > 1) return refuse(repeated(path, field));
  const value = found[0]!;
  if (value.type !== 'TOMLValue' || value.kind !== 'string') return refuse(notText(path, field));
  const literal = value.style === 'literal';
  return one({ start: value.range[0], end: value.range[1], value: value.value, write: (version) => (literal && !version.includes('\'') ? `'${version}'` : basic(version)) });
}
