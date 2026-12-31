// What the plan of a followup's run means (agent-contract core/followup-plan.ts has its shape): how it is laid out over
// the followup's items as they are now, what is in the way of what, where each box and item stands, and which boxes may
// start. The server starts boxes by these rules and the window draws by them, so the two never disagree. Pure.
//
// The layout is made from the followup's items, not from the plan, so no item is ever lost or drawn twice, whatever was
// edited or merged: an item no longer on the list leaves the plan, one checked anywhere is done here, and an open one the
// plan has no place for is in a last box of its own (`NEW_BOX`), left for later until the user picks it, or, when the user
// took it out of the run, listed beside it (`outside`).
import type { ByHand, Followup, FollowupPlan, PlanBox, PlanNeed, PlanPick, PlanWork, StatusKey } from '@kestrel/agent-contract/core';
import type { SessionHas } from './followup-plan-needs.ts';
import { isCheckingIn } from './followup-run-checks.ts';
import { actionContext, actionText, choiceMark, needsDecision, notesOf } from './followup-decisions.ts';
import { hasSubsteps } from './followups.ts';

/** The box and track that hold the items added since the plan was made. They exist only until one of them is changed. */
export const NEW_BOX = 'new';
export const NEW_TRACK = 'new-track';

/** A session a box started just now may not be listed yet; for this long that is not "gone". */
export const ARRIVING_MS = 120_000;

/**
 * An item the user is starting a session of their own for is theirs for this long with no session named. Making one may
 * wait on a question to the user; past this, the window that asked was closed or its computer stopped.
 */
export const BY_HAND_MS = 30 * 60_000;

/** Whether an attempt still holds its item. Its session may not be listed here yet; once it is, it does until it is put away. */
export function byHandStands(hold: ByHand, session: 'live' | 'archived' | 'missing', now: number): boolean {
  return hold.session !== undefined && session !== 'missing' ? session === 'live' : now - hold.at < BY_HAND_MS;
}

type Item = Followup['items'][number];

/** What a plan reads of a session: where it stands, and whether it is still in sight. */
export interface PlanSession {
  status: StatusKey;
  archived: boolean;
  /** What it has for the user (followup-plan-needs.ts `planSessionOf`); absent where only its stand is asked for. */
  has?: SessionHas;
}
export type PlanSessionOf = (id: string) => PlanSession | null;

export interface PlanFacts {
  sessionOf: PlanSessionOf;
  now: number;
  /** The followup's own project: where items added since the plan would be done. */
  project?: string | null;
}

/**
 * Where a box or an item stands. `checking`: its turn ended with work open, and the orchestrator looks at it before the
 * user is asked. `room`: ready, waiting for a free session. `computer`: ready, and none of its computers
 * takes it now. `later`: not confirmed.
 */
export type PlanStand = 'done' | 'working' | 'checking' | 'needs' | 'stopped' | 'room' | 'computer' | 'date' | 'waiting' | 'later';
export const PLAN_STAND_LABEL: Record<PlanStand, string> = {
  done: 'Complete', working: 'Working', checking: 'Checking in', needs: 'Needs you', stopped: 'Stopped', room: 'Waiting for a free session', computer: 'Waiting for a computer', date: 'Scheduled', waiting: 'Waiting', later: 'For later',
};

export interface LaidItem {
  key: string;
  /** Its place in the followup's own list, and its number among the items that are work (headings are not counted). */
  index: number;
  number: number;
  text: string;
  context?: string;
  /** The user's own notes, beside a workflow's `context`. */
  notes?: string;
  /** The heading it is under. */
  under?: string;
  checked: boolean;
  pick: PlanPick;
  needs: PlanNeed[];
  date?: string;
  /** Started, or done: it stays where it is. */
  locked: boolean;
  /** The user gave it to a session of its own after it was planned: that session does it, and the box waits for it. `session` null: it is being made. */
  own?: { session: string | null; stand: PlanStand };
}

export interface LaidBox extends PlanBox {
  items: LaidItem[];
  work: PlanWork[];
  /** The try that holds its unfinished items; null when they are free to start. */
  open: PlanWork | null;
  /** Its session ended its turn with items open, and the orchestrator has not had its chance yet. */
  checking?: true;
  /** Some of it started: nothing is put before it or into it. */
  started: boolean;
  /** Its settings may not change now. */
  locked: boolean;
  /** Why none of its computers takes it now. */
  hold?: string;
}

