// Every change to the plan of a followup's run (followup-plan.ts has what a plan means): moving, choosing, a box's
// settings, settling what is in the way, confirming, trying again. One pure function makes the next plan or throws the
// reason it may not; the server writes what differs, field by field. Started work is never moved or changed.
import { PLAN_DOERS, Refused, type Agent, type Followup, type FollowupPlan, type PlanBox, type PlanDoer } from '@kestrel/agent-contract/core';
import { boxesNowhere, boxesOf, conflictsOf, heldBy, layoutOf, NEW_BOX, NEW_TRACK, nowhereText, planItems, wanted, workStand, type CanTake, type LaidBox, type LaidItem, type PlanConflict, type PlanFacts, type PlanLayout } from './followup-plan.ts';

/** Names a track that does not exist yet. */
export const ANOTHER_TRACK = '+';
export const BOX_NAME_MAX = 80;

/** Two items by key: the one that must be done first, and the one that waits. */
export type PlanPair = [before: string, after: string];

export interface BoxSettings {
  name?: string;
  by?: PlanDoer;
  project?: string | null;
  /** Computers of its own, by id. Null: the plan's. */
  machines?: string[] | null;
  /** Null: the user's default. */
  agent?: Agent | null;
  model?: string | null;
  factory?: string | null;
}

export type PlanChange =
  /** One box, or one item, to a place in a track (an item gets a box of its own) or, an item only, into a box. */
  | { do: 'move'; item?: string; box?: string; to: { track: string; before?: string } | { box: string; before?: string } }
  | { do: 'pick'; items: string[]; on: boolean }
  | { do: 'box'; box: string; set: BoxSettings }
  /** The computers the plan may use, by id; null: only the one that runs the list. */
  | { do: 'computers'; computers: string[] | null }
  /** An item no longer waits for another. */
  | { do: 'forget'; item: string; key: string }
  | { do: 'fix'; pairs: PlanPair[] }
  | { do: 'anyway'; pairs: PlanPair[] }
  /** Undo: boxes and items back where they were. */
  | { do: 'place'; items: Record<string, { box: string; at: number }>; boxes: Record<string, { track: string; at: number }> }
  /** Confirms the chosen items: `items` are the ones the user saw chosen. */
  | { do: 'start'; items: string[] }
  | { do: 'retry'; box: string };

/** Everything a window may ask of a plan: a change to it, another review, stopping the review, or taking the run up again. */
export type PlanAsk = PlanChange | { do: 'review' } | { do: 'cancel' } | { do: 'resume' } | HoldAsk;

/** The user's own start of an item, by its attempt: held before its session is made, let go when that did not start. */
export type HoldAsk = { do: 'hold'; item: string; attempt: string } | { do: 'release'; item: string; attempt: string };

export interface ChangeContext extends PlanFacts {
  mint: () => string;
  /** Given, work that none of its computers could ever take is not confirmed. */
  canTake?: CanTake;
}

const STARTED_BOX = 'That box has started. Put this in a box of its own, after it.';
const STARTED = 'That work has started, so it stays where it is.';
export const NO_COMPUTER = 'Choose at least one computer.';
/** More computers than an account has: past it, a list is not one. */
const COMPUTERS_MAX = 200;
const GONE = 'The plan changed. Look at it again and try once more.';

const patch = <T>(record: Record<string, T>, key: string, value: T): Record<string, T> => ({ ...record, [key]: value });

/** The places that put `id` at `position` among `others` (already in order), changing as few as it can. */
function placesAt(others: readonly { id: string; at: number }[], id: string, position: number): Record<string, number> {
  const before = others[position - 1];
  const after = others[position];
  const at = before && after ? (before.at + after.at) / 2 : before ? before.at + 1 : after ? after.at - 1 : 0;
  const inOrder = others.every((o, i) => i === 0 || others[i - 1]!.at < o.at);
  if (inOrder && (!before || before.at < at) && (!after || at < after.at)) return { [id]: at };
  return Object.fromEntries([...others.slice(0, position).map((o) => o.id), id, ...others.slice(position).map((o) => o.id)].map((each, i) => [each, i]));
}

