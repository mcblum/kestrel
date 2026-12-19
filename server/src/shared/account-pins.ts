// Pins, for the whole account (Matt, 2026-11-29: "one account, one view": the user sees the same pins everywhere,
// unless a project is not on Kestrel Connect). Pure. The model is the record of what was seen (account-seen.ts).
//
// Pins are fields of the account's arrangement (shared/arrangement.ts), in each computer's one record there: each pin
// with when it was pinned, the pins taken off with when (a tombstone, so an unpin travels), and the order with when it
// was last changed by hand. Every computer merges every record with its own, per pin (`kind:id`) the later change winning, pinned or
// unpinned; the order is the most recently changed one, and a pin that order does not list goes at the end, by when it
// was pinned. A computer then holds the merged pins as its own, so all of them come to hold the same list in the same
// order, and nobody writes over a record but its own.
//
// A pin travels only when its item is on the account: what is kept off Kestrel Connect (a session, a project, a group
// of a project kept off, a review request of its repository) and a sidebar stay on this computer
// (shared/account-arrangement.ts says which). A project is named by what every
// computer calls it (`portable`): its first repository key, or this computer's id for a plain folder.
import type { Pin, PinKind } from '@kestrel/agent-contract/model';
import { mergeFields, type Fields, type Stamped } from '@kestrel/agent-contract/shared/arrangement';
import { isPinKind, MAX_PIN_ID_LENGTH, pinKey, type PinRef } from '@kestrel/agent-contract/shared/pins';

/** A pin's field in the account's arrangement (shared/arrangement.ts): `p|<kind>:<id>`, its value when it was pinned, null once unpinned. */
export const PIN_FIELD = 'p|';
/** The order of the pins, as the arrangement holds it: the pins' keys, stamped when the order was last set by hand. */
export const PIN_ORDER_FIELD = 'o|pins';
export const isPinField = (key: string): boolean => key.startsWith(PIN_FIELD) || key === PIN_ORDER_FIELD;

/** As many pins as a record carries; far more than a sidebar shows. */
export const MAX_ACCOUNT_PINS = 1000;
/** As many unpins as are remembered; past it, the oldest go (an older computer's copy of one could then come back). */
export const MAX_TOMBSTONES = 500;

/** A computer's pins: in order, each with when it was pinned; the ones taken off, by `kind:id`, with when; and when the order was set by hand (0: never). */
export interface PinsState {
  pins: readonly Pin[];
  unpinned: Readonly<Record<string, number>>;
  orderAt: number;
}

export const NO_PINS: PinsState = { pins: [], unpinned: {}, orderAt: 0 };

/** Splits a `kind:id` key back into its pin; null when it is not one. */
export function refOfKey(key: string): PinRef | null {
  const at = key.indexOf(':');
  const kind = key.slice(0, at);
  const id = key.slice(at + 1);
  return at > 0 && isPinKind(kind) && id.length > 0 && id.length <= MAX_PIN_ID_LENGTH ? { kind, id } : null;
}

/** Pins as fields of the arrangement: each pin stamped when it was pinned, each unpin when, and the order when it was set. */
export function fieldsOfPins(state: PinsState): Fields {
  const out: Record<string, Stamped> = {};
  for (const [key, at] of Object.entries(state.unpinned)) out[PIN_FIELD + key] = [at, null];
  for (const p of state.pins) out[PIN_FIELD + pinKey(p)] = [p.pinnedAt, p.pinnedAt];
  if (state.orderAt > 0) out[PIN_ORDER_FIELD] = [state.orderAt, state.pins.map(pinKey)];
  return out;
}

/**
 * The pins the arrangement's fields say: every pin field with a value, in the order's order, then what the order does
 * not list by when it was pinned; the unpins; bounded.
 */
export function pinsOfFields(fields: Fields): PinsState {
  const pinned = new Map<string, Pin>();
  const unpinned: [string, number][] = [];
  for (const [field, [at, value]] of Object.entries(fields)) {
    if (!field.startsWith(PIN_FIELD)) continue;
    const key = field.slice(PIN_FIELD.length);
    const ref = refOfKey(key);
    if (!ref) continue;
    if (value === null) unpinned.push([key, at]);
    else pinned.set(key, { kind: ref.kind, id: ref.id, pinnedAt: typeof value === 'number' ? value : at });
  }
  const order = fields[PIN_ORDER_FIELD];
  const listed = [...new Set(Array.isArray(order?.[1]) ? (order[1] as unknown[]).filter((k): k is string => typeof k === 'string') : [])].filter((key) => pinned.has(key));
  const inOrder = new Set(listed);
  const rest = [...pinned.values()].filter((p) => !inOrder.has(pinKey(p))).sort((a, b) => a.pinnedAt - b.pinnedAt || pinKey(a).localeCompare(pinKey(b)));
  return {
    pins: [...listed.map((key) => pinned.get(key)!), ...rest].slice(0, MAX_ACCOUNT_PINS),
    unpinned: Object.fromEntries(unpinned.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, MAX_TOMBSTONES)),
    orderAt: order ? order[0] : 0,
  };
}

