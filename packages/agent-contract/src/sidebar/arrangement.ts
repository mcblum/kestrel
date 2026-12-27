// The arrangement, for the whole account (docs/designs/account-sessions.md, 6.2; Matt, 2026-11-29: "one account,
// one view"). Pure. One mechanism for everything the user arranges: groups and the group each session is in, a
// session's tags and title, pins, the orders of the sidebar's lists, colours, the review requests
// dismissed, and the posts hidden from Feed.
//
// Everything arranged is a field: a key (`g|<group>|name`, `s|<session>|tags`, `p|session:<id>`, `o|projects`, ...)
// and a value, stamped with when it was last changed (`at`, ms, by the clock of the computer that changed it, and
// always past the field's stamp before, so a change made here wins over what it replaces whatever this clock says).
// A value of null is a field cleared: a group deleted, an unpin, a colour taken off; it travels as a tombstone.
//
// Each computer holds one sealed record in the list `arrangement`: every field it knows, with its stamp. Every
// computer merges every record with its own, per field the later stamp winning (`mergeFields`), and holds the result
// as its own. So all of them come to hold the same fields, a change on any computer travels to every other, a
// computer that leaves the account takes nothing with it (the others hold its fields too), and nobody writes over a
// record but its own. The model is what was seen and what is pinned (account-seen.ts), made general: the price is
// that every record repeats the others', a few hundred kilobytes at most, read from a handful of computers.
import type { Machine } from '../computers/machines.ts';

/** A JSON value a field may hold; null is a field cleared. */
export type FieldValue = string | number | boolean | null | readonly FieldValue[] | { readonly [key: string]: FieldValue };
/** `[at, value]`: when the field was last changed, and what it is. */
export type Stamped = readonly [at: number, value: FieldValue];
/** Field key -> its stamped value. */
export type Fields = Readonly<Record<string, Stamped>>;

export const NO_FIELDS: Fields = {};

/** The list every computer's record is in, before tagging. */
export const ARRANGEMENT_LIST = 'arrangement';
/** What a computer's record is filed under, before tagging. */
export const arrangementLabel = (machineId: string): string => `arrangement|${machineId}`;

/** As many fields with a value as a record carries; past it, the ones changed longest ago go. */
export const MAX_FIELDS = 20_000;
/** As many cleared fields as are remembered; past it, the oldest go (an older computer's copy could then come back). */
export const MAX_CLEARED = 2_000;
/** The longest key; a key is Kestrel's own words and ids. */
export const MAX_KEY = 400;
/** The longest value, as JSON: an order of a few thousand ids. */
export const MAX_VALUE = 200_000;
const MAX_MACHINE_ID = 200;

/** A value as JSON with every object's keys sorted, so the same value compares the same wherever it was made. */
const json = (value: FieldValue): string => JSON.stringify(value, (_k, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) : x));

/**
 * The later of two stamped values. On the same moment a value beats a cleared field, then the larger value as JSON,
 * so every computer picks the same.
 */
export function later(a: Stamped | undefined, b: Stamped | undefined): Stamped | undefined {
  if (!a) return b;
  if (!b) return a;
  if (a[0] !== b[0]) return a[0] > b[0] ? a : b;
  if ((a[1] === null) !== (b[1] === null)) return a[1] === null ? b : a;
  return json(a[1]) >= json(b[1]) ? a : b;
}

/** Every record as one: per field, the later. */
export function mergeFields(records: readonly Fields[]): Fields {
  const out: Record<string, Stamped> = {};
  for (const record of records) for (const [key, stamped] of Object.entries(record)) out[key] = later(out[key], stamped)!;
  return out;
}

/** The same value as JSON; texts, and a value compared with itself, without writing either out. */
const sameJson = (a: FieldValue, b: FieldValue): boolean => a === b || (!(typeof a === 'string' && typeof b === 'string') && json(a) === json(b));

/** The same fields with the same stamps and values. */
export function sameFields(a: Fields, b: Fields): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((k) => b[k] !== undefined && a[k]![0] === b[k]![0] && sameJson(a[k]![1], b[k]![1]));
}

/** The same stamp and value; an absent field is the same only as an absent field. */
export const sameStamped = (a: Stamped | undefined, b: Stamped | undefined): boolean => (!a || !b ? a === b : a[0] === b[0] && sameJson(a[1], b[1]));

/** Whether two values are the same; a field absent and a field cleared are the same. */
export const sameValue = (a: FieldValue | undefined, b: FieldValue | undefined): boolean => json(a ?? null) === json(b ?? null);

/** When a field the book has no entry for got the value this computer has, where that is known; see `stampChanges`. */
export type SetAt = (key: string) => number | undefined;

/** The stamp of what a computer had before it knew the account: older than anything the account changed since. */
export const BEFORE_THE_ACCOUNT = 1;

/**
 * `book` with what changed here stamped: every field of `current` whose value differs from the book's is stamped
 * `now` (past its stamp before); every field the book has with a value, that this computer `owns` and `current` no
 * longer has, is stamped cleared. A field this computer does not own and does not have (another computer's session)
 * is left as the book has it. The same object when nothing changed.
 *
 * A stamp says when the value was set, not when a pass noticed it. A field the book has no entry for (not even a
 * clear) is stamped by `setAt` where it knows when its value was set (never later than `now`): a session or group the
 * book has never seen has had its values since it was made (`setAtOf` in account-arrangement.ts), and everything a
 * computer had before it knew the account is stamped `BEFORE_THE_ACCOUNT`. So a value this computer has had all along
 * never beats a change another computer made after it was set, however late a pass first finds it.
 */