export interface LaidTrack {
  id: string;
  number: number;
  /** Given by the review or the user; absent: it reads as its number. */
  name?: string;
  boxes: LaidBox[];
}

/** What a track is called, wherever it is named. */
export const trackName = (track: Pick<LaidTrack, 'name' | 'number'>): string => track.name ?? `Track ${track.number}`;

/**
 * An item the run does not cover: finished before it, already given to a session of its own, taken out of it or chosen
 * since the plan and left for later, or a decision the user has not made (`decision`).
 */
export interface OutsideItem {
  key: string;
  number: number;
  text: string;
  why: 'done' | 'session' | 'later' | 'decision';
  session?: string;
}

export interface PlanLayout {
  tracks: LaidTrack[];
  outside: OutsideItem[];
  /** The decisions not in the run, as work: what waits for one of them still does (`blockersOf`). */
  undecided: LaidItem[];
}

const byPlace = <T extends { at: number; id: string }>(a: T, b: T): number => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Whether an item is work itself: a heading only sums up the items under it. */
export const leafItems = (list: Followup): { item: Item & { key: string }; index: number }[] =>
  list.items.flatMap((item, index) => (item.key && !hasSubsteps(list, index) ? [{ item: item as Item & { key: string }, index }] : []));

/** The heading an item is under, in the list's own words. */
function headingOf(list: Followup, index: number): string | undefined {
  const depth = list.items[index]?.depth ?? 0;
  for (let i = index - 1; i >= 0 && depth > 0; i--) if ((list.items[i]!.depth ?? 0) < depth) return list.items[i]!.text;
  return undefined;
}

/** Whether a session an item was given to before the plan is still in sight, so the item is its work and not the plan's. */
const heldElsewhere = (item: Item, sessionOf: PlanSessionOf): boolean => {
  const session = item.launchedSessionId ? sessionOf(item.launchedSessionId) : null;
  return session !== null && !session.archived;
};

/** The open items a new plan must cover, each exactly once. */
export const itemsToPlan = (list: Followup, sessionOf: PlanSessionOf): { item: Item & { key: string }; index: number; number: number }[] =>
  leafItems(list).map((leaf, i) => ({ ...leaf, number: i + 1 })).filter(({ item }) => !item.checked && !heldElsewhere(item, sessionOf) && !needsDecision(item));

/** The try that holds an item: the latest one it was given to that is not over. */
export function heldBy(work: readonly PlanWork[], key: string): PlanWork | undefined {
  return [...work].reverse().find((w) => !w.over && w.items.includes(key));
}

/**
 * Whether the run or a session has an item's work, or may be about to: what the user confirmed for it stands. A start by
 * hand that named no session counts for as long as it holds the item, and a session of its own until it is archived.
 */
export const isTakenUp = (plan: FollowupPlan | null, item: Followup['items'][number], now: number, isArchived: (session: string) => boolean = () => false): boolean =>
  (item.launchedSessionId !== undefined && !isArchived(item.launchedSessionId))
  || (plan?.byHand?.[item.key!] ?? []).some((hold) => (hold.session === undefined ? byHandStands(hold, 'missing', now) : !isArchived(hold.session))) || Object.values(plan?.work ?? {}).some((work) => work.some((w) => !w.over && w.state !== 'refused' && w.items.includes(item.key!)));

/** Where a request or a session stands, before its items are looked at. */
export function workStand(work: PlanWork, facts: PlanFacts): 'working' | 'needs' | 'stopped' | 'idle' {
  if (work.state === 'refused' || work.state === 'failed') return 'stopped';
  if (work.state === 'done') return 'idle';
  if (work.kind === 'request') return work.asked ? 'needs' : 'working';
  const session = facts.sessionOf(work.id);
  if (!session) return work.state === 'starting' || facts.now - work.at < ARRIVING_MS ? 'working' : 'stopped';
  if (session.archived) return 'stopped';
  switch (session.status) {
    case 'working': return 'working';
    case 'needs-you': return 'needs';
    case 'failed': case 'stopped': case 'interrupted': return 'stopped';
    // Its turn ended and it left items unchecked: the user looks at what it said.
    default: return 'idle';
  }
}

