// Who does what as the account's (Factories design, sections 3, 13 and 15; Matt, 2026-12-10: "100% account level"): the
// model presets and the roles table, one set on every computer, merged per field ("There is always one set of things",
// CLAUDE.md). The book's keys:
//
//   p|<id>           one preset: { name, agent, model, effort, fast }; null once removed. Its id is the account's.
//   pm|<id>          a preset folded into another (the same preset made twice, or one brought from before the account):
//                    the id it now is, so a job or an agent that named it is pointed at the one kept
//   order            the presets' order, by id; a preset not in it (added on two computers at once) comes after, oldest first
//   row|<row>        one row of the table (orchestrate, design, build, review): { list, mode? }, its presets top first
//   instruction, checkDesigns, suggestOrchestrator, reviewOffer, reviewAuto, whenUnavailable, usageRouting, usageBalance
//                    the table's single settings; absent is the default
//
// A save stamps only the fields that changed, so two computers editing different presets both keep their edit. The
// view (`whoOf`) holds the limits on the merged result: presets in order, the first of a name, at most MAX_PRESETS;
// a preset past that waits in the book (it is not removed) and is shown once there is room. A row is one field, written
// whole, so its own bounds (fallbacks, reviewers) hold as written. A preset or the instruction with a key shape in it
// stays on its computer. With no account the same book is used and nothing is sent. Pure and browser-safe.
import { BEFORE_THE_ACCOUNT, boundFields, keepFields, mergeFields, sameValue, stampSet, type FieldValue, type Fields } from '@kestrel/agent-contract/shared/arrangement';
import { textHasKey } from '@kestrel/agent-contract/shared/setup-record';
import { cleanWhoDoesWhat, MAX_PRESETS, samePreset, modeOfRole, presetProblem, ROLE_ROWS, rowList, USAGE_BALANCES, type ModelPreset, type RoleRow, type WhoDoesWhat } from '@kestrel/agent-contract/shared/who-does-what';

export const WHO_LIST = 'who-does-what';
export const whoLabel = (machine: string): string => `who-does-what|${machine}`;

const presetKey = (id: string): string => `p|${id}`;
const movedKey = (id: string): string => `pm|${id}`;
const rowKey = (row: RoleRow): string => `row|${row}`;
const ORDER = 'order';
const SCALARS = ['instruction', 'checkDesigns', 'suggestOrchestrator', 'reviewOffer', 'reviewAuto', 'whenUnavailable', 'usageRouting', 'usageBalance'] as const;

