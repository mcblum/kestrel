// A field of the arrangement set back by the computer that had to carry it out and could not (issue 123). Pure.
//
// Some fields of the arrangement are a request to one computer: a session's archive is carried out by the computer the
// session runs on (account-archive.ts). Any device sets such a field; that computer carries it out when it next reads the
// account. When it cannot (a session under it still working, a failing archive script), it sets the field back: the
// value becomes `{ refused, by }`, which means "not done", stamped then (past the stamp it replaces), so it travels to
// every device as any change does and wins over the request it answers. The next request is a later stamp again.
//
// Not archive-specific: a session's delete (issue 135) and a workstream's archive (issue 124) set back the same way.
import { stampSet, type FieldValue, type Fields } from '@kestrel/agent-contract/shared/arrangement';
import { holdsKey } from '@kestrel/agent-contract/shared/project-material-record';

/** A field set back: why it was not done, and the computer that could not do it, as the account names it. */
export type SetBack = {
  refused: string;
  by: string;
};

/** The longest reason a set-back carries. */
export const SET_BACK_REASON_MAX = 200;
/** The longest computer name a set-back carries. */
const SET_BACK_BY_MAX = 100;
/** Said in place of a reason that has a key shape in it: the set-back still travels, without the text. */
export const SET_BACK_WITHHELD = 'It could not be done there. The reason is not shown here because it may hold a secret.';
/** Said in place of a computer name that cannot be sent. */
const SOME_COMPUTER = 'another computer';

const bounded = (text: string, max: number): string => {
  const plain = text.replace(/\s+/g, ' ').trim();
  return plain.length <= max ? plain : `${plain.slice(0, max - 1).trimEnd()}…`;
};

/** The value a field is set back to: the reason and the computer bounded, and never a text with a key shape in it. */
export function setBackValue(reason: string, by: string): SetBack {
  const refused = bounded(reason, SET_BACK_REASON_MAX);
  const name = bounded(by, SET_BACK_BY_MAX);
  return { refused: refused && !holdsKey(refused) ? refused : SET_BACK_WITHHELD, by: name && !holdsKey(name) ? name : SOME_COMPUTER };
}

/** A field's value as a set-back, or null when it is not one. */
export function asSetBack(value: FieldValue | undefined): SetBack | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const v = value as Readonly<Record<string, FieldValue>>;
  return typeof v.refused === 'string' && typeof v.by === 'string' ? { refused: v.refused, by: v.by } : null;
}

/** `fields` with `key` set back, stamped `now` (past the stamp it replaces, so it wins over the request it answers). */
export function setBack(fields: Fields, key: string, reason: string, by: string, now: number): Fields {
  return stampSet(fields, { [key]: setBackValue(reason, by) }, now);
}

/**
 * What this computer has now (`current`, compared with the book by `stampChanges`) with a set-back kept where it already
 * says what this computer has: a field this computer has as cleared (null), that the book holds set back, is the book's
 * set-back, so a later comparison never stamps a fresh clear over it and erases the reason. The same object when none.
 */
export function keepSetBacks(current: Readonly<Record<string, FieldValue>>, book: Fields | null): Readonly<Record<string, FieldValue>> {
  if (!book) return current;
  let out: Record<string, FieldValue> | null = null;
  for (const [key, value] of Object.entries(current)) {
    if (value !== null || !asSetBack(book[key]?.[1])) continue;
    out ??= { ...current };
    out[key] = book[key]![1];
  }
  return out ?? current;
}