/** Whether an agent can look into why a try failed. A session that never started left nothing to look into, and another would be refused as it was. */
export const canTroubleshoot = (work: PlanWork, facts: PlanFacts): boolean => workStand(work, facts) === 'stopped' && !(work.kind === 'session' && work.state === 'refused');

/** The failed try that `work` (its own latest, or the one about to start) is to look into; null when it is none of that. */
export function troubleshoots(work: readonly PlanWork[], current?: string): PlanWork | null {
  const here = work.findIndex((w) => w.id === current);
  const before = here < 0 ? work : work.slice(0, here);
  const at = before.findLastIndex((w) => w.troubleshoot);
  // A start that was refused in between looked into nothing yet.
  return at >= 0 && before.slice(at + 1).every((w) => w.state === 'refused') ? before[at]! : null;
}

/** Where an item stands that a session of its own does: one whose turn ended with the item open is the user's to look at. */
function ownStand(session: string, facts: PlanFacts): PlanStand {
  const at = workStand({ id: session, kind: 'session', items: [], at: 0, state: 'started' }, facts);
  return at === 'idle' ? 'needs' : at;
}

/** Whether somebody has an item already: a try of its box, or a session of its own. */
const taken = (box: Pick<LaidBox, 'work'>, item: LaidItem): boolean => item.own !== undefined || heldBy(box.work, item.key) !== undefined;