const nameOf = (text: string): string => (text.length <= BOX_NAME_MAX ? text : `${text.slice(0, BOX_NAME_MAX - 1).trimEnd()}…`);

/** The plan with the box of added items made a real one, so it can be changed like any other; and the ids it has now. */
function settled(plan: FollowupPlan, list: Followup, ctx: ChangeContext): { plan: FollowupPlan; ids: Record<string, string> } {
  const loose = boxesOf(layoutOf(plan, list, ctx)).find((b) => b.id === NEW_BOX);
  if (!loose) return { plan, ids: {} };
  const [track, id] = [ctx.mint(), ctx.mint()];
  const box: PlanBox = { id, track, at: 0, name: loose.name, by: loose.by, project: loose.project };
  return {
    ids: { [NEW_BOX]: id, [NEW_TRACK]: track },
    plan: {
      ...plan, tracks: patch(plan.tracks, track, Math.max(-1, ...Object.values(plan.tracks)) + 1), boxes: patch(plan.boxes, id, box),
      places: { ...plan.places, ...Object.fromEntries(loose.items.map((item, at) => [item.key, { box: id, at }])) },
    },
  };
}

const found = <T>(value: T | undefined): T => {
  if (value === undefined) throw new Refused(GONE);
  return value;
};

function withBoxAt(plan: FollowupPlan, layout: PlanLayout, box: PlanBox, to: { track: string; before?: string }, ctx: ChangeContext): FollowupPlan {
  const track = to.track === ANOTHER_TRACK ? ctx.mint() : to.track;
  const known = layout.tracks.find((t) => t.id === track);
  if (to.track !== ANOTHER_TRACK && !known && plan.tracks[track] === undefined) throw new Refused(GONE);
  const others = (known?.boxes ?? []).filter((b) => b.id !== box.id);
  const position = to.before === undefined ? others.length : others.findIndex((b) => b.id === to.before);
  if (position < 0) throw new Refused(GONE);
  if (others[position]?.started) throw new Refused('That box has started, so nothing can go before it.');
  const at = placesAt(others, box.id, position);
  const boxes = { ...plan.boxes, [box.id]: { ...box, track } };
  for (const [id, place] of Object.entries(at)) boxes[id] = { ...boxes[id]!, at: place };
  return { ...plan, boxes, tracks: plan.tracks[track] === undefined ? patch(plan.tracks, track, Math.max(-1, ...Object.values(plan.tracks)) + 1) : plan.tracks };
}

function moved(plan: FollowupPlan, layout: PlanLayout, change: Extract<PlanChange, { do: 'move' }>, ctx: ChangeContext): FollowupPlan {
  const { to } = change;
  if (change.box !== undefined) {
    if ('box' in to) throw new Refused('A box goes into a track, not into another box.');
    const box = found(boxesOf(layout).find((b) => b.id === change.box));
    if (box.started) throw new Refused(STARTED);
    return withBoxAt(plan, layout, found(plan.boxes[box.id]), to, ctx);
  }
  const from = found(boxesOf(layout).find((b) => b.items.some((i) => i.key === change.item)));
  const item = from.items.find((i) => i.key === change.item)!;
  if (item.locked) throw new Refused(STARTED);
  if (!('box' in to)) {
    // Alone in its box, the box itself moves, with its name and settings.
    if (from.items.length === 1) return withBoxAt(plan, layout, found(plan.boxes[from.id]), to, ctx);
    const { skip: _skip, ...like } = found(plan.boxes[from.id]);
    const box = { ...like, id: ctx.mint(), name: nameOf(item.text) };
    return withBoxAt({ ...plan, places: patch(plan.places, item.key, { box: box.id, at: 0 }) }, layout, box, to, ctx);
  }
  const into = found(boxesOf(layout).find((b) => b.id === to.box));
  if (into.started) throw new Refused(STARTED_BOX);
  const others = into.items.filter((i) => i.key !== item.key).map((i, n) => ({ id: i.key, at: plan.places[i.key]?.at ?? n }));
  const position = to.before === undefined ? others.length : others.findIndex((o) => o.id === to.before);
  if (position < 0) throw new Refused(GONE);
  const places = { ...plan.places };
  for (const [key, at] of Object.entries(placesAt(others, item.key, position))) places[key] = { box: into.id, at };
  return { ...plan, places };
}