// A preset's id as the table keeps it (`cleanWhoDoesWhat`: any text up to 80 characters); only `|` is the key's own.
const ID = /^[^|]{1,80}$/;
const obj = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const ids = (value: unknown): string[] => (Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string' && ID.test(id)) : []);
const asValue = (value: unknown): FieldValue => value as FieldValue;

/** Whether a key is one of the book's. */
function isWhoKey(key: string): boolean {
  if (key.startsWith('p|') || key.startsWith('pm|')) return ID.test(key.slice(key.indexOf('|') + 1));
  if (key.startsWith('row|')) return (ROLE_ROWS as readonly string[]).includes(key.slice(4));
  return key === ORDER || (SCALARS as readonly string[]).includes(key);
}

// ---- the record and its fields --------------------------------------------------------------------------------------

/** The table as fields: each preset, the order, each row, each single setting; a default is null (absent). */
export function whoFieldsOf(who: WhoDoesWhat): Record<string, FieldValue> {
  const out: Record<string, FieldValue> = {};
  for (const p of who.presets) out[presetKey(p.id)] = { name: p.name, agent: p.agent, model: p.model, effort: p.effort, fast: p.fast };
  out[ORDER] = who.presets.length > 0 ? who.presets.map((p) => p.id) : null;
  for (const row of ROLE_ROWS) {
    const list = rowList(who, row);
    const mode = row === 'orchestrate' ? 'auto' : modeOfRole(who, row);
    out[rowKey(row)] = list.length === 0 && mode === 'auto' ? null : { list, ...(mode !== 'auto' ? { mode } : {}) };
  }
  const routed = Object.keys(who.usageRouting ?? {}).filter((r) => who.usageRouting?.[r as keyof typeof who.usageRouting]);
  out.instruction = who.instruction.trim() ? who.instruction : null;
  out.suggestOrchestrator = who.suggestOrchestrator === false ? false : null;
  out.checkDesigns = who.checkDesigns === false ? false : null;
  out.reviewOffer = who.reviewOffer === false ? false : null;
  out.reviewAuto = who.reviewAuto === true ? true : null;
  out.whenUnavailable = who.whenUnavailable === 'auto' ? 'auto' : null;
  out.usageRouting = routed.length > 0 ? Object.fromEntries(routed.sort().map((r) => [r, true])) : null;
  out.usageBalance = who.usageBalance ?? null;
  return out;
}

interface HeldPreset {
  preset: ModelPreset;
  at: number;
}

/** Every preset the book holds that can be read, with when it was last set. */
function heldPresets(book: Fields): HeldPreset[] {
  return Object.entries(book).flatMap(([key, [at, value]]) => {
    if (!key.startsWith('p|') || value === null) return [];
    const id = key.slice(2);
    const v = obj(value);
    if (!ID.test(id) || presetProblem(v) !== null) return [];
    return [{ at, preset: { id, name: (v.name as string).trim(), agent: v.agent as ModelPreset['agent'], model: (v.model as string).trim(), effort: (v.effort as string).trim(), fast: v.fast === true } }];
  });
}

/** The presets in the order the book gives: the `order` field's, then any not in it, oldest first. */
function inOrder(book: Fields, held: readonly HeldPreset[]): ModelPreset[] {
  const order = ids(book[ORDER]?.[1]);
  const position = (id: string) => {
    const at = order.indexOf(id);
    return at === -1 ? Number.MAX_SAFE_INTEGER : at;
  };
  return [...held].sort((a, b) => position(a.preset.id) - position(b.preset.id) || a.at - b.at || a.preset.id.localeCompare(b.preset.id)).map((h) => h.preset);
}

/**
 * The table as every view reads it, from the book. Presets in order; of two with one name the first is shown and the
 * other waits; at most MAX_PRESETS, the rest waiting until there is room (`waitingPresets` names them). The rows and
 * settings through `cleanWhoDoesWhat`, so a row naming a preset that is not shown points at the ones that are.
 */
export function whoOf(book: Fields): WhoDoesWhat {
  return cleanWhoDoesWhat(rawOf(book, shownPresets(book)), () => '');
}

function shownPresets(book: Fields): ModelPreset[] {
  const names = new Set<string>();
  return inOrder(book, heldPresets(book))
    .filter((p) => {
      const name = p.name.toLowerCase();
      if (names.has(name)) return false;
      names.add(name);
      return true;
    })
    .slice(0, MAX_PRESETS);
}

/** The presets the book holds that are not shown: a second of one name, or past MAX_PRESETS. By name. */
export function waitingPresets(book: Fields): string[] {
  const shown = new Set(shownPresets(book).map((p) => p.id));
  return inOrder(book, heldPresets(book)).filter((p) => !shown.has(p.id)).map((p) => p.name);
}

function rawOf(book: Fields, presets: readonly ModelPreset[]): Record<string, unknown> {
  const row = (r: RoleRow) => obj(book[rowKey(r)]?.[1]);
  const list = (r: RoleRow) => ids(row(r).list);
  const v = (key: (typeof SCALARS)[number]) => book[key]?.[1] ?? undefined;
  return {
    presets,
    roles: { design: list('design')[0] ?? null, build: list('build')[0] ?? null, review: list('review')[0] ?? null },
    fallbacks: { design: list('design').slice(1), build: list('build').slice(1) },
    reviewers: list('review'),
    orchestrators: list('orchestrate'),
    modes: { design: row('design').mode, build: row('build').mode, review: row('review').mode },
    instruction: typeof v('instruction') === 'string' ? v('instruction') : '',
    ...(v('suggestOrchestrator') === false ? { suggestOrchestrator: false } : {}),
    ...(v('checkDesigns') === false ? { checkDesigns: false } : {}),
    ...(v('reviewOffer') === false ? { reviewOffer: false } : {}),
    ...(v('reviewAuto') === true ? { reviewAuto: true } : {}),
    ...(v('whenUnavailable') === 'auto' ? { whenUnavailable: 'auto' } : {}),
    ...(v('usageRouting') ? { usageRouting: v('usageRouting') } : {}),
    ...((USAGE_BALANCES as readonly unknown[]).includes(v('usageBalance')) ? { usageBalance: v('usageBalance') } : {}),
  };
}

/**
 * The book with the table saved as `next` (a record `whoDoesWhatProblem` passed and `cleanWhoDoesWhat` made): only the
 * fields whose value differs from what the view showed are stamped, and a preset shown before and not now is removed.
 * A preset waiting for room is left as it is. The same book when nothing changed.
 */
export function bookWithWho(book: Fields, next: WhoDoesWhat, now: number): Fields {
  const before = whoFieldsOf(whoOf(book));
  const after = whoFieldsOf(next);
  const changes: Record<string, FieldValue> = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (!sameValue(before[key], after[key])) changes[key] = after[key] ?? null;
  }
  return Object.keys(changes).length > 0 ? stampSet(book, changes, now) : book;
}

// ---- the first reading ----------------------------------------------------------------------------------------------

