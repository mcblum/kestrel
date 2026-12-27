// A person's edit of one factory store record (docs/designs/factories.md, section 15, "Editing a record"): reading the
// JSON they typed without changing any of it, which top-level fields the draft changed, and what becomes of the draft
// when the record changed in the store meanwhile. Pure rules: the page draws them, the server checks the write.
import { STORE_DEPTH_MAX, type StoreValue } from '@kestrel/agent-contract/factories';

export type StoreFields = Readonly<Record<string, StoreValue>>;

/** What was typed, as fields (or the value of one place in them); or what is wrong with it, and the character it is wrong at. */
type Problem = { problem: string; at: number };
export type StoreSource = { fields: StoreFields } | Problem;

/** A record's fields as the editor writes them. */
export const storeSourceText = (fields: StoreFields): string => JSON.stringify(fields, null, 2);

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const WORD = /true|false|null/y;
export const STORE_NUMBER_PROBLEM = 'This number can’t be kept exactly. Shorten it, or put it in quotes to keep it as text.';

/** A decimal as its digits and power of ten, so 1.50, 15e-1 and 1.5 are one number. */
function decimal(text: string): string {
  const [, whole = '', fraction = '', power = '0'] = /^-?(\d*)\.?(\d*)(?:[eE]([+-]?\d+))?$/.exec(text) ?? [];
  const digits = (whole + fraction).replace(/^0+/, '');
  const short = digits.replace(/0+$/, '');
  return short && `${short}e${Number(power) - fraction.length + digits.length - short.length}`;
}

/** Whether JavaScript's number for this text is the number written: 12345678901234567890 becomes another one. */
export const storeNumberExact = (text: string): boolean => {
  const number = Number(text);
  return Number.isFinite(number) && decimal(String(number)) === decimal(text);
};

class Stop extends Error {
  readonly at: number;
  constructor(at: number, message: string) {
    super(message);
    this.at = at;
  }
}

/**
 * Reads JSON as it was typed, or says what stops it. JSON.parse alone would keep the last of two equal keys and round a long number without a word,
 * and says where it stopped in each browser's own way, so the text is gone through first.
 */
export function readStoreJson(text: string): { value: StoreValue } | Problem {
  let at = 0;
  const line = (where: number) => text.slice(0, where).split('\n');
  const invalid = (where: number, reason: string): never => {
    const lines = line(where);
    throw new Stop(where, `Invalid JSON at line ${lines.length}, column ${lines.at(-1)!.length + 1}. ${reason}`);
  };
  const next = (): string => {
    while (at < text.length && ' \t\n\r'.includes(text[at]!)) at++;
    return text[at] ?? '';
  };
  const expected = (what: string) => (at >= text.length ? invalid(at, 'The document ends too soon.') : invalid(at, `Expected ${what}.`));
  const word = (pattern: RegExp): string => {
    pattern.lastIndex = at;
    const found = pattern.exec(text)?.[0] ?? '';
    at += found.length;
    return found;
  };
  const string = (): string => {
    const start = at++;
    for (; text[at] !== '"'; at++) {
      if (at >= text.length) invalid(start, 'This text has no closing quote.');
      if (text[at]! < ' ') invalid(at, 'Text can’t run over a line or hold a tab. Write \\n or \\t.');
      if (text[at] === '\\' && !/^\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4})/.test(text.slice(at, at + 6))) invalid(at, 'Write a backslash as \\\\.');
      if (text[at] === '\\') at++;
    }
    return JSON.parse(text.slice(start, ++at)) as string;
  };
  const value = (depth: number): void => {
    const first = next();
    if (first === '"') return void string();
    if (first === '{' || first === '[') {
      if (depth > STORE_DEPTH_MAX) throw new Stop(at, `Lists and objects can nest up to ${STORE_DEPTH_MAX} deep in a field. Flatten this one.`);
      return first === '{' ? object(depth) : list(depth);
    }
    const start = at;
    if (word(WORD)) return;
    const number = word(NUMBER);
    if (!number) expected('a value');
    if (!storeNumberExact(number)) throw new Stop(start, `Line ${line(start).length}: ${STORE_NUMBER_PROBLEM}`);
  };
  /** After an entry: whether another follows. */
  const more = (end: string): boolean => {
    const mark = next();
    if (mark !== ',' && mark !== end) expected(`a comma or ${end}`);
    at++;
    return mark === ',';
  };
  const list = (depth: number): void => {
    at++;
    if (next() === ']') return void at++;
    do value(depth + 1); while (more(']'));
  };
  const object = (depth: number): void => {
    const keys = new Set<string>();
    at++;
    if (next() === '}') return void at++;
    do {
      if (next() !== '"') expected('a name in double quotes');
      const start = at;
      const key = string();
      if (keys.has(key)) throw new Stop(start, `Two keys have the same name on line ${line(start).length}. Rename one before saving.`);
      keys.add(key);
      if (next() !== ':') expected('a colon');
      at++;
      value(depth + 1);
    } while (more('}'));
  };
  try {
    value(0);
    if (next()) invalid(at, 'Nothing can follow the end of it.');
    return { value: JSON.parse(text) as StoreValue };
  } catch (error) {
    if (error instanceof Stop) return { problem: error.message, at: error.at };
    throw error;
  }
}

