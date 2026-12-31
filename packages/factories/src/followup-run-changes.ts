// Changes to a run while it is in progress: an item, or a track of them, added to its list and its plan; an item taken out
// of the run and left on the list for later, or deleted from the list too; and either put back. The list and the plan come out together, for one write, so no plan ever places an item
// the list does not have. Every other change is of the plan alone (followup-plan-changes.ts). Work that has started is
// never taken out, and what is added never joins it. Pure.
import { Refused, RUN_AUTHORITIES, type Followup, type FollowupChoice, type FollowupDecision, type FollowupItemSource, type FollowupPlan, type PlanNeed, type PlanPick, type RunPolicy } from '@kestrel/agent-contract/core';
import { summarized, withRemoved } from './followup-list.ts';
import { ANOTHER_TRACK, boxNameOf, changePlan, conflictText, PLAN_CHANGED, type ChangeContext, type PlanChange } from './followup-plan-changes.ts';
import { actionText, choiceMark, needsDecision, storedChoice, storedDecision } from './followup-decisions.ts';
import { boxesNowhere, boxesOf, conflictsOf, layoutOf, nowhereText, planItems } from './followup-plan.ts';
import { NOT_SHOWN, samePolicy, withoutAuthority } from './followup-run-policy.ts';
import { followupNotes, hasSubsteps, parseFollowupItems } from './followups.ts';

/** The most items one change may add as a track. */
export const TRACK_ITEMS_MAX = 100;

/** An item deleted from the list, as it was, and the item it stood after (null: it was first). */
export interface DeletedItem {
  key: string;
  text: string;
  depth?: number;
  context?: string;
  notes?: string;
  source?: FollowupItemSource;
  decision?: FollowupDecision;
  choice?: FollowupChoice;
  after: string | null;
}

/** An item to add. `key`: made by the asker, so that asking twice adds it once. */
export interface NewItem {
  key: string;
  text: string;
  context?: string;
}

/** Puts back into the run what `remove` took out, as it was: made by `removalOf` before it is removed. */
export interface Restore {
  do: 'restore';
  item: string;
  /** Absent: it was among the items added since the plan. */
  place?: { box: string; at: number };
  pick: PlanPick;
  /** The items that waited for it, and why. With it out of the run they wait for it no more. */
  waited: { item: string; why: string; waived?: true }[];
  /** The boxes told not to wait for it. */
  skipped: string[];
  /** It was out of the run and left for later already, so it goes back to that. */
  later?: true;
  /** Given when it was deleted from the list too: its rows, after any heading that went with it, what it waited for and its date. */
  deleted?: { rows: DeletedItem[]; needs: PlanNeed[]; date?: string };
}

/** The card an orchestrator's proposed change of its run is, answered in its conversation (server followups/change-kind.ts). */
export const RUN_CHANGE_KIND = 'run-change';
/** What the user may change on that card before accepting it, by the name its answer has. `project`: an id, '' for none; `items`: one on each line. */
export type RunChangeEdits = Partial<Record<'name' | 'step' | 'project' | 'items', string>>;

/** Where added work is done, and whether it starts: the same for one item and for a track. */
export interface AddedWork {
  /** The project it is done in; null: none. Absent: the followup's own. */
  project?: string | null;
  /** The name of its step. Absent: the item's words, or for a track its name. */
  step?: string;
  /** Confirmed in the same write, exactly these items. What cannot start is refused, and then nothing is added. */
  start?: true;
}

export type ListChange =
  /** A new item, in a step of its own at the end of a track (`before`: before a step that has not started). */
  | { do: 'add' } & NewItem & AddedWork & { to: { track: string; before?: string } }
  /** Out of the run and left on the list for later (`OutsideItem`): a `move` puts it in again, `restore` undoes it. Also of a confirmed item. */
  /** `delete`: off the list as well, in the same write; then only `restore` brings it back. */
  | { do: 'remove'; item: string; delete?: true }
  /** A new track with these items in one step, in this order, for one session: all of them or none. `each`: a step, and so a session, for every item. */
  | { do: 'add-track'; name: string; items: NewItem[]; each?: true } & AddedWork
  | Restore;

export type RunChange = PlanChange | ListChange;

/** A followup's list and the plan of its run, as one write has them. */
export interface RunState {
  plan: FollowupPlan;
  list: Followup;
}

type Item = Followup['items'][number];

/** An item's words by the rules every list has; a refusal rather than an error, for they come from the user. */
function itemOf(text: string, context: string | undefined): Pick<Item, 'text' | 'context'> {
  try {
    const { text: said, context: more } = parseFollowupItems([{ text, ...(context !== undefined ? { context } : {}) }])[0]!;
    return { text: said, ...(more ? { context: more } : {}) };
  } catch (error) {
    throw new Refused((error as Error).message);
  }
}