/** A box's settings with only what its doer uses. */
function withSettings(box: PlanBox, set: BoxSettings): PlanBox {
  const next = { ...box, ...set };
  const name = next.name.trim();
  if (!name || name.length > BOX_NAME_MAX) throw new Refused(`Name the box in 1–${BOX_NAME_MAX} characters.`);
  if (!PLAN_DOERS.includes(next.by)) throw new Refused('A box is done by a session, a factory or you.');
  if (next.machines && !next.machines.length) throw new Refused(NO_COMPUTER);
  if (next.by === 'factory' && !next.factory) throw new Refused('Choose the factory to ask.');
  // A model is its agent's: another agent starts from the user's default for it.
  const model = set.agent !== undefined && set.agent !== box.agent && set.model === undefined ? null : next.model;
  return {
    id: box.id, track: box.track, at: box.at, name, by: next.by, project: next.by === 'you' ? null : next.project ?? null,
    ...(next.by === 'session' && next.machines ? { machines: next.machines } : {}), ...(next.by === 'session' && next.agent ? { agent: next.agent } : {}),
    ...(next.by === 'session' && next.agent && model ? { model } : {}), ...(next.by === 'factory' && next.factory ? { factory: next.factory } : {}), ...(box.skip ? { skip: box.skip } : {}),
  };
}

/** One order all boxes can be done in, keeping to the one they are in where it can; null when the grouping itself has no order. */
function workableOrder(layout: PlanLayout): { order: LaidBox[] } | { stuck: LaidBox[] } {
  const all = layout.tracks.flatMap((t) => t.boxes.map((box, row) => ({ box, row, track: t.number }))).sort((a, b) => Number(b.box.started) - Number(a.box.started) || a.row - b.row || a.track - b.track).map((x) => x.box);
  const boxAt = new Map(all.flatMap((b) => b.items.map((i) => [i.key, b] as const)));
  const waitsFor = (box: LaidBox): Set<LaidBox> => new Set(box.started ? [] : box.items.filter((i) => !i.checked).flatMap((i) => i.needs.flatMap((n) => {
    const from = n.waived ? undefined : boxAt.get(n.key);
    return from && from !== box && !from.started && !from.items.find((x) => x.key === n.key)!.checked ? [from] : [];
  })));
  const left = new Map(all.map((b) => [b, waitsFor(b)]));
  const order: LaidBox[] = [];
  while (left.size) {
    const next = all.find((b) => left.has(b) && [...left.get(b)!].every((w) => !left.has(w)));
    if (!next) return { stuck: [...left.keys()] };
    order.push(next);
    left.delete(next);
  }
  return { order };
}

/** A box's items in an order they can be done in, keeping to the one they are in where it can. */
function itemsInOrder(items: readonly LaidItem[]): LaidItem[] {
  const left = [...items];
  const out: LaidItem[] = [];
  while (left.length) {
    const at = left.findIndex((i) => i.needs.every((n) => n.waived || !left.some((x) => x.key === n.key)));
    out.push(...left.splice(Math.max(0, at), 1));
  }
  return out;
}

/** The plan put in an order that works: boxes stay in their tracks, and one whose items cannot stay together is split. */
function inWorkableOrder(given: FollowupPlan, list: Followup, ctx: ChangeContext): FollowupPlan {
  let plan = given;
  for (;;) {
    const layout = layoutOf(plan, list, ctx);
    const result = workableOrder(layout);
    if ('order' in result) {
      const rank = new Map(result.order.map((b, i) => [b.id, i]));
      const boxes = { ...plan.boxes };
      const places = { ...plan.places };
      for (const track of layout.tracks) {
        [...track.boxes].sort((a, b) => rank.get(a.id)! - rank.get(b.id)!).forEach((box, at) => {
          boxes[box.id] = { ...boxes[box.id]!, at };
          if (!box.started) itemsInOrder(box.items).forEach((item, i) => { places[item.key] = { box: box.id, at: i }; });
        });
      }
      return { ...plan, boxes, places };
    }
    const split = result.stuck.find((b) => b.items.length > 1);
    // Items never wait for each other in a circle (the proposal is refused, and a user can only take waits away).
    if (!split) throw new Refused('These items wait for each other in a circle. Remove one of the waits in a box’s settings.');
    const [, ...rest] = itemsInOrder(split.items);
    const base = plan.boxes[split.id]!;
    const boxes = { ...plan.boxes };
    const places = { ...plan.places };
    rest.forEach((item, i) => {
      const id = ctx.mint();
      boxes[id] = { ...base, id, name: nameOf(item.text), at: base.at + (i + 1) / (rest.length + 2) };
      places[item.key] = { box: id, at: 0 };
    });
    plan = { ...plan, boxes, places };
  }
}

