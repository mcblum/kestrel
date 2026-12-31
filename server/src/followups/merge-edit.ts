// An edited checklist saved over the list as it is now. The editor sends what it opened (`original`) beside what the user
// made of it, so three lists are compared, item by item, by their keys: what only one side changed stands, whichever
// side it was. So an item a session checked, or was given, while the editor was open never costs the user their edit,
// and the edit never undoes it. Refused only where both sides changed one thing differently, and then by name. Pure.
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Refused, type Followup } from '@kestrel/agent-contract/core';
import { hasSubsteps, needsDecision, withRemoved } from '@kestrel/factories';
import { BadRequest } from '../request-fields.ts';
import { placeKey, withKeys } from '../shared/account-followups.ts';

type Item = Followup['items'][number];
/** An item as the editor had it: the current list's own key for it. Its details only where the edit is about them, which keeps a long list's edit small. */
type Known = { key: string; text: string; depth: number; checked: boolean; context?: string; notes?: string };
type Placed = { key: string; depth: number };

/** An item's details and notes as an edit has them; absent: the editor does not know of them. */
export type EditedDetails = { context?: string; notes?: string };

export interface SavedEdit {
  /** Per saved item. */
  details: readonly EditedDetails[];
  original: unknown;
  edit: Followup;
  /** The editor knows of descriptions; one that does not leaves the description as it is. */
  editsDescription: boolean;
  /** Per saved item, its place in `original`; null for a new one. */
  itemOrigins: unknown;
}

const STALE = 'This followup changed. Reopen the editor to load the latest version.';
const conflict = (what: string): Refused => new Refused(`${what} Copy your words, then reopen the editor to load the latest version.`);
const said = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const object = (value: unknown): Record<string, unknown> | null => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

/** The list the editor opened, each item under the key it has now; null when they cannot be told apart. */
function opened(raw: unknown, current: Followup): { title: string; description: string; items: Known[] } | null {
  const list = object(raw);
  if (!list || typeof list.title !== 'string' || !Array.isArray(list.items)) return null;
  const items = list.items.map(object);
  if (items.some((i) => !i || typeof i.text !== 'string')) return null;
  const rows = items.map((i) => ({ key: i!.key, text: i!.text as string, depth: typeof i!.depth === 'number' ? i!.depth : 0, checked: i!.checked === true, ...(i!.context !== undefined ? { context: said(i!.context) } : {}), ...(i!.notes !== undefined ? { notes: said(i!.notes) } : {}) }));
  const description = typeof list.description === 'string' ? list.description : '';
  if (rows.length && rows.every((r) => typeof r.key === 'string') && new Set(rows.map((r) => r.key)).size === rows.length) return { title: list.title, description, items: rows as Known[] };
  // An editor that sends no keys: its places say which item is which only while the outline is the same.
  const same = isDeepStrictEqual(rows.map((r) => [r.text, r.depth]), current.items.map((i) => [i.text, i.depth ?? 0]));
  return same ? { title: list.title, description, items: rows.map((r, i) => ({ ...r, key: current.items[i]!.key! })) } : null;
}

/** What both sides leave of one value; `clash` when each changed it to something else. */
function merged<T>(was: T, here: T, there: T, clash: () => Refused): T {
  if (here === was || here === there) return there;
  if (there === was) return here;
  throw clash();
}

/** The same for details an edit may say nothing of. `was` absent: the editor did not say what it had, so it had what is there. */
const mergedDetail = (was: string | undefined, here: string | undefined, there: string, clash: () => Refused): string =>
  here === undefined ? there : merged(was ?? there, here, there, clash);

/** The keys that did not move between two orders: the longest run of them both have in the same order. */
function unmoved(a: readonly string[], b: readonly string[]): Set<string> {
  const place = new Map(b.map((key, i) => [key, i]));
  const shared = a.filter((key) => place.has(key));
  const best: { length: number; from: number }[] = [];
  shared.forEach((key, i) => {
    let own = { length: 1, from: -1 };
    for (let j = 0; j < i; j++) if (place.get(shared[j]!)! < place.get(key)! && best[j]!.length >= own.length) own = { length: best[j]!.length + 1, from: j };
    best.push(own);
  });
  const out = new Set<string>();
  let at = best.reduce((top, b, i) => (top < 0 || b.length > best[top]!.length ? i : top), -1);
  for (; at >= 0; at = best[at]!.from) out.add(shared[at]!);
  return out;
}