const without = <T>(record: Readonly<Record<string, T>>, key: string): Record<string, T> => Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));

/** The plan with a loose item in a box of its own, named for it. */
function inOwnBox({ plan, list }: RunState, key: string, to: { track: string; before?: string }, ctx: ChangeContext): FollowupPlan {
  const placed = changePlan(plan, list, { do: 'move', item: key, to }, ctx);
  const box = placed.boxes[placed.places[key]!.box]!;
  return { ...placed, boxes: { ...placed.boxes, [box.id]: { ...box, name: boxNameOf(actionText(list.items.find((i) => i.key === key)!)) } } };
}

/** The step new work is in, with the project and the name it was given. */
function setUp({ plan, list }: RunState, key: string, { project, step }: AddedWork, ctx: ChangeContext): RunState {
  const set = { ...(project !== undefined ? { project } : {}), ...(step !== undefined ? { name: step } : {}) };
  return Object.keys(set).length ? { list, plan: changePlan(plan, list, { do: 'box', box: plan.places[key]!.box, set }, ctx) } : { plan, list };
}

/** Added items confirmed as `start` confirms what is selected, but these alone: nothing else the user selected starts with them. */
function confirmed({ plan, list }: RunState, keys: readonly string[], ctx: ChangeContext): RunState {
  const layout = layoutOf(plan, list, ctx);
  const conflict = conflictsOf(layout).find((c) => keys.includes(c.before.key) || keys.includes(c.after.key));
  if (conflict) throw new Refused(`${conflictText(conflict)} Nothing was added. Settle this first, or add it without starting it.`);
  const mine = boxesOf(layout).filter((b) => b.items.some((i) => keys.includes(i.key)));
  const nowhere = ctx.canTake && boxesNowhere(plan, layout, ctx.canTake).find((b) => mine.some((m) => m.id === b.id));
  if (nowhere) throw new Refused(`${nowhereText(nowhere)} Nothing was added. Choose another project or the plan’s computers first.`);
  const free = mine.flatMap((b) => b.items).filter((i) => keys.includes(i.key) && !i.locked);
  return { list, plan: { ...plan, picks: { ...plan.picks, ...Object.fromEntries(free.map((i) => [i.key, 'go' as const])) } } };
}

function listed(state: RunState, asked: NewItem, ctx: ChangeContext): RunState {
  const item = itemOf(asked.text, asked.context);
  if (state.list.items.some((i) => i.key === asked.key)) throw new Refused('An item with that key is on the list already.');
  return {
    list: { ...state.list, items: [...state.list.items, { ...item, key: asked.key, checked: false, ...(state.list.runSessionId ? { launchKey: ctx.mint() } : {}) }] },
    plan: { ...state.plan, picks: { ...state.plan.picks, [asked.key]: 'on' } },
  };
}

function added(state: RunState, asked: Extract<ListChange, { do: 'add' }>, ctx: ChangeContext): RunState {
  // Asked again because the answer was lost: it is there already, and confirmed if that was asked with it.
  if (state.list.items.some((i) => i.key === asked.key && i.text === itemOf(asked.text, asked.context).text)) return state;
  const next = listed(state, asked, ctx);
  const placed = setUp({ list: next.list, plan: inOwnBox(next, asked.key, asked.to, ctx) }, asked.key, asked, ctx);
  return asked.start ? confirmed(placed, [asked.key], ctx) : placed;
}

function addedTrack(state: RunState, asked: Extract<ListChange, { do: 'add-track' }>, ctx: ChangeContext): RunState {
  const { items, name, start, each, ...work } = asked;
  if (!name.trim()) throw new Refused('Name the track.');
  if (!items.length || items.length > TRACK_ITEMS_MAX) throw new Refused(`Add a track with 1–${TRACK_ITEMS_MAX} items.`);
  if (each && work.step !== undefined) throw new Refused('A step for every item is named by its item.');
  const keys = items.map((i) => i.key);
  if (new Set(keys).size !== items.length) throw new Refused('Two of the items have the same key.');
  // Asked again because the answer was lost.
  if (items.every((i) => state.list.items.some((x) => x.key === i.key && x.text === itemOf(i.text, i.context).text))) return state;
  const boxOf = ({ plan }: RunState): string => plan.places[keys[0]!]!.box;
  const trackOf = (made: RunState): string => made.plan.boxes[boxOf(made)]!.track;
  const step = each ? {} : { step: work.step ?? boxNameOf(name.trim()) };
  const project = work.project !== undefined ? { project: work.project } : {};
  const placed = items.reduce((made, item, i): RunState => {
    if (i && !each) {
      const next = listed(made, item, ctx);
      return { list: next.list, plan: changePlan(next.plan, next.list, { do: 'move', item: item.key, to: { box: boxOf(made) } }, ctx) };
    }
    return added(made, { do: 'add', ...item, ...project, ...step, to: { track: i ? trackOf(made) : ANOTHER_TRACK } }, ctx);
  }, state);
  const next = { list: placed.list, plan: changePlan(placed.plan, placed.list, { do: 'track', track: trackOf(placed), name }, ctx) };
  return start ? confirmed(next, keys, ctx) : next;
}