const isPair = (c: PlanConflict, [before, after]: PlanPair): boolean => c.before.key === before && c.after.key === after;

function wentAhead(plan: FollowupPlan, layout: PlanLayout, pairs: readonly PlanPair[]): FollowupPlan {
  let next = plan;
  for (const [before, after] of pairs) {
    const needs = next.needs[after] ?? [];
    if (needs.some((n) => n.key === before)) next = { ...next, needs: patch(next.needs, after, needs.map((n) => (n.key === before ? { ...n, waived: true as const } : n))) };
    const track = found(layout.tracks.find((t) => t.boxes.some((b) => b.items.some((i) => i.key === after))));
    const box = track.boxes.find((b) => b.items.some((i) => i.key === after))!;
    const above = track.boxes.slice(0, track.boxes.indexOf(box)).some((b) => b.items.some((i) => i.key === before));
    const own = next.boxes[box.id]!;
    if (above && !own.skip?.includes(before)) next = { ...next, boxes: patch(next.boxes, box.id, { ...own, skip: [...(own.skip ?? []), before] }) };
  }
  return next;
}

/** What is in the way, in one sentence. */
export const conflictText = (c: PlanConflict): string => `“${c.after.text}” waits for “${c.before.text}”${c.kind === 'left-out' ? ', which is not selected' : ', which cannot be done first in this order'}.`;