/** The heading each item is under, by key; null at the top. */
function parentsOf(items: readonly Placed[]): Map<string, string | null> {
  const above: Placed[] = [];
  return new Map(items.map((item) => {
    while (above.length && above.at(-1)!.depth >= item.depth) above.pop();
    const parent = above.at(-1)?.key ?? null;
    above.push(item);
    return [item.key, parent];
  }));
}

/** The order of the merged list: the current one, with what the user moved or added put after the line it follows in the edit. */
function orderOf(was: readonly string[], here: readonly Placed[], there: readonly Placed[], gone: ReadonlySet<string>, textOf: (key: string) => string): string[] {
  const hereKeys = here.map((i) => i.key);
  const known = new Set(was);
  const ownDepth = new Map(here.map((i) => [i.key, i.depth]));
  const thereDepth = new Map(there.map((i) => [i.key, i.depth]));
  const stayedHere = unmoved(was, hereKeys);
  const stayedThere = unmoved(was, there.map((i) => i.key));
  const left = there.map((i) => i.key).filter((key) => !gone.has(key));
  const both = (key: string): boolean => known.has(key) && thereDepth.has(key);
  const movedHere = new Set(hereKeys.filter((key) => both(key) && !stayedHere.has(key)));
  // The two orders of the items both sides have: where they agree, nobody contradicts anybody.
  if (!isDeepStrictEqual(hereKeys.filter(both), left.filter((key) => known.has(key)))) {
    const twice = [...movedHere].find((key) => !stayedThere.has(key));
    if (twice) throw conflict(`“${textOf(twice)}” was moved to another place while you were editing.`);
  } else movedHere.clear();
  const order = left.filter((key) => !movedHere.has(key));
  hereKeys.forEach((key, i) => {
    if (known.has(key) && !movedHere.has(key)) return;
    // The line before it that the other side did not move: following one it did would lose where the user put this one.
    const before = hereKeys.slice(0, i).findLast((k) => !known.has(k) || movedHere.has(k) || stayedThere.has(k));
    let at = before === undefined ? 0 : order.indexOf(before) + 1;
    // Past what the other side put under the line before it, so none of that changes its heading.
    while (order[at] !== undefined && !known.has(order[at]!) && !ownDepth.has(order[at]!) && thereDepth.get(order[at]!)! > ownDepth.get(key)!) at++;
    order.splice(at, 0, key);
  });
  return order;
}