/** Where the rows are that go with a deleted item: itself, and each heading it is the last item of, which would become work of its own. */
function rowsWith(list: Followup, index: number): number[] {
  const rows = [index];
  for (;;) {
    const top = rows[0]!;
    const depth = list.items[top]!.depth ?? 0;
    const next = list.items[index + 1]?.depth ?? 0;
    if (top === 0 || depth === 0 || (list.items[top - 1]!.depth ?? 0) !== depth - 1 || next >= depth) return rows;
    rows.unshift(top - 1);
  }
}

function deletionOf(plan: FollowupPlan, list: Followup, index: number): NonNullable<Restore['deleted']> {
  const key = list.items[index]!.key!;
  return {
    rows: rowsWith(list, index).map((at): DeletedItem => {
      const { key: own, text, depth, context, notes, source, decision, choice } = list.items[at]!;
      return { key: own!, text, ...(depth ? { depth } : {}), ...(context ? { context } : {}), ...(notes ? { notes } : {}), ...(source ? { source: { ...source } } : {}), ...(decision ? { decision } : {}), ...(choice ? { choice } : {}), after: list.items[at - 1]?.key ?? null };
    }),
    needs: (plan.needs[key] ?? []).map((n) => ({ ...n })), ...(plan.dates[key] ? { date: plan.dates[key] } : {}),
  };
}

/** What puts an item back into the run as it is now, and what waits for it until it goes; null when there is nothing to take away. `deletes`: it is deleted from the list too. */
export function removalOf(plan: FollowupPlan, list: Followup, key: string, deletes = false): Restore | null {
  const index = list.items.findIndex((i) => i.key === key);
  const waited = Object.entries(plan.needs).flatMap(([item, needs]) => needs.filter((n) => n.key === key).map(({ key: _key, ...why }) => ({ item, ...why })));
  const isLater = !plan.places[key] && (plan.picks[key] === 'off' || list.items[index]?.decision !== undefined || plan.chose?.[key] !== undefined);
  if (index < 0 || (isLater && !deletes)) return null;
  return {
    do: 'restore', item: key, ...(plan.places[key] ? { place: { ...plan.places[key] } } : {}), pick: plan.picks[key] ?? 'off', waited,
    skipped: Object.values(plan.boxes).filter((b) => b.skip?.includes(key)).map((b) => b.id),
    ...(isLater ? { later: true as const } : {}), ...(deletes ? { deleted: deletionOf(plan, list, index) } : {}),
  };
}

/** The list and the plan without an item that is out of the run. */
function deleted({ plan, list }: RunState, key: string): RunState {
  const rows = new Set(rowsWith(list, list.items.findIndex((i) => i.key === key)));
  const items = list.items.filter((_, i) => !rows.has(i));
  if (!items.length) throw new Refused('A followup needs at least one item. Archive the followup instead.');
  const source = list.source && withRemoved(list.source, list.items.filter((_, i) => rows.has(i)));
  return {
    list: summarized({ ...list, ...(source ? { source } : {}), items }),
    plan: { ...plan, picks: without(plan.picks, key), dates: without(plan.dates, key), needs: without(plan.needs, key) },
  };
}