/** The plan laid over the followup's items as they are now. */
export function layoutOf(plan: FollowupPlan, list: Followup, facts: PlanFacts): PlanLayout {
  const inBox = new Map<string, { item: LaidItem; at: number }[]>();
  const outside: OutsideItem[] = [];
  const loose: LaidItem[] = [];
  const undecided: LaidItem[] = [];
  // What a try was given stays with the box that tried it, wherever a later merge says the item goes.
  const holder = new Map<string, { box: string; at: number }>();
  for (const [box, work] of Object.entries(plan.work)) {
    if (!plan.boxes[box]) continue;
    for (const w of work) for (const [i, key] of w.items.entries()) {
      const was = holder.get(key);
      if (!w.over && w.state !== 'refused' && (!was || was.at < w.at)) holder.set(key, { box, at: w.at + i / 1e6 });
    }
  }
  // Every session the plan itself started: an item given to any other one is that session's work.
  const tries = new Set(Object.values(plan.work).flatMap((work) => work.map((w) => w.id)));
  leafItems(list).forEach(({ item, index }, i) => {
    const place = plan.places[item.key];
    const held = holder.get(item.key);
    const box = held?.box ?? (place && plan.boxes[place.box] ? place.box : null);
    const session = !item.checked && heldElsewhere(item, facts.sessionOf) && !tries.has(item.launchedSessionId!) ? item.launchedSessionId! : null;
    const holds = (item.checked ? [] : plan.byHand?.[item.key] ?? []).map((hold) => ({ hold, made: hold.session ? facts.sessionOf(hold.session) : null }));
    const theirs = session ?? holds.find(({ made }) => made && !made.archived)?.hold.session ?? null;
    const making = holds.some(({ hold, made }) => byHandStands(hold, made ? (made.archived ? 'archived' : 'live') : 'missing', facts.now));
    const own: LaidItem['own'] = theirs ? { session: theirs, stand: ownStand(theirs, facts) } : making ? { session: null, stand: 'working' } : undefined;
    const isStarted = held !== undefined || own !== undefined;
    const context = actionContext(item, isStarted);
    const laid: LaidItem = {
      key: item.key, index, number: i + 1, text: actionText(item, isStarted), checked: item.checked, pick: plan.picks[item.key] ?? 'off',
      needs: plan.needs[item.key] ?? [], locked: item.checked || isStarted,
      ...(own ? { own } : {}),
      ...(context ? { context } : {}), ...(notesOf(item) ? { notes: notesOf(item)! } : {}), ...(headingOf(list, index) ? { under: headingOf(list, index)! } : {}), ...(plan.dates[item.key] ? { date: plan.dates[item.key]! } : {}),
    };
    // A question is work only once it is answered, and in the run only with the answer the user put into it. What was planned
    // as an answer and asks nothing any more is other work, which the user has not seen: it is added and confirmed anew.
    if ((item.decision || plan.chose?.[item.key] !== undefined) && !item.checked && !isStarted && !heldElsewhere(item, facts.sessionOf)) {
      const asks = needsDecision(item);
      if (asks || plan.chose?.[item.key] !== (choiceMark(item) ?? undefined)) {
        undecided.push(laid);
        return void outside.push({ key: item.key, number: laid.number, text: laid.text, why: asks ? 'decision' : 'later' });
      }
    }
    if (box) return void inBox.set(box, [...(inBox.get(box) ?? []), { item: laid, at: place && place.box === box ? place.at : held?.at ?? 0 }]);
    if (item.checked) return void outside.push({ key: item.key, number: laid.number, text: laid.text, why: 'done' });
    if (heldElsewhere(item, facts.sessionOf)) return void outside.push({ key: item.key, number: laid.number, text: laid.text, why: 'session', session: item.launchedSessionId! });
    // Off by the user's own choice and with no place: taken out of the run. One nobody chose anything about yet is new.
    if (plan.picks[item.key] === 'off' && !own) return void outside.push({ key: item.key, number: laid.number, text: laid.text, why: 'later' });
    loose.push(laid);
  });
  const boxes = Object.values(plan.boxes).flatMap((box): LaidBox[] => {
    const items = (inBox.get(box.id) ?? []).sort((a, b) => a.at - b.at || a.item.index - b.item.index).map((x) => x.item);
    const work = plan.work[box.id] ?? [];
    if (!items.length) return [];
    const open = [...work].reverse().find((w) => !w.over && items.some((i) => !i.checked && w.items.includes(i.key))) ?? null;
    const started = work.some((w) => w.state !== 'refused' && !w.over) || items.every((i) => i.checked);
    const stand = open && workStand(open, facts);
    const checking = stand === 'idle' && open!.kind === 'session' && isCheckingIn(plan, list, facts, open!.id, box.track);
    return [{ ...box, items, work, open, started, locked: stand === 'working' || stand === 'needs' || items.every((i) => i.checked), ...(checking ? { checking: true as const } : {}), ...(plan.holds?.[box.id] ? { hold: plan.holds[box.id]! } : {}) }];
  });
  if (loose.length) {
    boxes.push({ id: NEW_BOX, track: NEW_TRACK, at: 0, name: 'Added since the plan', by: 'session', project: facts.project ?? null, items: loose, work: [], open: null, started: false, locked: false });
  }
  // A box whose track is gone (another computer removed it meanwhile) keeps its order in a track of its own, last.
  const tracks = [...new Set(boxes.map((b) => b.track))]
    .map((id) => ({ id, at: id === NEW_TRACK ? Infinity : plan.tracks[id] ?? Number.MAX_VALUE }))
    .sort(byPlace)
    .map(({ id }, i): LaidTrack => ({ id, number: i + 1, ...(plan.names?.[id] ? { name: plan.names[id] } : {}), boxes: boxes.filter((b) => b.track === id).sort((a, b) => Number(b.started) - Number(a.started) || byPlace(a, b)) }));
  return { tracks, outside, undecided };
}

export const boxesOf = (layout: PlanLayout): LaidBox[] => layout.tracks.flatMap((t) => t.boxes);
export const planItems = (layout: PlanLayout): LaidItem[] => boxesOf(layout).flatMap((b) => b.items);
/** Whether any work was confirmed: the plan is a run from then on. */
export const isRunning = (plan: FollowupPlan): boolean => Object.values(plan.picks).includes('go') || Object.values(plan.work).some((w) => w.length > 0);

export const wanted = (item: LaidItem): boolean => !item.checked && item.pick !== 'off';

/** Something in the plan's order that cannot work, or that leaves out what a chosen item waits for. */
export interface PlanConflict {
  /** `order`: `before` can never be done first as things are. `left-out`: it is not chosen. `decision`: it is a decision that is not in the run. */
  kind: 'order' | 'left-out' | 'decision';
  before: LaidItem;
  after: LaidItem;
  /** The agent's words for why one waits for the other; null when only their place in the track says so. */
  why: string | null;
}

/** The items of `box` that are not done and not waived by the box below. */
const unfinishedAbove = (above: LaidBox, box: LaidBox): LaidItem[] => above.items.filter((i) => !i.checked && !box.skip?.includes(i.key));

