// Bearings' settings, the user's corrections and what each computer spent, for the whole account (docs/designs/
// bearings.md, section 5; Matt, 2026-12-06: "The same should be true for Bearings. There's just always one set of
// things."). Pure. One book of stamped fields (shared/arrangement.ts), kept by bearings/book.ts and shared by
// connect/link/bearings-sync.ts like the followups' (book-sync.ts):
//
//   b|set|<name>                         one setting (on, since, onAt, includeImported, customModel, reading, placing, limits, lead)
//   b|hide|<bearing id>                  true while that bearing is hidden
//   b|dismiss|<moment id>                true while that follow-up is dismissed
//   b|spend|<machine>|<day>|<kind>|<agent>|<model>   what that computer's asks spent that day (bearings-spend.ts's totals)
//
// A computer's spend is its own: it is sent from its own tally (`withOwnSpend`), never taken back from the account, and
// every other computer's is added to it for the view, so "what did this spend" has one answer on every device.
import { sanitizeBearingsSettings, type BearingsSettings } from '@kestrel/agent-host/shared/bearings-settings';
import { ASK_KINDS, SPEND_DAYS_KEPT, spendRowOf, type AskKind, type SpendRow } from '@kestrel/agent-host/shared/bearings-spend';
import { keepFields, sameValue, stampSet, type FieldValue, type Fields, type Stamped } from '@kestrel/agent-contract/shared/arrangement';
import type { Agent } from '@kestrel/agent-contract/model';

/** The list every computer's record is in, before tagging. */
export const BEARINGS_LIST = 'bearings';
/** What a computer's record is filed under, before tagging. */
export const bearingsLabel = (machineId: string): string => `bearings|${machineId}`;

const SETTINGS = ['on', 'since', 'onAt', 'includeImported', 'customModel', 'reading', 'placing', 'limits', 'lead'] as const satisfies readonly (keyof BearingsSettings)[];
const SET = 'b|set|';
const HIDE = 'b|hide|';
const DISMISS = 'b|dismiss|';
const SPEND = 'b|spend|';

export const settingField = (name: (typeof SETTINGS)[number]): string => `${SET}${name}`;
export const hideField = (id: string): string => `${HIDE}${id}`;
export const dismissField = (id: string): string => `${DISMISS}${id}`;

/** The settings as the book has them; a setting it lacks is its default. */
export function settingsOfBook(book: Fields): BearingsSettings {
  const raw: Record<string, unknown> = {};
  for (const name of SETTINGS) {
    const value = book[settingField(name)]?.[1];
    if (value !== undefined && value !== null) raw[name] = value;
  }
  return sanitizeBearingsSettings(raw);
}

/** The settings as fields. */
export function fieldsOfSettings(settings: BearingsSettings): Record<string, FieldValue> {
  const out: Record<string, FieldValue> = {};
  for (const name of SETTINGS) out[settingField(name)] = (settings[name] ?? null) as FieldValue;
  return out;
}

/** The book with the settings that differ from what it has set, stamped `now`; the same object when none differ. */
export function bookWithSettings(book: Fields, settings: BearingsSettings, now: number): Fields {
  const before = settingsOfBook(book);
  const changed: Record<string, FieldValue> = {};
  const after = fieldsOfSettings(settings);
  const was = fieldsOfSettings(before);
  for (const [key, value] of Object.entries(after)) if (!sameValue(was[key], value)) changed[key] = value;
  return Object.keys(changed).length ? stampSet(book, changed, now) : book;
}

/** Whether the book holds any setting at all: false before the settings were first kept here. */
export const hasSettings = (book: Fields): boolean => SETTINGS.some((name) => book[settingField(name)] !== undefined);

const idsOf = (book: Fields, prefix: string): string[] => Object.keys(book).filter((k) => k.startsWith(prefix) && book[k]![1] === true).map((k) => k.slice(prefix.length));

export const hiddenOf = (book: Fields): string[] => idsOf(book, HIDE).sort();
export const dismissedOf = (book: Fields): Set<string> => new Set(idsOf(book, DISMISS));

const spendKey = (machine: string, row: Pick<SpendRow, 'day' | 'kind' | 'agent' | 'model'>): string => `${SPEND}${machine}|${row.day}|${row.kind}|${row.agent}|${row.model}`;
const NUMBERS = ['asks', 'failed', 'unreported', 'passedOver', 'input', 'cacheRead', 'cacheWrite', 'output', 'moments'] as const;

/** A spend field read back: the computer and its row; null when it is not one. */
function spendOfField(key: string, value: FieldValue): { machine: string; row: SpendRow } | null {
  if (!key.startsWith(SPEND) || value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const parts = key.slice(SPEND.length).split('|');
  if (parts.length < 5) return null;
  const [machine, day, kind, agent] = parts as [string, string, string, string];
  const model = parts.slice(4).join('|');
  if (!(ASK_KINDS as readonly string[]).includes(kind) || !/^\d{4}-\d\d-\d\d$/.test(day)) return null;
  const v = value as Record<string, FieldValue>;
  return { machine, row: spendRowOf({ day, kind: kind as AskKind, agent: agent as Agent, model, ...Object.fromEntries(NUMBERS.map((n) => [n, typeof v[n] === 'number' ? v[n] : 0])) } as SpendRow) };
}

/** What every other computer of the account spent, as rows (`me`'s own is its tally's, never the account's copy). */
export function othersSpend(book: Fields, me: string | null): SpendRow[] {
  return Object.entries(book).flatMap(([key, [, value]]) => {
    const found = spendOfField(key, value);
    return found && found.machine !== me ? [found.row] : [];
  });
}

/**
 * The book with `me`'s spend as its own tally says it: each row a field, stamped by its count of asks (a row only
 * grows, so the later is the larger), and none of `me`'s the tally no longer has. Pure.
 */
export function withOwnSpend(book: Fields, me: string, rows: readonly SpendRow[]): Fields {
  const out: Record<string, Stamped> = { ...keepFields(book, (key) => !key.startsWith(`${SPEND}${me}|`)) };
  for (const row of rows) {
    const value = Object.fromEntries(NUMBERS.map((n) => [n, row[n]])) as Record<string, FieldValue>;
    out[spendKey(me, row)] = [Math.max(1, row.asks), value];
  }
  return out;
}

/** The account's fields as this computer keeps them: its own spend is its tally's, not the account's. */
export const withoutOwnSpend = (fields: Fields, me: string): Fields => keepFields(fields, (key) => !key.startsWith(`${SPEND}${me}|`));

/** The book without spend older than the days kept (`oldestDay`, `YYYY-MM-DD`). */
export const withoutOldSpend = (book: Fields, oldestDay: string): Fields => keepFields(book, (key) => {
  if (!key.startsWith(SPEND)) return true;
  const day = key.slice(SPEND.length).split('|')[1] ?? '';
  return day >= oldestDay;
});

export { SPEND_DAYS_KEPT };