/** Reads a whole record's JSON: an object of named fields. */
export function readStoreSource(text: string): StoreSource {
  const read = readStoreJson(text);
  if ('problem' in read) return read;
  if (typeof read.value === 'object' && read.value !== null && !Array.isArray(read.value)) return { fields: read.value as StoreFields };
  const list = Array.isArray(read.value);
  const typed = text.trim();
  const example = typed.length <= 24 && !typed.includes('\n') ? typed : list ? '[…]' : '"…"';
  return { problem: `A record is a JSON object. Put ${list ? 'the list' : 'the value'} in a named field, such as { "${list ? 'items' : 'value'}": ${example} }.`, at: text.search(/\S/) };
}

const has = (fields: StoreFields, name: string): boolean => Object.hasOwn(fields, name);
/** Equal as written, the order of nested keys included: nothing the user typed is taken for nothing. */
const same = (a: StoreFields, b: StoreFields, name: string): boolean =>
  has(a, name) === has(b, name) && (!has(a, name) || JSON.stringify(a[name]) === JSON.stringify(b[name]));

export interface StoreFieldChange { name: string; kind: 'added' | 'changed' | 'removed' }

/** The top-level fields that differ, in the order they are met. */
export const storeFieldChanges = (before: StoreFields, after: StoreFields): StoreFieldChange[] =>
  [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((name) => !same(before, after, name))
    .map((name) => ({ name, kind: !has(after, name) ? 'removed' : has(before, name) ? 'changed' : 'added' }));

/** What a save sends: the fields the draft changed, whole, and the names it took off. Nothing else of the record. */
export function storeDraftWrite(before: StoreFields, draft: StoreFields): { fields: StoreFields; remove: string[] } {
  const changes = storeFieldChanges(before, draft);
  return {
    fields: Object.fromEntries(changes.filter(({ kind }) => kind !== 'removed').map(({ name }) => [name, draft[name]!])),
    remove: changes.filter(({ kind }) => kind === 'removed').map(({ name }) => name),
  };
}

/** The fields changed both in the draft and in the store since `before`, and not to the same thing. */
export const storeDraftOverlaps = (before: StoreFields, latest: StoreFields, draft: StoreFields): string[] =>
  storeFieldChanges(before, draft).map(({ name }) => name).filter((name) => !same(before, latest, name) && !same(latest, draft, name));

/**
 * The draft made again over what the store has now: its changes where only it changed a field, the store's everywhere
 * else, and for the fields both changed, whichever is `kept`.
 */
export function rebaseStoreDraft(before: StoreFields, latest: StoreFields, draft: StoreFields, kept: 'mine' | 'latest'): StoreFields {
  const theirs = new Set(kept === 'latest' ? storeDraftOverlaps(before, latest, draft) : []);
  const next = new Map(Object.entries(latest));
  for (const { name, kind } of storeFieldChanges(before, draft)) {
    if (theirs.has(name)) continue;
    if (kind === 'removed') next.delete(name);
    else next.set(name, draft[name]!);
  }
  return Object.fromEntries(next);
}

export type StoreValueEdit = { set: StoreValue } | { insert: StoreValue } | { rename: string } | 'remove';

/** `value` with one edit made at `path`. Every other value, and the order of every key, stays as it was. */
export function editStoreValue(value: StoreValue, path: readonly (string | number)[], edit: StoreValueEdit): StoreValue {
  const [key, ...deeper] = path;
  if (key === undefined) return typeof edit === 'object' && 'set' in edit ? edit.set : value;
  const entry = (from: string | number, inner: StoreValue): [string | number, StoreValue][] => {
    if (deeper.length) return [[from, editStoreValue(inner, deeper, edit)]];
    if (edit === 'remove') return [];
    if ('rename' in edit) return [[edit.rename, inner]];
    return 'set' in edit ? [[from, edit.set]] : [[from, edit.insert], [from, inner]];
  };
  if (Array.isArray(value)) {
    const items = (value as readonly StoreValue[]).flatMap((inner, at) => (at === Number(key) ? entry(at, inner).map(([, item]) => item) : [inner]));
    return typeof edit === 'object' && 'insert' in edit && !deeper.length && Number(key) >= value.length ? [...items, edit.insert] : items;
  }
  if (typeof value !== 'object' || value === null) return value;
  const fields = Object.entries(value).flatMap(([name, inner]) => (name === String(key) ? entry(name, inner) : [[name, inner] as [string, StoreValue]]));
  if (!deeper.length && !Object.hasOwn(value, String(key)) && typeof edit === 'object' && !('rename' in edit)) fields.push([String(key), 'set' in edit ? edit.set : edit.insert]);
  return Object.fromEntries(fields);
}