/** The boxes that wait, by id, for each box: the one below it in its track, and those whose items wait for one of its. */
function waitGraph(layout: PlanLayout): Map<string, Set<string>> {
  const boxAt = new Map(boxesOf(layout).flatMap((b) => b.items.map((i) => [i.key, b] as const)));
  const next = new Map<string, Set<string>>(boxesOf(layout).map((b) => [b.id, new Set()]));
  for (const track of layout.tracks) {
    track.boxes.forEach((box, n) => {
      for (const above of track.boxes.slice(0, n)) if (unfinishedAbove(above, box).length) next.get(above.id)!.add(box.id);
      if (box.open) return;
      for (const item of box.items) if (wanted(item)) for (const need of item.needs) {
        const from = boxAt.get(need.key);
        if (!need.waived && from && from !== box && !from.items.find((i) => i.key === need.key)!.checked) next.get(from.id)!.add(box.id);
      }
    });
  }
  return next;
}

function reaches(graph: ReadonlyMap<string, ReadonlySet<string>>, from: string, to: string): boolean {
  const seen = new Set<string>();
  const ahead = [from];
  while (ahead.length) {
    const id = ahead.pop()!;
    if (id === to) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    ahead.push(...(graph.get(id) ?? []));
  }
  return false;
}

/** Everything in the way of the chosen work, each pair once, in the order the plan is read. */
export function conflictsOf(layout: PlanLayout): PlanConflict[] {
  const graph = waitGraph(layout);
  const itemAt = new Map(boxesOf(layout).flatMap((box) => box.items.map((item) => [item.key, { box, item }] as const)));
  const out: PlanConflict[] = [];
  const said = new Set<string>();
  const say = (conflict: PlanConflict) => {
    const pair = JSON.stringify([conflict.before.key, conflict.after.key]);
    if (!said.has(pair)) out.push(conflict);
    said.add(pair);
  };
  for (const track of layout.tracks) {
    track.boxes.forEach((box, n) => {
      for (const [place, item] of box.items.entries()) {
        if (!wanted(item) || taken(box, item)) continue;
        for (const need of item.needs) {
          const target = itemAt.get(need.key);
          const open = need.waived ? undefined : layout.undecided.find((i) => i.key === need.key);
          if (open) say({ kind: 'decision', before: open, after: item, why: need.why });
          if (need.waived || !target || target.item.checked) continue;
          if (!wanted(target.item)) say({ kind: 'left-out', before: target.item, after: item, why: need.why });
          // One above it in its own track is in place already: what closes the circle is the wait that is not.
          else if (target.box === box ? box.items.indexOf(target.item) > place : !track.boxes.slice(0, n).includes(target.box) && reaches(graph, box.id, target.box.id)) say({ kind: 'order', before: target.item, after: item, why: need.why });
        }
      }
      const first = box.items.find((i) => wanted(i) && !taken(box, i));
      if (!first) return;
      for (const above of track.boxes.slice(0, n)) for (const item of unfinishedAbove(above, box)) if (!wanted(item)) say({ kind: 'left-out', before: item, after: first, why: null });
    });
  }
  return out;
}

/** The computers a box's session may run on, by id; null: only the one that runs the list. */
export const computersFor = (plan: Pick<FollowupPlan, 'computers'>, box: Pick<PlanBox, 'machines'>): readonly string[] | null => box.machines ?? plan.computers ?? null;

/** Whether a computer could ever do work of a project (null: of none), awake or not: it is on the account and has the project or clones it. Computer null: the one that runs the list. */
export type CanTake = (project: string | null, computer: string | null) => boolean;

/** The boxes with chosen work that none of their computers could ever take: settled before the plan starts, like a conflict. */
export const boxesNowhere = (plan: Pick<FollowupPlan, 'computers'>, layout: PlanLayout, canTake: CanTake): LaidBox[] =>
  boxesOf(layout).filter((box) => box.by === 'session' && box.items.some((i) => wanted(i) && !taken(box, i)) && !(computersFor(plan, box) ?? [null]).some((c) => canTake(box.project, c)));

