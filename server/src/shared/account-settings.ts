// How Kestrel behaves, for the whole account (worker-nodes.md 18.6, decision 1; "There is always one set of things",
// CLAUDE.md). Pure and browser-safe.
//
// The behaviour settings that used to be one named value in each computer's settings table (model presets and Who does
// what, Workflow's rows, Git's, Code reviews') are stamped fields in one book (shared/arrangement.ts's `Fields`, merged
// per field, the later stamp winning), kept by every computer (settings/book.ts) and, with an account, carried by
// connect/link/book-sync.ts as one sealed record per computer (`settings|<machine id>`).
//
// Each setting keeps the key it was stored under (`who-does-what`, `git`, `review-requests`, ...), and its value is laid
// out as fields:
//
//   <key>                      a setting that is one value (the inactivity timeout, the commands kept)
//   <key>|<prop>               each property of a setting that is an object (`git|branchPrefix`, `git|autopilot`)
//   <key>|<prop>|@<scope>      a project in a setting's list of projects (`review-requests|projects|@account|...`),
//                              true or cleared; `<key>|<prop>` then says `all` or `list`
//
// A project is named by the scope every computer knows it by (`account|<repository key>`, shared/account-projects.ts),
// or, for a plain folder, by its id, which is this computer's own and never leaves it. A setting's properties that are a
// computer's own (`local`) stay in its settings table and never become fields. A field whose text has the shape of a
// key never leaves this computer.
import type { Fields, FieldValue } from '@kestrel/agent-contract/shared/arrangement';
import { keyShapeIn } from '@kestrel/agent-contract/shared/setup-record';

/** The list every computer's record is in, before tagging. */
export const SETTINGS_LIST = 'settings';
/** What a computer's record is filed under, before tagging. */
export const settingsLabel = (machineId: string): string => `settings|${machineId}`;

/** Where a setting is drawn: the page of Settings it belongs to. */
export type SettingsArea = 'models' | 'workflow' | 'git' | 'reviews';

/** A property of a setting that names projects: one project (`one`), or `all` or a list of them (`list`). */
export interface ProjectProp {
  prop: string;
  kind: 'one' | 'list';
}

/** One setting kept on the account. */
export interface AccountSetting {
  /** The settings key it was (and on a downgrade is again) stored under. */
  key: string;
  area: SettingsArea;
  /** `value`: one field; `object`: a field per property. */
  shape: 'value' | 'object';
  /** What it is with nothing stored: only fields that differ from it are taken in from the local value. */
  fallback: unknown;
  /** Properties that are a computer's own: kept in its settings table, never fields. */
  local?: readonly string[];
  projects?: ProjectProp;
  /**
   * Each property's value is an object naming a project by scope under this name (the session presets' `project`): it
   * leaves this computer only when that scope does. Null there names no project (an Unscoped preset), which travels.
   */
  scopeProp?: string;
}

/** A project's scope from its local id, or null for one that is gone; and the local ids a scope names here. */
export interface ProjectNames {
  scopeOf(projectId: string): string | null;
  idsOf(scope: string): readonly string[];
}

const obj = (value: unknown): Record<string, unknown> | null => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const AT = '|@';
const ALL = 'all';
const LIST = 'list';

/** The field a property is kept in. */
export const settingField = (entry: AccountSetting, prop?: string): string => (prop === undefined ? entry.key : `${entry.key}|${prop}`);
const projectField = (entry: AccountSetting, prop: string, scope: string): string => `${entry.key}|${prop}${AT}${scope}`;

/** Whether a field is one of this setting's. */
export const ownsField = (entry: AccountSetting, field: string): boolean => (entry.shape === 'value' ? field === entry.key : field.startsWith(`${entry.key}|`));

/** A value as a field may hold it: JSON's own, nothing else (undefined is left out). */
const asField = (value: unknown): FieldValue | undefined => (value === undefined ? undefined : (JSON.parse(JSON.stringify(value)) as FieldValue));

/**
 * The fields a value of this setting is, by the scopes its projects are known by: never its `local` properties. A
 * project that is gone is left out.
 */
export function fieldsOfSetting(entry: AccountSetting, value: unknown, names: Pick<ProjectNames, 'scopeOf'>): Record<string, FieldValue> {
  if (entry.shape === 'value') {
    const v = asField(value);
    return v === undefined ? {} : { [entry.key]: v };
  }
  const o = obj(value) ?? {};
  const out: Record<string, FieldValue> = {};
  for (const [prop, raw] of Object.entries(o)) {
    if (entry.local?.includes(prop)) continue;
    if (entry.projects?.prop === prop) {
      if (entry.projects.kind === 'one') {
        const scope = typeof raw === 'string' ? names.scopeOf(raw) : null;
        out[settingField(entry, prop)] = scope;
        continue;
      }
      if (raw === ALL) {
        out[settingField(entry, prop)] = ALL;
        continue;
      }
      out[settingField(entry, prop)] = LIST;
      for (const id of Array.isArray(raw) ? raw : []) {
        const scope = typeof id === 'string' ? names.scopeOf(id) : null;
        if (scope) out[projectField(entry, prop, scope)] = true;
      }
      continue;
    }
    const v = asField(raw);
    if (v !== undefined) out[settingField(entry, prop)] = v;
  }
  return out;
}

/**
 * The setting as this computer keeps it, from the book's fields and, for its `local` properties, what this computer
 * stored; null when neither holds anything (the setting's own reader then uses its default).
 */