function removed({ plan, list }: RunState, key: string, ctx: ChangeContext): RunState {
  const layout = layoutOf(plan, list, ctx);
  const item = planItems(layout).find((i) => i.key === key);
  const outside = layout.outside.find((i) => i.key === key);
  // Asked again because the answer was lost: it is out already.
  if (outside?.why === 'later' || outside?.why === 'decision') return { plan, list };
  if (item?.checked || outside?.why === 'done') throw new Refused(`“${(item ?? outside)!.text}” is done, so it stays in the run.`);
  if (item?.own || outside) throw new Refused(`“${(item ?? outside)!.text}” is done by a session of its own, so it cannot be removed from the run.`);
  if (!item) throw new Refused(PLAN_CHANGED);
  if (item.locked) throw new Refused(`“${item.text}” has started, so it cannot be removed from the run.`);
  return {
    list,
    plan: {
      // Off and with no place is out of the run (`layoutOf`). What it waits for itself, and its date, are kept for when it comes back.
      ...plan, places: without(plan.places, key), picks: { ...plan.picks, [key]: 'off' },
      // Nothing in the run waits for an item that is not in it.
      needs: Object.fromEntries(Object.entries(plan.needs).map(([k, needs]) => [k, needs.some((n) => n.key === key) ? needs.filter((n) => n.key !== key) : needs])),
      boxes: Object.fromEntries(Object.entries(plan.boxes).map(([id, box]) => {
        if (!box.skip?.includes(key)) return [id, box];
        const { skip, ...rest } = box;
        const left = skip.filter((k) => k !== key);
        return [id, left.length ? { ...rest, skip: left } : rest];
      })),
    },
  };
}

function notesAgain(notes: string | undefined): Pick<Item, 'notes'> {
  try {
    const said = followupNotes(notes);
    return said ? { notes: said } : {};
  } catch (error) {
    throw new Refused((error as Error).message);
  }
}

/** The list with deleted rows back where they were; a row whose neighbour is gone goes last. */
function withRows(list: Followup, back: readonly DeletedItem[], mint: () => string): Followup {
  let items = [...list.items];
  for (const { after, depth = 0, source, key, text, context, notes, decision: asked, choice: chosen } of back) {
    const [decision, choice] = [asked ? storedDecision(asked) : null, chosen ? storedChoice(chosen) : null];
    const before = after === null ? -1 : items.findIndex((i) => i.key === after);
    // Never in where it would take over what is under another heading.
    const isLost = (after !== null && before < 0) || (items[before + 1]?.depth ?? 0) > depth;
    const at = isLost ? items.length : before + 1;
    const fits = isLost || at === 0 ? 0 : Math.min(depth, (items[at - 1]!.depth ?? 0) + 1);
    const row: Item = { ...itemOf(text, context), ...notesAgain(notes), key, checked: false, ...(fits ? { depth: fits } : {}), ...(source ? { source } : {}), ...(decision ? { decision, ...(choice ? { choice } : {}) } : {}), ...(list.runSessionId ? { launchKey: mint() } : {}) };
    items = [...items.slice(0, at), row, ...items.slice(at)];
  }
  const ids = new Set(back.flatMap((i) => (i.source ? [i.source.id] : [])));
  if (!list.source?.removed || !ids.size) return { ...list, items };
  const { removed: remembered, ...source } = list.source;
  const left = remembered.filter((r) => !ids.has(r.id));
  return { ...list, items, source: { ...source, ...(left.length ? { removed: left } : {}) } };
}

/** A deleted item back on the list, out of the run and for later. */
function listedAgain({ plan, list }: RunState, key: string, { rows, needs, date }: NonNullable<Restore['deleted']>, ctx: ChangeContext): RunState {
  const missing = rows.filter((r) => !list.items.some((i) => i.key === r.key));
  const back = summarized(withRows(list, missing, ctx.mint));
  const index = back.items.findIndex((i) => i.key === key);
  if (index < 0 || hasSubsteps(back, index)) throw new Refused(PLAN_CHANGED);
  return { list: back, plan: { ...plan, picks: { ...plan.picks, [key]: 'off' }, ...(needs.length ? { needs: { ...plan.needs, [key]: needs } } : {}), ...(date ? { dates: { ...plan.dates, [key]: date } } : {}) } };
}