export const nowhereText = (box: Pick<LaidBox, 'name' | 'project'>): string =>
  `None of the computers chosen for “${box.name}” ${box.project === null ? 'can do it: work with no project runs only on the computer that runs the list' : 'can work on its project'}.`;

/** The computer the box's work is on already, by id: what goes on with it, or tries it again, stays there. Undefined: none; null: the one that runs the list. */
export function workComputer(box: Pick<LaidBox, 'work'>): string | null | undefined {
  const last = [...box.work].reverse().find((w) => w.kind === 'session' && w.state === 'started');
  return last && (last.machine ?? null);
}

/** What a confirmed box waits for. */
export type PlanBlocker = { kind: 'box'; box: LaidBox } | { kind: 'item'; item: LaidItem; box: LaidBox } | { kind: 'decision'; item: LaidItem } | { kind: 'date'; date: string };

/** A day as this computer's clock has it, as a plan writes it. */
export function dayOf(at: number): string {
  const d = new Date(at);
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
}

/** When the next day starts on this computer's clock. */
export function nextDayAt(at: number): number {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
}

/** What a box's items still wait for: the boxes above it, the items they need elsewhere, their dates. */
export function blockersOf(layout: PlanLayout, box: LaidBox, now: number): PlanBlocker[] {
  const track = layout.tracks.find((t) => t.boxes.includes(box))!;
  const out: PlanBlocker[] = track.boxes.slice(0, track.boxes.indexOf(box)).filter((above) => unfinishedAbove(above, box).length > 0).map((above) => ({ kind: 'box', box: above }));
  const items = box.items.filter((i) => !i.checked && i.pick === 'go');
  for (const item of items) for (const need of item.needs) {
    if (need.waived) continue;
    const open = layout.undecided.find((i) => i.key === need.key);
    if (open && !out.some((b) => b.kind === 'decision' && b.item === open)) out.push({ kind: 'decision', item: open });
    for (const other of boxesOf(layout)) {
      const target = other === box ? undefined : other.items.find((i) => i.key === need.key);
      if (target && !target.checked && !out.some((b) => b.kind === 'box' && b.box === other)) out.push({ kind: 'item', item: target, box: other });
    }
  }
  const date = items.flatMap((i) => (i.date && i.date > dayOf(now) ? [i.date] : [])).sort().at(-1);
  return date ? [...out, { kind: 'date', date }] : out;
}

/** The items a box would start with now: confirmed, not done, and not held by a try. */
export const itemsToStart = (box: LaidBox): LaidItem[] => box.items.filter((i) => !i.checked && i.pick === 'go' && !taken(box, i));

/** The first chosen item of a box that a session of its own does. */
export const ownItem = (box: LaidBox): (LaidItem & { own: NonNullable<LaidItem['own']> }) | undefined =>
  box.items.find((i): i is LaidItem & { own: NonNullable<LaidItem['own']> } => wanted(i) && i.own !== undefined);

/** The boxes Kestrel may start now, in the order of the plan. Never one for the user, and never one with work still open. */
export function boxesToStart(layout: PlanLayout, now: number): LaidBox[] {
  // Each track's first boxes before any track's second, so no track is starved while sessions are few.
  const rows = Math.max(0, ...layout.tracks.map((t) => t.boxes.length));
  const inOrder = Array.from({ length: rows }, (_, n) => layout.tracks.flatMap((t) => t.boxes[n] ?? [])).flat();
  return inOrder.filter((box) => box.by !== 'you' && !box.open && !ownItem(box) && itemsToStart(box).length > 0 && blockersOf(layout, box, now).length === 0);
}

export interface BoxStand {
  stand: PlanStand;
  /** Why, in a few words, when the label alone does not say it. */
  note: string | null;
}

/** Why a try is not under way, in a few words; null when its stand says it all. */
export function workNote(work: PlanWork, facts: PlanFacts): string | null {
  const at = workStand(work, facts);
  if (at === 'idle') return work.kind === 'request' ? 'The request came back, and items are still open.' : 'The session finished its turn, and items are still open.';
  if (at === 'needs') return work.asked ?? null;
  if (at !== 'stopped') return work.state === 'starting' ? work.why ?? null : null;
  if (work.why) return work.why;
  const session = work.kind === 'session' ? facts.sessionOf(work.id) : null;
  if (!session) return 'Its session is no longer here.';
  if (session.archived) return 'Its session was archived.';
  return session.status === 'failed' ? 'Its session failed.' : session.status === 'interrupted' ? 'Its session was interrupted.' : 'Its session was stopped.';
}

