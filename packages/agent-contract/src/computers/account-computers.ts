// How something saved names a computer of the account: by its id, never by its display name, which its owner may change
// at any time. A name is for people: one typed when something is saved is read once, here (`computerIdOf`), and an id is
// shown as the computer's name now (`computerLabel` where the text is read back, `computerWords` in a sentence).
// The one rule for a workflow's `on` and a scheduled job's computers. Pure and browser-safe.
import type { Machine } from './machines.ts';

/**
 * The account's computers as this one knows them. `none`: no account, so there is only this computer. `unread`: the
 * account's list was not read since this start; the ids are the ones last accepted, but another computer may have joined
 * or been renamed since, so only ids and this computer's own name say anything. `read`: the list as the account has it.
 */
export interface AccountComputers {
  state: 'none' | 'unread' | 'read';
  /** This computer's id, or null with no account. */
  here: string | null;
  computers: readonly Machine[];
}

export const NO_ACCOUNT_COMPUTERS: AccountComputers = { state: 'none', here: null, computers: [] };

const plain = (name: string): string => name.trim().toLowerCase();

/** Whether `ref` (an id, or a name in something saved before ids were kept) is this computer. */
export const isComputerRef = (ref: string, id: string, names: readonly string[]): boolean => ref === id || names.some((name) => plain(name) === plain(ref));

/** The computers a reference may mean: the one with that id, else each with that name. */
export function computersMeant<T extends Machine>(ref: string, computers: readonly T[]): T[] {
  const exact = computers.filter((c) => c.id === ref);
  return exact.length > 0 ? exact : computers.filter((c) => isComputerRef(ref, c.id, [c.name]));
}

/** Those whose name may be trusted now: before the list is read, only this computer's own. */
const surelyMeant = (ref: string, account: AccountComputers): Machine[] =>
  computersMeant(ref, account.computers).filter((c) => account.state === 'read' || c.id === ref || c.id === account.here);

/** The ids a saved list means, in its order, and what of it means no computer known now. */
export function computersIn(on: readonly string[], account: AccountComputers): { ids: string[]; unknown: string[] } {
  const found = on.map((ref) => ({ ref, ids: surelyMeant(ref, account).map((c) => c.id) }));
  return { ids: [...new Set(found.flatMap((f) => f.ids))], unknown: found.filter((f) => f.ids.length === 0).map((f) => f.ref) };
}

/** `Name (id)`, as `computerLabel` writes a computer whose name alone would not say which it is. */
const LABELLED = /^.*\(([^()\s]+)\)$/;
const UNKNOWN_COMPUTER = 'unknown computer';

/**
 * The id of the computer someone named, by its id, its name (ignoring case) or its label, or why it cannot be told.
 * `kept`: what the saved thing names already, which stays as it is even when it means no computer now. With no account
 * there is no list to look in, so what was written is taken as it is.
 */
export function computerIdOf(given: string, account: AccountComputers, kept: readonly string[] = []): { id: string } | { problem: string } {
  const ref = given.trim();
  if (account.computers.some((c) => c.id === ref)) return { id: ref };
  // The whole name before a label: a computer may be called something that ends like one.
  const meant = surelyMeant(ref, account);
  if (meant.length === 1) return { id: meant[0]!.id };
  const inside = LABELLED.exec(ref)?.[1];
  if (inside && (kept.includes(inside) || account.computers.some((c) => c.id === inside))) return { id: inside };
  if (kept.includes(ref) || account.state === 'none') return { id: ref };
  if (account.state === 'unread') return { problem: `This computer has not read your account's computers yet, so it cannot tell which one "${ref}" is. Try again once Kestrel Connect is connected.` };
  if (meant.length > 1) return { problem: `More than one computer has that name ("${ref}"). Rename one of them, or write the one you mean as ${meant.map((c) => computerLabel(c.id, account)).join(' or ')}.` };
  return { problem: `${LOOKS_LIKE_ID.test(ref) ? 'That computer is not in your account.' : `There is no computer "${ref}" in your account.`} The computers are: ${account.computers.map((c) => computerLabel(c.id, account)).join(', ')}.` };
}

/** A saved list with each computer by its id where that can be told, each once; what cannot be told stays as it is. */
export const computersById = (on: readonly string[], account: AccountComputers, kept: readonly string[] = []): string[] => [...new Set(on.map((ref) => {
  const found = computerIdOf(ref, account, [...kept, ref]);
  return 'id' in found ? found.id : ref;
}))];

/** A reference that can only be an id: a UUID, or one long unbroken word with a digit in it. */
const LOOKS_LIKE_ID = /^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|(?=\w*\d)\w{20,})$/i;

/**
 * A reference as text that is read back shows it: the computer's name now, with its id behind it where the name alone
 * does not say which it is. `computerIdOf` always reads it back to the same computer.
 */
export function computerLabel(ref: string, account: AccountComputers): string {
  const known = account.computers.find((c) => c.id === ref);
  if (!known) return LOOKS_LIKE_ID.test(ref) ? `${UNKNOWN_COMPUTER} (${ref})` : ref;
  const meant = surelyMeant(known.name, account);
  return meant.length === 1 && meant[0]!.id === ref ? known.name : `${known.name} (${ref})`;
}

/** A reference in a sentence: the computer's name now, never its id. */
export function computerWord(ref: string, account: AccountComputers): string {
  const known = account.computers.find((c) => c.id === ref);
  if (known) return known.name;
  if (!LOOKS_LIKE_ID.test(ref)) return ref;
  return account.state === 'read' ? 'a computer that is not in your account' : 'another computer';
}

export const computerWords = (on: readonly string[], account: AccountComputers): string => [...new Set(on.map((ref) => computerWord(ref, account)))].join(', ');

/**
 * Why no computer of the account can run something that names `on`, or null when one can, or when that is not known (the
 * list was not read yet).
 */
export function noComputerWhy(on: readonly string[], account: AccountComputers): string | null {
  if (account.state !== 'read' || on.length === 0 || computersIn(on, account).ids.length > 0) return null;
  const names = on.filter((ref) => !LOOKS_LIKE_ID.test(ref)).map((ref) => `"${ref}"`);
  if (on.length === 1) return `No computer can run it: ${names[0] ?? 'the computer it runs on'} is not in your account.`;
  return `No computer can run it: none of the computers it runs on is in your account${names.length > 0 ? ` (${names.join(', ')}${names.length < on.length ? ' and others' : ''})` : ''}.`;
}