/** The plan after one change; throws the reason it may not be made. */
export function changePlan(given: FollowupPlan, list: Followup, asked: PlanChange, ctx: ChangeContext): FollowupPlan {
  if (given.state !== 'ready') throw new Refused('There is no plan to change yet.');
  const { plan, ids } = settled(given, list, ctx);
  const id = (x: string): string => ids[x] ?? x;
  const layout = layoutOf(plan, list, ctx);
  const boxAt = (x: string): LaidBox => found(boxesOf(layout).find((b) => b.id === id(x)));
  switch (asked.do) {
    case 'move': {
      const { to } = asked;
      const before = to.before === undefined ? {} : { before: id(to.before) };
      return moved(plan, layout, { ...asked, ...(asked.box !== undefined ? { box: id(asked.box) } : {}), to: 'box' in to ? { box: id(to.box), ...before } : { track: id(to.track), ...before } }, ctx);
    }
    case 'pick': {
      const items = new Map(planItems(layout).map((i) => [i.key, i]));
      const picks = { ...plan.picks };
      for (const key of asked.items) {
        const item = found(items.get(key));
        if (item.locked) continue;
        picks[key] = !asked.on ? 'off' : item.pick === 'go' ? 'go' : 'on';
      }
      return { ...plan, picks };
    }
    case 'box': {
      const box = boxAt(asked.box);
      const onlyName = Object.keys(asked.set).every((k) => k === 'name');
      if (box.locked && !onlyName) throw new Refused('That box has started, so only its name can change.');
      return { ...plan, boxes: patch(plan.boxes, box.id, withSettings(plan.boxes[box.id]!, asked.set)) };
    }
    case 'computers': {
      const { computers: _computers, ...rest } = plan;
      if (asked.computers && !asked.computers.length) throw new Refused(NO_COMPUTER);
      return asked.computers ? { ...rest, computers: asked.computers } : rest;
    }
    case 'forget': {
      const needs = plan.needs[asked.item] ?? [];
      return { ...plan, needs: patch(plan.needs, asked.item, needs.filter((n) => n.key !== asked.key)) };
    }
    case 'fix': {
      const now = conflictsOf(layout).filter((c) => asked.pairs.some((p) => isPair(c, p)));
      const picks = { ...plan.picks };
      for (const c of now) if (c.kind === 'left-out') picks[c.before.key] = 'on';
      const next = { ...plan, picks };
      return now.some((c) => c.kind === 'order') ? inWorkableOrder(next, list, ctx) : next;
    }
    case 'anyway':
      return wentAhead(plan, layout, asked.pairs);
    case 'place': {
      const free = new Map(planItems(layout).filter((i) => !i.locked).map((i) => [i.key, i]));
      const started = new Set(boxesOf(layout).filter((b) => b.started).map((b) => b.id));
      const boxes = { ...plan.boxes };
      const places = { ...plan.places };
      for (const [box, to] of Object.entries(asked.boxes)) if (boxes[box] && !started.has(box) && plan.tracks[to.track] !== undefined) boxes[box] = { ...boxes[box]!, track: to.track, at: to.at };
      for (const [key, to] of Object.entries(asked.items)) if (free.has(key) && boxes[to.box] && !started.has(to.box)) places[key] = { box: to.box, at: to.at };
      return { ...plan, boxes, places };
    }
    case 'start': {
      const chosen = planItems(layout).filter((i) => !i.locked && i.pick === 'on').map((i) => i.key);
      if (!chosen.length) throw new Refused('Select the work to start.');
      const seen = new Set(asked.items);
      if (chosen.length !== seen.size || chosen.some((key) => !seen.has(key))) throw new Refused('What is selected changed. Look at it again before you start it.');
      const [conflict] = conflictsOf(layout);
      if (conflict) throw new Refused(`${conflictText(conflict)} Settle this before you start.`);
      const [nowhere] = ctx.canTake ? boxesNowhere(plan, layout, ctx.canTake) : [];
      if (nowhere) throw new Refused(`${nowhereText(nowhere)} Choose its computers before you start.`);
      return { ...plan, picks: { ...plan.picks, ...Object.fromEntries(chosen.map((key) => [key, 'go' as const])) } };
    }
    case 'retry': {
      const box = boxAt(asked.box);
      if (!box.open) throw new Refused('There is nothing to try again in that box.');
      const stand = workStand(box.open, ctx);
      if (stand === 'working' || stand === 'needs') throw new Refused('That box is still under way. Open its session, or stop it first.');
      // The items it had were confirmed, so they start again without another confirmation.
      const again = box.items.filter((i) => !i.checked && wanted(i) && heldBy(box.work, i.key));
      return {
        ...plan, picks: { ...plan.picks, ...Object.fromEntries(again.map((i) => [i.key, 'go' as const])) },
        work: patch(plan.work, box.id, plan.work[box.id]!.map((w) => (w.id === box.open!.id ? { ...w, over: true as const } : w))),
      };
    }
  }
}

/** What to send to put back what a change moved: the places that differ, as they were. */
export function undoOf(before: FollowupPlan, after: FollowupPlan): Extract<PlanChange, { do: 'place' }> {
  const items = Object.fromEntries(Object.entries(before.places).filter(([key, p]) => after.places[key] !== undefined && (after.places[key]!.box !== p.box || after.places[key]!.at !== p.at)));
  const boxes = Object.fromEntries(Object.entries(before.boxes).filter(([key, b]) => after.boxes[key] && (after.boxes[key]!.track !== b.track || after.boxes[key]!.at !== b.at)).map(([key, b]) => [key, { track: b.track, at: b.at }]));
  return { do: 'place', items, boxes };
}

// ---- reading a change from a request -----------------------------------------------------------------------------------

