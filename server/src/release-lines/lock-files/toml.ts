// The packages of a TOML lock file (Cargo.lock, uv.lock), found with toml-eslint-parser, whose syntax tree keeps every
// value's place in the text.
import { getStaticTOMLValue, parseTOML } from 'toml-eslint-parser';
import type { Edit } from './shared.ts';

type Program = ReturnType<typeof parseTOML>;
type Table = Extract<Program['body'][0]['body'][number], { type: 'TOMLTable' }>;
type KeyValue = Table['body'][number];
export type Value = KeyValue['value'];

export const tomlValue = (text: string): unknown => getStaticTOMLValue(parseTOML(text));

const keyOf = (entry: KeyValue): string => entry.key.keys.map((k) => (k.type === 'TOMLBare' ? k.name : k.value)).join('.');
export const fieldsIn = (entries: readonly KeyValue[]): ReadonlyMap<string, Value> => new Map(entries.map((e) => [keyOf(e), e.value]));

/** A string's own text; null for any other value. */
export const textOf = (value: Value | undefined): string | null => (value?.type === 'TOMLValue' && value.kind === 'string' ? value.value : null);
/** The fields of an inline table; none for any other value. */
export const inlineOf = (value: Value | undefined): ReadonlyMap<string, Value> => (value?.type === 'TOMLInlineTable' ? fieldsIn(value.body) : new Map());

export interface LockPackage {
  readonly fields: ReadonlyMap<string, Value>;
  /** The values of the tables kept under it, such as `[package.optional-dependencies]`. */
  readonly below: readonly Value[];
}

/** Every `[[package]]` of the lock file, with the tables that belong to it. Throws when it is not TOML. */
export function packagesIn(text: string): LockPackage[] {
  const found = new Map<number, { fields: ReadonlyMap<string, Value>; below: Value[] }>();
  for (const table of parseTOML(text).body[0].body) {
    if (table.type !== 'TOMLTable' || table.resolvedKey[0] !== 'package' || typeof table.resolvedKey[1] !== 'number') continue;
    const at = table.resolvedKey[1];
    if (table.resolvedKey.length === 2) found.set(at, { fields: fieldsIn(table.body), below: [] });
    else found.get(at)?.below.push(...table.body.map((e) => e.value));
  }
  return [...found.values()];
}

/** The edit that makes the string `value` say `to`, whose last characters are `was`; null when it says so already. */
export function retext(value: Value, was: string, to: string): Edit | null {
  // Between the quotes, from the end: what comes before the version (a package's name) stays.
  return was === to ? null : { start: value.range[1] - 1 - was.length, end: value.range[1] - 1, text: to };
}