/**
 * The table this computer kept before it was the account's, as fields stamped from before the account: wherever the
 * book (and so the account) already has a field, the book's is kept, so what the account has is never replaced, and a
 * row or setting the account does not have comes in. Taken in with `mergeFields`, so taking it in twice changes nothing.
 * A preset the same as one of the account's is folded into it by `settleWho`.
 */
export function oldWhoFields(who: WhoDoesWhat): Fields {
  return Object.fromEntries(Object.entries(whoFieldsOf(who)).filter(([, value]) => value !== null).map(([key, value]) => [key, [BEFORE_THE_ACCOUNT, value] as const]));
}

/** The book with the old table taken in (`oldWhoFields`). */
export const bookWithOldWho = (book: Fields, who: WhoDoesWhat): Fields => mergeFields([oldWhoFields(who), book]);

// ---- settling a merged book -----------------------------------------------------------------------------------------

/** Where each folded preset is now, following a fold of a fold. */
export function movedOf(book: Fields): Map<string, string> {
  const direct = new Map<string, string>();
  for (const [key, [, value]] of Object.entries(book)) if (key.startsWith('pm|') && typeof value === 'string' && ID.test(value)) direct.set(key.slice(3), value);
  const out = new Map<string, string>();
  for (const from of direct.keys()) {
    let to = direct.get(from)!;
    const seen = new Set([from]);
    while (direct.has(to) && !seen.has(to)) {
      seen.add(to);
      to = direct.get(to)!;
    }
    if (to !== from) out.set(from, to);
  }
  return out;
}

/**
 * The merged book made one table on every computer, the same way on each (so they agree without asking each other):
 * - the same preset held twice (two computers made it, or one brought from before the account; `samePreset`) is kept once: the one set last, then the smaller id; the other is removed and folded into it;
 * - a preset brought from before the account and never changed since, whose name a different preset of the account
 *   has, is folded into the account's: the account's is kept and this computer's is not brought;
 * - every row and the order naming a folded preset name the one kept.
 * The same book when nothing needs it.
 */
export function settleWho(book: Fields, now: number): Fields {
  const held = heldPresets(book);
  const folds: Record<string, string> = {};
  const later = (a: HeldPreset, b: HeldPreset) => b.at - a.at || a.preset.id.localeCompare(b.preset.id);
  for (const h of held) {
    const twin = held.filter((o) => samePreset(o.preset, h.preset)).sort(later)[0]!;
    if (twin.preset.id !== h.preset.id) {
      folds[h.preset.id] = twin.preset.id;
      continue;
    }
    if (h.at !== BEFORE_THE_ACCOUNT) continue;
    const named = held.filter((o) => o.at !== BEFORE_THE_ACCOUNT && o.preset.name.toLowerCase() === h.preset.name.toLowerCase()).sort(later)[0];
    if (named) folds[h.preset.id] = named.preset.id;
  }
  const values: Record<string, FieldValue> = {};
  for (const [from, to] of Object.entries(folds)) {
    values[presetKey(from)] = null;
    values[movedKey(from)] = to;
  }
  const moved = movedOf(mergeFields([book, Object.fromEntries(Object.entries(values).map(([k, v]) => [k, [now, v] as const]))]));
  if (moved.size > 0) {
    const point = (list: string[]) => [...new Set(list.map((id) => moved.get(id) ?? id))];
    for (const row of ROLE_ROWS) {
      const stored = obj(book[rowKey(row)]?.[1]);
      const list = ids(stored.list);
      const pointed = point(list);
      if (!sameValue(asValue(list), asValue(pointed))) values[rowKey(row)] = asValue({ ...stored, list: pointed });
    }
    const order = ids(book[ORDER]?.[1]);
    const pointed = point(order);
    if (!sameValue(asValue(order), asValue(pointed))) values[ORDER] = pointed;
  }
  return Object.keys(values).length > 0 ? stampSet(book, values, now) : book;
}

/** The book as this computer keeps it after a merge: only the book's own keys, settled (`settleWho`). */
export const keptWho = (book: Fields, now: number): Fields => settleWho(keepFields(book, isWhoKey), now);

// ---- what travels ---------------------------------------------------------------------------------------------------

/** Whether a field stays on this computer: a preset or the instruction with a key shape in it, by the set-up record's check (`textHasKey`). */
function stays(key: string, value: FieldValue): boolean {
  if (value === null) return false;
  if (key.startsWith('p|')) {
    const v = obj(value);
    return [v.name, v.model, v.effort].some((text) => typeof text === 'string' && textHasKey(text));
  }
  return key === 'instruction' && typeof value === 'string' && textHasKey(value);
}

/** What of the book may leave this computer: every field of its own but a preset or the instruction with a key shape. */
export const travellingWho = (book: Fields): Fields => boundFields(keepFields(book, (key, [, value]) => isWhoKey(key) && !stays(key, value)));

/** The account's fields as this computer keeps them: what arrives is held to the same rule as what leaves. */
export const arrivingWho = travellingWho;