const ID_MAX = 300;
const object = (value: unknown): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Refused('That is not a change to a plan.');
  return value as Record<string, unknown>;
};
const name = (value: unknown): string => {
  if (typeof value !== 'string' || !value || value.length > ID_MAX) throw new Refused('That is not a change to a plan.');
  return value;
};
const names = (value: unknown): string[] => {
  if (!Array.isArray(value) || value.length > 1000) throw new Refused('That is not a change to a plan.');
  return value.map(name);
};
const place = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Refused('That is not a change to a plan.');
  return value;
};
const pairsOf = (value: unknown): PlanPair[] => {
  if (!Array.isArray(value) || !value.length || value.length > 1000) throw new Refused('That is not a change to a plan.');
  return value.map((p) => {
    const [before, after] = names(p);
    return [name(before), name(after)];
  });
};
/** A set of computers, each once; null where the choice is left to the plan, or to the computer that runs the list. */
const computersOf = (value: unknown): string[] | null => {
  if (value === null) return null;
  const ids = [...new Set(names(value))];
  if (ids.length > COMPUTERS_MAX) throw new Refused('That is not a change to a plan.');
  return ids;
};
const textOrNull = (value: unknown): string | null => (value === null ? null : name(value));
const entries = (value: unknown): [string, Record<string, unknown>][] => Object.entries(object(value)).slice(0, 1000).map(([k, v]) => [name(k), object(v)]);

function settingsOf(raw: Record<string, unknown>): BoxSettings {
  const known = ['name', 'by', 'project', 'machines', 'agent', 'model', 'factory'];
  if (!Object.keys(raw).length || Object.keys(raw).some((k) => !known.includes(k))) throw new Refused('That is not a setting of a box.');
  return {
    ...(raw.name !== undefined ? { name: name(raw.name) } : {}), ...(raw.by !== undefined ? { by: name(raw.by) as PlanDoer } : {}),
    ...(raw.project !== undefined ? { project: textOrNull(raw.project) } : {}), ...(raw.machines !== undefined ? { machines: computersOf(raw.machines) } : {}),
    ...(raw.agent !== undefined ? { agent: textOrNull(raw.agent) as Agent | null } : {}), ...(raw.model !== undefined ? { model: textOrNull(raw.model) } : {}),
    ...(raw.factory !== undefined ? { factory: textOrNull(raw.factory) } : {}),
  };
}

/** A change as a window or another computer sent it, rebuilt from the fields it may have. */
export function asPlanChange(raw: unknown): PlanChange {
  const c = object(raw);
  switch (c.do) {
    case 'move': {
      const to = object(c.to);
      const before = to.before === undefined ? {} : { before: name(to.before) };
      if ((c.item === undefined) === (c.box === undefined) || (to.track === undefined) === (to.box === undefined)) throw new Refused('Move one box or one item, to one place.');
      return { do: 'move', ...(c.item !== undefined ? { item: name(c.item) } : { box: name(c.box) }), to: to.box !== undefined ? { box: name(to.box), ...before } : { track: name(to.track), ...before } };
    }
    case 'pick': return { do: 'pick', items: names(c.items), on: c.on === true };
    case 'box': return { do: 'box', box: name(c.box), set: settingsOf(object(c.set)) };
    case 'computers': return { do: 'computers', computers: computersOf(c.computers) };
    case 'forget': return { do: 'forget', item: name(c.item), key: name(c.key) };
    case 'fix': return { do: 'fix', pairs: pairsOf(c.pairs) };
    case 'anyway': return { do: 'anyway', pairs: pairsOf(c.pairs) };
    case 'place': return {
      do: 'place', items: Object.fromEntries(entries(c.items).map(([k, v]) => [k, { box: name(v.box), at: place(v.at) }])),
      boxes: Object.fromEntries(entries(c.boxes).map(([k, v]) => [k, { track: name(v.track), at: place(v.at) }])),
    };
    case 'start': return { do: 'start', items: names(c.items) };
    case 'retry': return { do: 'retry', box: name(c.box) };
    default: throw new Refused('That is not a change to a plan.');
  }
}

/** Whatever a window may ask, rebuilt from the fields it may have. */
export function asPlanAsk(raw: unknown): PlanAsk {
  const { do: asked, item, attempt } = object(raw);
  if (asked === 'hold' || asked === 'release') return { do: asked, item: name(item), attempt: name(attempt) };
  return asked === 'review' || asked === 'cancel' || asked === 'resume' ? { do: asked } : asPlanChange(raw);
}