const CHECKING_NOTE = 'Its session ended its turn with items open. The orchestrator is checking in.';

/** Where a box stands. */
export function boxStand(layout: PlanLayout, box: LaidBox, facts: PlanFacts): BoxStand {
  if (box.items.every((i) => i.checked)) return { stand: 'done', note: null };
  if (box.open) {
    const at = workStand(box.open, facts);
    if (box.checking) return { stand: 'checking', note: CHECKING_NOTE };
    return { stand: at === 'idle' ? 'needs' : at, note: workNote(box.open, facts) ?? (at === 'working' && troubleshoots(box.work, box.open.id) ? 'An agent is troubleshooting what failed.' : null) };
  }
  const own = ownItem(box);
  if (own) return { stand: own.own.stand, note: own.own.session === null ? `A session of its own is being started for #${own.number}.` : `#${own.number} is done by a session of its own.` };
  if (!box.items.some((i) => !i.checked && i.pick === 'go')) return { stand: 'later', note: null };
  const blockers = blockersOf(layout, box, facts.now);
  if (!blockers.length && box.by === 'session' && box.hold) return { stand: 'computer', note: box.hold };
  if (!blockers.length) return { stand: box.by === 'you' ? 'needs' : 'room', note: null };
  const open = blockers.find((b) => b.kind === 'decision');
  if (open) return { stand: 'waiting', note: `Waits for #${open.item.number} ${open.item.text}, which is not in the run.` };
  const halted = blockers.find((b) => 'box' in b && boxHalted(layout, b.box, facts));
  if (halted && 'box' in halted) return { stand: 'waiting', note: `“${halted.box.name}” stopped, so this has not started.` };
  const first = blockers[0]!;
  if (first.kind === 'date') return { stand: 'date', note: null };
  return { stand: 'waiting', note: first.kind === 'item' ? `Waits for #${first.item.number} ${first.item.text}` : null };
}

/** Whether a box stopped, itself or because one it waits for did. */
function boxHalted(layout: PlanLayout, box: LaidBox, facts: PlanFacts, seen: ReadonlySet<string> = new Set()): boolean {
  if (seen.has(box.id)) return false;
  if (box.open) return workStand(box.open, facts) === 'stopped';
  const ahead = new Set([...seen, box.id]);
  return blockersOf(layout, box, facts.now).some((b) => 'box' in b && boxHalted(layout, b.box, facts, ahead));
}

/** Where an item stands, given where its box does. */
export function itemStand(box: LaidBox, item: LaidItem, stand: PlanStand): PlanStand {
  if (item.checked) return 'done';
  if (item.own) return item.own.stand;
  if (item.pick !== 'go' && !box.open?.items.includes(item.key)) return 'later';
  if (!box.open && ownItem(box)) return 'waiting';
  if (stand !== 'working' && stand !== 'checking' && stand !== 'needs') return stand === 'done' ? 'waiting' : stand;
  // One at a time, in order: the first open one of what is under way.
  const under = box.items.filter((i) => !i.checked && (box.open ? box.open.items.includes(i.key) : i.pick === 'go'));
  return under[0] === item ? stand : 'waiting';
}

const TRACK_ORDER: readonly PlanStand[] = ['needs', 'stopped', 'checking', 'working', 'computer', 'room', 'date', 'waiting', 'later', 'done'];

/** Where a track stands: what most needs looking at in it. */
export function trackStand(layout: PlanLayout, track: LaidTrack, facts: PlanFacts): PlanStand {
  const stands = new Set(track.boxes.map((box) => boxStand(layout, box, facts).stand));
  return TRACK_ORDER.find((s) => stands.has(s)) ?? 'later';
}

/** What a followup's list says of its plan where only its card is drawn. */
export function planWords(plan: FollowupPlan): string {
  if (plan.state === 'reviewing') return 'Reviewing the list';
  if (plan.state === 'failed') return 'The review failed';
  if (plan.state === 'cancelled') return 'Review cancelled';
  return isRunning(plan) ? 'Run in progress' : 'Run plan saved';
}