export function settingOfFields(entry: AccountSetting, book: Fields, names: Pick<ProjectNames, 'idsOf'>, local: unknown = null): unknown {
  const held = Object.entries(book).filter(([field, [, value]]) => value !== null && ownsField(entry, field));
  const localProps = Object.fromEntries(Object.entries(obj(local) ?? {}).filter(([prop]) => entry.local?.includes(prop)));
  if (entry.shape === 'value') return held.find(([field]) => field === entry.key)?.[1][1] ?? null;
  if (held.length === 0 && Object.keys(localProps).length === 0) return null;
  const out: Record<string, unknown> = { ...localProps };
  const projects = entry.projects;
  for (const [field, [, value]] of held) {
    const prop = field.slice(entry.key.length + 1);
    if (prop.includes(AT)) continue;
    if (projects?.prop === prop && projects.kind === 'one') {
      out[prop] = typeof value === 'string' ? (names.idsOf(value)[0] ?? null) : null;
      continue;
    }
    if (projects?.prop === prop && projects.kind === 'list') {
      if (value === ALL) {
        out[prop] = ALL;
        continue;
      }
      const prefix = `${entry.key}|${prop}${AT}`;
      const scopes = held.filter(([f, [, v]]) => f.startsWith(prefix) && v === true).map(([f]) => f.slice(prefix.length));
      out[prop] = [...new Set(scopes.flatMap((s) => names.idsOf(s)))];
      continue;
    }
    out[prop] = value;
  }
  return out;
}

/**
 * What a change of this setting here sets in the book: each field whose value differs from the book's, and a field the
 * book holds that the new value no longer has, cleared. A project picked on another computer that this one does not
 * have is never cleared from here: this computer could not show it, so its absence is not the user taking it out.
 */
export function changesOfSetting(entry: AccountSetting, book: Fields, next: unknown, names: Pick<ProjectNames, 'scopeOf' | 'idsOf'>): Record<string, FieldValue> {
  const fields = fieldsOfSetting(entry, next, names);
  const out: Record<string, FieldValue> = {};
  const same = (a: FieldValue | undefined, b: FieldValue | undefined) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const unknownHere = (field: string) => {
    const cut = field.indexOf(AT);
    return cut > 0 && names.idsOf(field.slice(cut + AT.length)).length === 0;
  };
  for (const [field, value] of Object.entries(fields)) if (!same(book[field]?.[1], value)) out[field] = value;
  for (const [field, [, value]] of Object.entries(book)) if (value !== null && ownsField(entry, field) && !(field in fields) && !unknownHere(field)) out[field] = null;
  return out;
}

/**
 * What a computer's value from before the setting was the account's writes into the book: only the fields that differ
 * from the default, so a computer with the defaults never overwrites a setting changed on another.
 */
export function migrationOfSetting(entry: AccountSetting, local: unknown, names: Pick<ProjectNames, 'scopeOf'>): Record<string, FieldValue> {
  if (local === null || local === undefined) return {};
  const fields = fieldsOfSetting(entry, local, names);
  const defaults = fieldsOfSetting(entry, entry.fallback, names);
  const out: Record<string, FieldValue> = {};
  for (const [field, value] of Object.entries(fields)) if (JSON.stringify(value) !== JSON.stringify(defaults[field] ?? null)) out[field] = value;
  // A list chosen here carries its `list` field with its projects, so the list is read as one.
  for (const field of Object.keys(out)) {
    const cut = field.indexOf(AT);
    if (cut > 0) out[field.slice(0, cut)] = LIST;
  }
  return out;
}

/** Whether a scope may leave this computer: a project by its account name that is not kept off. */
const scopeTravels = (scope: string, keptOff: ReadonlySet<string>): boolean => scope.startsWith('account|') && !keptOff.has(scope);

/** Whether a field is one of the book's, and may leave this computer. `keptOff`: account names of projects kept off. */
function travels(entries: readonly AccountSetting[], field: string, value: FieldValue, keptOff: ReadonlySet<string>): boolean {
  const entry = entries.find((e) => ownsField(e, field));
  if (!entry) return false;
  const cut = field.indexOf(AT);
  if (cut > 0) return scopeTravels(field.slice(cut + AT.length), keptOff);
  if (entry.projects?.kind === 'one' && field === settingField(entry, entry.projects.prop) && typeof value === 'string' && !scopeTravels(value, keptOff)) return false;
  if (entry.scopeProp && value !== null) {
    const scope = obj(value)?.[entry.scopeProp];
    if (scope !== null && (typeof scope !== 'string' || !scopeTravels(scope, keptOff))) return false;
  }
  return value === null || keyShapeIn(JSON.stringify(value)) === null;
}

/** What of the book leaves this computer: never a plain folder, a project kept off, or text with the shape of a key. */
export function travellingSettings(entries: readonly AccountSetting[], book: Fields, keptOff: ReadonlySet<string>): Fields {
  return Object.fromEntries(Object.entries(book).filter(([field, [, value]]) => travels(entries, field, value, keptOff)));
}

/** What of the account's fields this computer takes in: only the book's own, by account names. */
export function arrivingSettings(entries: readonly AccountSetting[], fields: Fields): Fields {
  return travellingSettings(entries, fields, new Set());
}

/** The areas a page of Settings draws as "All computers": every one of its settings is the account's. */
export const ACCOUNT_AREAS: readonly SettingsArea[] = ['models', 'workflow', 'git', 'reviews'];