/** The list with the user's edit merged into it; throws what stands in the way. `isStarted`: whether a session has the item. */
export function mergedEdit(given: Followup, { original, edit, editsDescription, details, itemOrigins }: SavedEdit, isStarted: (item: Item) => boolean = () => false): Followup {
  const current = withKeys(given, placeKey);
  const was = opened(original, current);
  if (!was) throw new Refused(STALE);
  const { description: _description, ...rest } = current;
  const title = merged(was.title, edit.title, current.title, () => conflict('The title was changed while you were editing it.'));
  const description = editsDescription ? merged(was.description, edit.description ?? '', current.description ?? '', () => conflict('The description was changed while you were editing it.')) : current.description;
  const head = { ...rest, title, ...(description ? { description } : {}) };
  if (!Array.isArray(itemOrigins)) {
    // From before origins were sent: nothing says which item a saved line was, so only an untouched, plain list is replaced.
    const untouched = isDeepStrictEqual(was.items.map(({ context: _context, notes: _notes, ...item }) => item), current.items.map((i) => ({ key: i.key, text: i.text, depth: i.depth ?? 0, checked: i.checked })));
    if (!untouched || (editsDescription && was.description !== (current.description ?? ''))) throw new Refused(STALE);
    if (current.items.some((entry) => entry.launchKey || entry.context || entry.notes || entry.decision)) throw new Refused('Reopen the editor to preserve item details.');
    return { ...head, items: edit.items };
  }
  if (itemOrigins.length !== edit.items.length) throw new BadRequest('Expected an origin for each edited item.');
  const used = new Set<number>();
  const lines = edit.items.map((item, i) => {
    const origin: unknown = itemOrigins[i];
    if (origin === null) return { item, from: null, key: randomUUID() as string, wrote: details[i] ?? {} };
    if (typeof origin !== 'number' || !Number.isInteger(origin) || !was.items[origin] || used.has(origin)) throw new BadRequest('Invalid item origin.');
    used.add(origin);
    return { item, from: was.items[origin]!, key: was.items[origin]!.key, wrote: details[i] ?? {} };
  });
  const now = new Map(current.items.map((item) => [item.key!, item]));
  // A workflow's evidence changes by itself; the rest of an item is somebody's words.
  const changedWords = (key: string, from: Known): boolean => {
    const there = now.get(key)!;
    return there.text !== from.text || (there.depth ?? 0) !== from.depth || (from.notes ?? said(there.notes)) !== said(there.notes) || (!there.source && (from.context ?? said(there.context)) !== said(there.context));
  };
  // Taken out on one side: it goes, unless the other side changed what it says or where it stands.
  const removed = was.items.filter((from, i) => !used.has(i) && now.has(from.key));
  for (const from of removed) if (changedWords(from.key, from)) throw conflict(`“${now.get(from.key)!.text}”, which you removed, was changed while you were editing.`);
  const kept = lines.filter(({ item, from, key, wrote }) => {
    if (!from || now.has(key)) return true;
    if (item.text !== from.text || (item.depth ?? 0) !== from.depth || item.checked !== from.checked || (wrote.notes ?? from.notes) !== from.notes || (wrote.context ?? from.context) !== from.context) throw conflict(`“${from.text}”, which you changed, was taken out while you were editing.`);
    return false;
  });
  const made = new Map<string, Item>(kept.map(({ item, from, key, wrote }) => {
    if (!from) return [key, { ...item, key, ...(current.runSessionId ? { launchKey: randomUUID() } : {}) }];
    const there = now.get(key)!;
    const text = merged(from.text, item.text, there.text, () => conflict(`“${there.text}” was reworded while you were editing it.`));
    const depth = merged(from.depth, item.depth ?? 0, there.depth ?? 0, () => conflict(`“${there.text}” was moved to another place while you were editing.`));
    // What a workflow wrote is only its own to change, so there the user has notes.
    const context = there.source ? said(there.context) : mergedDetail(from.context, wrote.context, said(there.context), () => conflict(`The details of “${there.text}” were changed while you were editing them.`));
    const notes = mergedDetail(from.notes, wrote.notes, said(there.notes), () => conflict(`Your notes on “${there.text}” were changed while you were editing them.`));
    // A check has two states, so where both sides changed it they agree.
    const checked = item.checked === from.checked ? there.checked : item.checked;
    const { depth: _depth, context: _context, notes: _notes, source, agentCompletion, ...own } = there;
    return [key, {
      ...own, text, checked, ...(depth ? { depth } : {}), ...(context ? { context } : {}), ...(notes ? { notes } : {}),
      ...(source ? { source: text === there.text ? source : { ...source, edited: true as const } } : {}),
      ...(agentCompletion ? { agentCompletion: checked === there.checked ? agentCompletion : { ...agentCompletion, undone: true } } : {}),
    }];
  }));
  const here = kept.map(({ item, key }) => ({ key, depth: item.depth ?? 0 }));
  const there = current.items.map((item) => ({ key: item.key!, depth: item.depth ?? 0 }));
  const itemOf = (key: string): Item => made.get(key) ?? now.get(key)!;
  const order = orderOf(was.items.map((i) => i.key), here, there, new Set(removed.map((i) => i.key)), (key) => itemOf(key).text);
  const items = order.map(itemOf);
  checkHeadings(items, parentsOf(here), parentsOf(there));
  // Checked here, by what the list is now: the editor may have been open since before the question was asked, or answered.
  const list = { ...head, items };
  for (const [index, item] of items.entries()) {
    if (!item.decision) continue;
    if (hasSubsteps(list, index)) throw new Refused(`“${item.text}” asks for a decision, so no item can be under it.`);
    const was = now.get(item.key!);
    if (item.checked && was && !was.checked && needsDecision({ ...item, checked: false }, isStarted(was))) throw new Refused(`Choose an option for “${item.text}” before you check it off.`);
  }
  const source = current.source && withRemoved(current.source, removed.map(({ key }) => now.get(key)!));
  return { ...head, ...(source ? { source } : {}), items };
}

/** Refuses a merge that would put an item under a heading neither side had it under, or under none it can be under. */
function checkHeadings(items: readonly Item[], here: ReadonlyMap<string, string | null>, there: ReadonlyMap<string, string | null>): void {
  const parents = parentsOf(items.map((i) => ({ key: i.key!, depth: i.depth ?? 0 })));
  items.forEach((item, i) => {
    const parent = parents.get(item.key!)!;
    const said = [here, there].filter((side) => side.has(item.key!)).map((side) => side.get(item.key!)!);
    const fits = (item.depth ?? 0) <= (i === 0 ? 0 : (items[i - 1]!.depth ?? 0) + 1);
    if (!fits || !said.includes(parent)) throw conflict(`The place of “${item.text}” changed while you were editing the items around it.`);
  });
}