function restored(state: RunState, asked: Restore, ctx: ChangeContext): RunState {
  const { item: key } = asked;
  const { plan, list } = asked.deleted && !state.list.items.some((i) => i.key === key) ? listedAgain(state, key, asked.deleted, ctx) : state;
  if (asked.later) return { plan, list };
  const layout = layoutOf(plan, list, ctx);
  const outside = layout.outside.find((i) => i.key === key);
  if (!outside && !planItems(layout).some((i) => i.key === key)) throw new Refused(PLAN_CHANGED);
  // Asked twice, put back on another computer already, or done or given to a session meanwhile.
  if (outside?.why !== 'later') return { plan, list };
  const before = boxesOf(layout);
  const free = new Set(before.flatMap((b) => b.items.filter((i) => !i.locked).map((i) => i.key)));
  const started = new Set(before.filter((b) => b.started).map((b) => b.id));
  const needs = { ...plan.needs };
  for (const { item, ...why } of asked.waited) if (free.has(item) && !needs[item]?.some((n) => n.key === key)) needs[item] = [...(needs[item] ?? []), { key, ...why }];
  const box = asked.place && plan.boxes[asked.place.box];
  const picks = without(plan.picks, key);
  const loose: FollowupPlan = {
    ...plan, needs, picks: asked.pick === 'off' ? picks : { ...picks, [key]: asked.pick },
    boxes: Object.fromEntries(Object.entries(plan.boxes).map(([id, b]) => [id, asked.skipped.includes(id) && !b.skip?.includes(key) ? { ...b, skip: [...(b.skip ?? []), key] } : b])),
  };
  const track = box && before.some((b) => b.track === box.track) ? box.track : ANOTHER_TRACK;
  const back = !box ? loose
    : started.has(box.id) ? inOwnBox({ plan: loose, list }, key, { track }, ctx)
      : { ...loose, places: { ...loose.places, [key]: { ...asked.place! } } };
  // Confirmed before, and the plan has changed since so that it cannot be done as it stands: the user settles that first.
  const stuck = asked.pick === 'go' && conflictsOf(layoutOf(back, list, ctx)).some((c) => c.before.key === key || c.after.key === key);
  return { list, plan: stuck ? { ...back, picks: { ...back.picks, [key]: 'on' } } : back };
}

/** An item left for later put into the run again, where the user put it: selected, and started only once they confirm it. */
function takenUp({ plan, list }: RunState, key: string, to: Extract<PlanChange, { do: 'move' }>['to'], ctx: ChangeContext): RunState {
  const item = list.items.find((i) => i.key === key)!;
  if (needsDecision(item)) throw new Refused(`Choose an option for “${item.text}” first.`);
  const mark = choiceMark(item);
  // It goes in where the user puts it now, with the answer it has now: a place and a confirmation from an earlier answer say nothing of this one.
  const { chose = {}, ...rest } = plan;
  const marks = mark ? { ...chose, [key]: mark } : without(chose, key);
  const loose = { ...rest, places: without(plan.places, key), picks: { ...plan.picks, [key]: 'on' as const }, ...(Object.keys(marks).length ? { chose: marks } : {}) };
  return { list, plan: 'box' in to ? changePlan(loose, list, { do: 'move', item: key, to }, ctx) : inOwnBox({ plan: loose, list }, key, to, ctx) };
}

/** Whether any item is confirmed: what the plan grants is granted with the first. */
const hasConfirmed = (plan: FollowupPlan): boolean => Object.values(plan.picks).includes('go');

/**
 * The policy as Start grants it: exactly the record the user was shown (`seen`). A window that shows none (an older
 * Kestrel, or one that confirms another way) confirms the work alone, so no authority goes with it.
 */
function granting(before: FollowupPlan, after: FollowupPlan, seen: RunPolicy | undefined, now: number): FollowupPlan {
  const { policy } = after;
  if (seen && policy && !samePolicy(seen, policy)) throw new Refused('What the orchestrator may do changed. Look at it again before you start.');
  if (!policy || policy.granted !== undefined || hasConfirmed(before) || !hasConfirmed(after)) return after;
  const narrow = !seen && RUN_AUTHORITIES.some((a) => policy[a]) ? { ...withoutAuthority(policy), notes: [...(policy.notes ?? []), NOT_SHOWN] } : policy;
  return { ...after, policy: { ...narrow, granted: now } };
}

/** The list and the plan after one change; throws the reason it may not be made. */
export function changeRun(plan: FollowupPlan, list: Followup, asked: RunChange, ctx: ChangeContext): RunState {
  const next = changed(plan, list, asked, ctx);
  return { list: next.list, plan: granting(plan, next.plan, asked.do === 'start' ? asked.policy : undefined, ctx.now) };
}

function changed(plan: FollowupPlan, list: Followup, asked: RunChange, ctx: ChangeContext): RunState {
  if (plan.state !== 'ready') throw new Refused('There is no plan to change yet.');
  const state = { plan, list };
  switch (asked.do) {
    case 'add': return added(state, asked, ctx);
    case 'add-track': return addedTrack(state, asked, ctx);
    case 'remove': {
      // Asked again because the answer was lost: it is gone already.
      if (asked.delete && !list.items.some((i) => i.key === asked.item)) return state;
      const out = removed(state, asked.item, ctx);
      return asked.delete ? deleted(out, asked.item) : out;
    }
    case 'restore': return restored(state, asked, ctx);
    case 'move': {
      const { item, to } = asked;
      if (item !== undefined && layoutOf(plan, list, ctx).outside.some((i) => i.key === item && (i.why === 'later' || i.why === 'decision'))) return takenUp(state, item, to, ctx);
    }
  }
  return { list, plan: changePlan(plan, list, asked, ctx) };
}