export function stampChanges(book: Fields, current: Readonly<Record<string, FieldValue>>, owns: (key: string) => boolean, now: number, setAt: SetAt = () => undefined): Fields {
  let out: Record<string, Stamped> | null = null;
  const put = (key: string, value: FieldValue) => {
    const before = book[key];
    out ??= { ...book };
    out[key] = [before ? Math.max(now, before[0] + 1) : Math.min(setAt(key) ?? now, now), value];
  };
  for (const [key, value] of Object.entries(current)) if (!sameValue(book[key]?.[1], value)) put(key, value);
  for (const [key, stamped] of Object.entries(book)) if (stamped[1] !== null && !(key in current) && owns(key)) put(key, null);
  return out ?? book;
}

/** `fields` with these keys set to these values, each stamped `now` (past its stamp before). */
export function stampSet(fields: Fields, values: Readonly<Record<string, FieldValue>>, now: number): Fields {
  const out: Record<string, Stamped> = { ...fields };
  for (const [key, value] of Object.entries(values)) out[key] = [Math.max(now, (fields[key]?.[0] ?? 0) + 1), value];
  return out;
}

/** `fields` without the keys `keep` says no to. The same object when it keeps them all. */
export function keepFields(fields: Fields, keep: (key: string, stamped: Stamped) => boolean): Fields {
  const entries = Object.entries(fields);
  const kept = entries.filter(([k, s]) => keep(k, s));
  return kept.length === entries.length ? fields : Object.fromEntries(kept);
}

/** Bounded as a record is: the values changed most recently, and the clears made most recently. */
export function boundFields(fields: Fields): Fields {
  const entries = Object.entries(fields);
  const values = entries.filter(([, s]) => s[1] !== null);
  const cleared = entries.filter(([, s]) => s[1] === null);
  if (values.length <= MAX_FIELDS && cleared.length <= MAX_CLEARED) return fields;
  const newest = (list: [string, Stamped][], max: number) => (list.length <= max ? list : [...list].sort((a, b) => b[1][0] - a[1][0] || a[0].localeCompare(b[0])).slice(0, max));
  return Object.fromEntries([...newest(values, MAX_FIELDS), ...newest(cleared, MAX_CLEARED)]);
}

const object = (value: unknown): Record<string, unknown> | null => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const isStamp = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** A value as JSON gives it back: only what `FieldValue` allows. */
function isFieldValue(value: unknown, depth = 0): value is FieldValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (depth > 4) return false;
  if (Array.isArray(value)) return value.every((v) => isFieldValue(v, depth + 1));
  const o = object(value);
  return o !== null && Object.values(o).every((v) => isFieldValue(v, depth + 1));
}

/** Stored or sent fields, kept only where they are well formed, and bounded. */
export function asFields(value: unknown): Fields {
  const o = object(value);
  if (!o) return NO_FIELDS;
  const out: Record<string, Stamped> = {};
  for (const [key, raw] of Object.entries(o)) {
    if (!key || key.length > MAX_KEY || !Array.isArray(raw) || raw.length !== 2 || !isStamp(raw[0]) || !isFieldValue(raw[1])) continue;
    if (json(raw[1]).length > MAX_VALUE) continue;
    out[key] = [raw[0], raw[1]];
  }
  return boundFields(out);
}

/**
 * A book as this computer stored it (field-book.ts): only what `Fields` allows, and nothing bounded. The limits above are
 * for what travels, and whoever sends keeps to them (`travelling` in account-followups.ts drops whole checklists);
 * reading them into a computer's own store would lose what it saved.
 */
export function asStoredFields(value: unknown): Fields {
  const o = object(value);
  if (!o) return NO_FIELDS;
  const out: Record<string, Stamped> = {};
  for (const [key, raw] of Object.entries(o)) {
    if (!key || !Array.isArray(raw) || raw.length !== 2 || !isStamp(raw[0]) || !isFieldValue(raw[1])) continue;
    out[key] = [raw[0], raw[1]];
  }
  return out;
}

/** Whether a field fits a record: its key and its value as JSON within the limits. */
export const fieldFits = (key: string, stamped: Stamped): boolean => key.length > 0 && key.length <= MAX_KEY && json(stamped[1]).length <= MAX_VALUE;

/** A computer's record as it is sealed: the fields that travel and the computer, nothing else. */
export interface ArrangementRecord {
  v: 1;
  kind: 'arrangement';
  machine: Machine;
  fields: Fields;
}

export const arrangementRecordOf = (machine: Machine, fields: Fields): ArrangementRecord => ({ v: 1, kind: 'arrangement', machine: { id: machine.id, name: machine.name }, fields });

/** A record as opened, or null when it is not one. Which machine may write it, and under which id, are the caller's to check. */
export function asArrangementRecord(raw: unknown): { machineId: string; fields: Fields } | null {
  const r = object(raw);
  const machine = r ? object(r.machine) : null;
  const machineId = machine && typeof machine.id === 'string' && machine.id.length > 0 && machine.id.length < MAX_MACHINE_ID ? machine.id : null;
  if (!r || r.kind !== 'arrangement' || !machineId) return null;
  return { machineId, fields: asFields(r.fields) };
}