/** Every state as one, as the arrangement merges them: per pin the later change (a pin and an unpin at the same moment: pinned), the latest order, and bounded. */
export const mergePins = (states: readonly PinsState[]): PinsState => pinsOfFields(mergeFields(states.map(fieldsOfPins)));

/** The same pins, the same order, the same unpins and the same order time. */
export function samePins(a: PinsState, b: PinsState): boolean {
  if (a.orderAt !== b.orderAt || a.pins.length !== b.pins.length) return false;
  if (!a.pins.every((p, i) => pinKey(p) === pinKey(b.pins[i]!) && p.pinnedAt === b.pins[i]!.pinnedAt)) return false;
  const keys = Object.keys(a.unpinned);
  return keys.length === Object.keys(b.unpinned).length && keys.every((k) => a.unpinned[k] === b.unpinned[k]);
}

/**
 * Each pin and unpin renamed by `rename` (an id as every computer calls it, or back); dropped where it returns null.
 * Two that come to the same name keep the later change.
 */
export function renamePins(state: PinsState, rename: (ref: PinRef) => string | null): PinsState {
  const pins: Pin[] = [];
  const seen = new Set<string>();
  for (const p of state.pins) {
    const id = rename(p);
    if (id === null || seen.has(`${p.kind}:${id}`)) continue;
    seen.add(`${p.kind}:${id}`);
    pins.push({ kind: p.kind, id, pinnedAt: p.pinnedAt });
  }
  const unpinned: Record<string, number> = {};
  for (const [key, at] of Object.entries(state.unpinned)) {
    const ref = refOfKey(key);
    const id = ref && rename(ref);
    if (!ref || id === null || id === undefined) continue;
    const named = `${ref.kind}:${id}`;
    unpinned[named] = Math.max(at, unpinned[named] ?? 0);
  }
  return { pins, unpinned, orderAt: state.orderAt };
}

/**
 * This computer's pins after the account's were merged: the pins that travel (`shared`, in the merged order) take the
 * places such pins held in `local`, a new one going at the end; a pin that stays here (`stays`) keeps its place. The
 * unpins are the merged ones and this computer's own of what stays here.
 */
export function withShared(local: PinsState, shared: PinsState, stays: (ref: PinRef) => boolean): PinsState {
  // Never one of what stays here, which no other computer can name.
  const travelling = shared.pins.filter((p) => !stays(p));
  let next = 0;
  const placed: Pin[] = [];
  for (const p of local.pins) {
    if (stays(p)) placed.push(p);
    else if (next < travelling.length) placed.push(travelling[next++]!);
  }
  const pins = [...placed, ...travelling.slice(next)];
  const own = Object.entries(local.unpinned).filter(([key]) => {
    const ref = refOfKey(key);
    return ref !== null && stays(ref);
  });
  return { pins, unpinned: { ...Object.fromEntries(own), ...shared.unpinned }, orderAt: Math.max(local.orderAt, shared.orderAt) };
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const object = (value: unknown): Record<string, unknown> | null => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

/** Stored or sent pins, kept only where they are well formed; bounded as a record is. */
export function asPinsState(value: unknown): PinsState {
  const r = object(value);
  if (!r) return NO_PINS;
  const pins: Pin[] = [];
  const keys = new Set<string>();
  for (const entry of Array.isArray(r.pins) ? r.pins : []) {
    const e = object(entry);
    if (!e || !isPinKind(e.kind) || typeof e.id !== 'string' || !e.id || e.id.length > MAX_PIN_ID_LENGTH || !finite(e.pinnedAt)) continue;
    const pin: Pin = { kind: e.kind as PinKind, id: e.id, pinnedAt: e.pinnedAt };
    if (keys.has(pinKey(pin))) continue;
    keys.add(pinKey(pin));
    pins.push(pin);
  }
  const unpinned = Object.entries(object(r.unpinned) ?? {}).filter((e): e is [string, number] => refOfKey(e[0]) !== null && finite(e[1]));
  return {
    pins: pins.slice(0, MAX_ACCOUNT_PINS),
    unpinned: Object.fromEntries(unpinned.sort((a, b) => b[1] - a[1]).slice(0, MAX_TOMBSTONES)),
    orderAt: finite(r.orderAt) ? r.orderAt : 0,
  };
}
