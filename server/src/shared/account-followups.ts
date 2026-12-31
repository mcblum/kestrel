// The followups, for the whole account (Matt, 2026-12-06: "Followups are account-wide ... There's just always one set
// of things."; design doc, "Followups are the account's"). Pure.
//
// Every followup is a handful of stamped fields in one book (shared/arrangement.ts's `Fields`, merged per field by
// `mergeFields`, the later stamp winning), so two devices checking two items of one list at the same moment both win:
//
//   fh|<id>                       the head: where it came from ({ session, turn, project, replyId, anchors, at }); null deleted
//   f|<id>|list                   { title, items: [{ key, text, depth?, context? }] }: the outline, edited as one value
//                                 One a workflow keeps also has `source` here and on its items: what the last run knew, in the
//                                 same value as the outline, so a merge never pairs one run's outline with another's memory
//   f|<id>|description            what the checklist relates to; absent on older lists
//   f|<id>|archived               true while it is archived
//   f|<id>|run                    the session running it, null for none
//   f|<id>|i|<key>|checked        true while the item is checked
//   f|<id>|i|<key>|lk             the item's launch key (a run's or Start session's)
//   f|<id>|i|<key>|ls             the session started from it
//   f|<id>|i|<key>|done           an agent's completion of it ({ token, title, undone? })
//   f|<id>|i|<key>|ask            { topic?, options }: the item is a question the user answers by choosing one of them
//   f|<id>|i|<key>|pick           { option, rev, label, detail? }: the option the user chose, for that revision of the question.
//                                 Both apart from the outline, so a Kestrel from before decisions that rewrites it loses neither.
//                                 There the item is an ordinary one, so its context in the outline begins with `ASKS_THE_USER`
//   f|<id>|notes:<key>            the user's notes on an item a workflow wrote. Apart from the outline, which every run of the workflow
//                                 writes anew: neither a run nor a Kestrel from before notes that rewrites it takes them
//   f|<id>|plan, f|<id>|p:…       the plan of its run, a field for each part (shared/followup-plan-fields.ts)
//   fr|<id>                       who runs it ({ session, machine }): the account's one record of it, so it goes whenever the
//                                 followup may travel, even when its checklist is too large or trimmed from the record
//                                 or let go of here; no window, phone or agent is sent it
//   fpin                          the pinned followup's id, null for none
//   fw|<id>                       the id of the computer that withdrew it from the account, while it has (it was shared,
//                                 then its project was kept off or its text took a key shape): every other computer drops
//                                 its copy and never sends it on; null once it may travel again
//
//   fx|<id>                       this computer let go of it past `MAX_FOLLOWUPS`: never taken in again from a transcript
//                                 (`bookWithEntries`). Where it came from, for its run's privacy and answers after it
//                                 (`LetGo`); true in a book from before that was kept. Its own, never sent: the account's copies are not deleted by it.
//
// `<id>` is the followup's own id (`followupId(session, turn)` for one offered by a reply, a UUID for one written by
// hand); `<key>` is the item's own key, made once and kept through edits, so a check never lands on another item.
// The book is where every computer keeps its followups, account or not; with an account each computer holds one sealed
// record of it in the list `followups` and merges every computer's (connect/link/followups-sync.ts).
import type { Followup, FollowupDecision, FollowupItemSource, FollowupSource } from '@kestrel/agent-contract/core';
import { BEFORE_THE_ACCOUNT, boundFields, fieldFits, MAX_FIELDS, stampSet, type FieldValue, type Fields, type Stamped } from '@kestrel/agent-contract/sidebar';
import { followupId, storedChoice, storedDecision, UNREADABLE, type FollowupEntry } from '@kestrel/factories';
import { holdsKey } from '@kestrel/agent-contract/projects';
import { planProjects, planProjectsRenamed } from './followup-plan-fields.ts';

/** The list every computer's record is in, before tagging. */
export const FOLLOWUPS_LIST = 'followups';
/** What a computer's record is filed under, before tagging. */
export const followupsLabel = (machineId: string): string => `followups|${machineId}`;

export const PIN_FIELD = 'fpin';
const HEAD = 'fh|';
export const headField = (id: string): string => `${HEAD}${id}`;
const WITHDRAWN = 'fw|';
export const withdrawnField = (id: string): string => `${WITHDRAWN}${id}`;
const LET_GO = 'fx|';
export const letGoField = (id: string): string => `${LET_GO}${id}`;
/** Who runs the list: beside the checklist, not part of it, so what trims checklists never takes it. */
const RUNNER = 'fr|';
export const runnerField = (id: string): string => `${RUNNER}${id}`;
const part = (id: string, name: 'list' | 'description' | 'archived' | 'run'): string => `f|${id}|${name}`;
const itemPart = (id: string, key: string, name: 'checked' | 'lk' | 'ls' | 'done' | 'ask' | 'pick'): string => `f|${id}|i|${key}|${name}`;
/** Named so that a Kestrel from before notes finds the followup it belongs to as well (`followupOfField`), and keeps it home or lets it go with the rest. */
const notesPart = (id: string, key: string): string => `f|${id}|notes:${key}`;
/** Every field of one followup but its head starts with this. */
const partsOf = (id: string): string => `f|${id}|`;

/** What an older Kestrel, which knows no decisions, shows and hands to an agent with a question. Taken off again where it is read. */
export const ASKS_THE_USER = 'This is a question for the user, not work to do. Ask them which option they choose, and do not choose for them.\n';

const KEPT = 'wf~';
/**
 * The id of the followup a factory's workflows keep under `key`: made from the two alone, so every run on every computer
 * names the same one. URL-safe, as a followup's id is a path part of its routes.
 */
export const keptFollowupId = (factory: string, key: string): string => `${KEPT}${factory}~${key}`;
/** The factory whose workflows keep a followup; null for any other followup. */
export const factoryOfFollowup = (id: string): string | null => (id.startsWith(KEPT) ? id.slice(KEPT.length).split('~')[0]! : null);

/** Where a followup came from. `project`: the project of one written by hand (a reply's is its session's). */
export interface FollowupHead {
  session: string | null;
  turn: string;
  project: string | null;
  replyId: string | null;
  anchors?: string[];
  at: number;
}

/** One followup as the book holds it: where it came from, and the checklist. */
export interface BookFollowup {
  id: string;
  head: FollowupHead;
  followup: Followup;
}

const object = (value: unknown): Record<string, unknown> | null => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

function asHead(value: FieldValue | undefined): FollowupHead | null {
  const o = object(value);
  if (!o || typeof o.turn !== 'string' || typeof o.at !== 'number') return null;
  const anchors = Array.isArray(o.anchors) ? o.anchors.filter((a): a is string => typeof a === 'string') : null;
  return { session: text(o.session), turn: o.turn, project: text(o.project), replyId: text(o.replyId), at: o.at, ...(anchors?.length ? { anchors } : {}) };
}

const ITEM_STATES: readonly unknown[] = ['open', 'back', 'done', 'gone'] satisfies FollowupItemSource['state'][];

function asItemSource(value: unknown): FollowupItemSource | null {
  const o = object(value);
  if (!o || typeof o.id !== 'string' || typeof o.at !== 'number' || !ITEM_STATES.includes(o.state)) return null;
  return { id: o.id, state: o.state as FollowupItemSource['state'], at: o.at, ...(o.edited === true ? { edited: true } : {}), ...(typeof o.again === 'string' ? { again: o.again } : {}) };
}

function asSource(value: unknown): FollowupSource | null {
  const o = object(value);
  if (!o || typeof o.title !== 'string') return null;
  const removed = (Array.isArray(o.removed) ? o.removed : []).flatMap((raw: unknown) => {
    const r = object(raw);
    return r && typeof r.id === 'string' ? [{ id: r.id, ...(r.gone === true ? { gone: true } : {}), ...(typeof r.again === 'string' ? { again: r.again } : {}) }] : [];
  });
  return { title: o.title, ...(removed.length ? { removed } : {}) };
}

/** The ids of the followups the book holds (deleted ones not). */
export function followupIds(book: Fields): string[] {
  return Object.keys(book).filter((key) => key.startsWith(HEAD) && book[key]![1] !== null).map((key) => key.slice(HEAD.length));
}

/**
 * Whether an item is checked off. A Kestrel from before questions, which this one hears of only by what it wrote, can
 * check one the user has not answered. Such a check does not count, here or once an answer is given: only one made with
 * or after the answer does (`bookWithChange` sees to that whatever the clocks say), and a workflow's own end of it.
 */
function isChecked(book: Fields, id: string, key: string, asks: { answered: boolean } | null, from: FollowupItemSource | null): boolean {
  const checked = book[itemPart(id, key, 'checked')];
  if (checked?.[1] !== true) return false;
  if (!asks || from?.state === 'done' || from?.state === 'gone') return true;
  return asks.answered && checked[0] >= book[itemPart(id, key, 'pick')]![0];
}

/** Whether an item that is gone was a question when it was deleted, by the clears its deletion left. One that had become ordinary work was not. */
export function wasDeletedAsQuestion(book: Fields, id: string, key: string): boolean {
  const [ask, launch] = [book[itemPart(id, key, 'ask')], book[itemPart(id, key, 'lk')]];
  return ask !== undefined && (ask[1] !== null || launch === undefined || ask[0] >= launch[0]);
}

/** One followup as its fields say it; null when the book has none by that id, or it was deleted. */
export function followupOf(book: Fields, id: string): BookFollowup | null {
  const head = asHead(book[headField(id)]?.[1]);
  const list = object(book[part(id, 'list')]?.[1]);
  if (!head || !list || typeof list.title !== 'string' || !Array.isArray(list.items)) return null;
  const value = <T extends FieldValue>(key: string): T | undefined => (book[key]?.[1] ?? undefined) as T | undefined;
  const items = list.items.flatMap((raw): Followup['items'] => {
    const item = object(raw);
    if (!item || typeof item.key !== 'string' || typeof item.text !== 'string') return [];
    const key = item.key;
    const depth = typeof item.depth === 'number' && item.depth > 0 ? item.depth : undefined;
    const said = text(item.context);
    const ask = value(itemPart(id, key, 'ask'));
    // Without its options (they have not arrived, or a newer Kestrel wrote them) it is still a question, never ordinary work.
    const decision = storedDecision(ask) ?? (ask !== undefined || said?.startsWith(ASKS_THE_USER) ? UNREADABLE : null);
    const choice = decision && storedChoice(value(itemPart(id, key, 'pick')));
    const context = decision && said?.startsWith(ASKS_THE_USER) ? said.slice(ASKS_THE_USER.length) : said;
    const launchKey = text(value(itemPart(id, key, 'lk')));
    const launchedSessionId = text(value(itemPart(id, key, 'ls')));
    const done = object(value(itemPart(id, key, 'done')));
    const agentCompletion = done && typeof done.token === 'string' && typeof done.title === 'string' ? { token: done.token, title: done.title, ...(typeof done.result === 'string' ? { result: done.result } : {}), ...(done.undone === true ? { undone: true } : {}) } : null;
    const from = asItemSource(item.source);
    const notes = text(value(notesPart(id, key)));
    return [{ text: item.text, checked: isChecked(book, id, key, decision ? { answered: Boolean(choice) } : null, from), key, ...(depth ? { depth } : {}), ...(context ? { context } : {}), ...(notes ? { notes } : {}), ...(launchKey ? { launchKey } : {}), ...(launchedSessionId ? { launchedSessionId } : {}), ...(agentCompletion ? { agentCompletion } : {}), ...(from ? { source: from } : {}), ...(decision ? { decision } : {}), ...(choice ? { choice } : {}) }];
  });
  const description = text(value(part(id, 'description')));
  const run = text(value(part(id, 'run')));
  const source = asSource(list.source);
  return { id, head, followup: { ...(source ? { source } : {}), title: list.title, ...(description ? { description } : {}), items, ...(value(part(id, 'archived')) === true ? { followupArchived: true } : {}), ...(run ? { runSessionId: run } : {}) } };
}

/** Who runs a followup's list: the session, and the computer that starts and runs it (its device on the account). */
export interface FollowupRunner {
  session: string;
  machine: string;
}

/** Who runs a followup's list, as the book says it; null when nobody is written down. The checklist itself may be gone from here. */
export function runnerOf(book: Fields, id: string): FollowupRunner | null {
  const value = object(book[runnerField(id)]?.[1]);
  return value && typeof value.session === 'string' && typeof value.machine === 'string' ? { session: value.session, machine: value.machine } : null;
}

export const runnerValue = ({ session, machine }: FollowupRunner): FieldValue => ({ session, machine });

/** The book with who runs a followup's list written down. */
export function bookWithRunner(book: Fields, id: string, runner: FollowupRunner, now: number): Fields {
  const current = runnerOf(book, id);
  return current?.session === runner.session && current.machine === runner.machine ? book : stampSet(book, { [runnerField(id)]: runnerValue(runner) }, now);
}

/** What is kept of a followup this computer let go of: enough to say whether it may leave, and whether its run may be answered. */
export interface LetGo {
  session: string | null;
  project: string | null;
  /** Its text had a key shape. */
  key: boolean;
  archived: boolean;
}

const letGoValue = ({ head, followup }: BookFollowup): FieldValue => ({
  session: head.session, project: head.project, ...(holdsAKey(followup) ? { key: true } : {}), ...(followup.followupArchived ? { archived: true } : {}),
});

/** A followup let go of here, as it was; null when it is still here, never was, or was let go of before this was kept. */
export function letGoOf(book: Fields, id: string): LetGo | null {
  const value = followupOf(book, id) ? null : object(book[letGoField(id)]?.[1]);
  return value ? { session: text(value.session), project: text(value.project), key: value.key === true, archived: value.archived === true } : null;
}

/** Every followup in the book. */
export const followupsOf = (book: Fields): BookFollowup[] => followupIds(book).flatMap((id) => followupOf(book, id) ?? []);

/** The same checklist with a key on every item: an item without one gets the next from `mint`. */
export function withKeys(followup: Followup, mint: (index: number) => string): Followup {
  if (followup.items.every((item) => item.key)) return followup;
  const used = new Set(followup.items.flatMap((item) => (item.key ? [item.key] : [])));
  return { ...followup, items: followup.items.map((item, index) => {
    if (item.key) return item;
    let key = mint(index);
    while (used.has(key)) key = `${key}'`;
    used.add(key);
    return { ...item, key };
  }) };
}

/** The keys of a checklist made before items had keys: its place in the list, the same on every computer. */
export const placeKey = (index: number): string => `n${index}`;

const listValue = (followup: Followup): FieldValue => ({
  title: followup.title,
  items: followup.items.map((item) => ({ key: item.key!, text: item.text, ...(item.depth ? { depth: item.depth } : {}), ...(item.decision ? { context: `${ASKS_THE_USER}${item.context ?? ''}` } : item.context ? { context: item.context } : {}), ...(item.source ? { source: { ...item.source } } : {}) })),
  ...(followup.source ? { source: { title: followup.source.title, ...(followup.source.removed?.length ? { removed: followup.source.removed.map((r) => ({ ...r })) } : {}) } } : {}),
});

const askValue = ({ topic, options }: FollowupDecision): FieldValue => ({ ...(topic ? { topic } : {}), options: options.map((o) => ({ ...o })) });

/** Whether a checklist's outline fits a record, so it can reach the account's other computers. */
export const outlineFits = (id: string, followup: Followup): boolean => fieldFits(part(id, 'list'), [0, listValue(followup)]);

/**
 * Every field of one followup's checklist (not its head) that holds something, as values; every item must have its
 * key. A field at its default (unchecked, no run, not archived) is left out: absent reads as the default, so a list
 * costs a field per thing set on it, and a field that goes back to its default is cleared (`bookWithChange`).
 */
export function fieldsOfFollowup(id: string, followup: Followup): Record<string, FieldValue> {
  const out: Record<string, FieldValue> = {
    [part(id, 'list')]: listValue(followup),
  };
  if (followup.description) out[part(id, 'description')] = followup.description;
  if (followup.followupArchived) out[part(id, 'archived')] = true;
  if (followup.runSessionId) out[part(id, 'run')] = followup.runSessionId;
  for (const item of followup.items) {
    if (item.checked) out[itemPart(id, item.key!, 'checked')] = true;
    if (item.launchKey) out[itemPart(id, item.key!, 'lk')] = item.launchKey;
    if (item.launchedSessionId) out[itemPart(id, item.key!, 'ls')] = item.launchedSessionId;
    if (item.agentCompletion) out[itemPart(id, item.key!, 'done')] = { ...item.agentCompletion };
    if (item.notes) out[notesPart(id, item.key!)] = item.notes;
    if (item.decision) out[itemPart(id, item.key!, 'ask')] = askValue(item.decision);
    if (item.decision && item.choice) out[itemPart(id, item.key!, 'pick')] = { ...item.choice };
  }
  return out;
}

const headValue = (head: FollowupHead): FieldValue => ({ session: head.session, turn: head.turn, project: head.project, replyId: head.replyId, at: head.at, ...(head.anchors?.length ? { anchors: [...head.anchors] } : {}) });

/** The book with a followup's head replaced. */
export const bookWithHead = (book: Fields, id: string, head: FollowupHead, now: number): Fields => stampSet(book, { [headField(id)]: headValue(head) }, now);

/** The values that differ between two sets of fields; a field `before` had that `after` lacks is cleared. */
function changed(before: Readonly<Record<string, FieldValue>>, after: Readonly<Record<string, FieldValue>>): Record<string, FieldValue> {
  const out: Record<string, FieldValue> = {};
  const same = (a: FieldValue | undefined, b: FieldValue | undefined) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  for (const [key, value] of Object.entries(after)) if (!same(before[key], value)) out[key] = value;
  for (const key of Object.keys(before)) if (!(key in after)) out[key] = null;
  return out;
}

/** The book with one followup changed from `before` to `after`, only the fields that differ stamped `now`. */
export function bookWithChange(book: Fields, id: string, before: Followup, after: Followup, now: number): Fields {
  const values = changed(fieldsOfFollowup(id, before), fieldsOfFollowup(id, after));
  // A check of an answered question is never older than its answer, also where another computer's clock is ahead (`isChecked`).
  const answers = after.items.flatMap((item) => (item.choice && values[itemPart(id, item.key!, 'checked')] === true ? [book[itemPart(id, item.key!, 'pick')]?.[0] ?? 0] : []));
  // And an answer is always newer than a check that did not count before it.
  const strays = after.items.flatMap((item) => {
    const stray = book[itemPart(id, item.key!, 'checked')];
    return !item.checked && stray?.[1] === true && values[itemPart(id, item.key!, 'pick')] ? [stray[0] + 1] : [];
  });
  return Object.keys(values).length ? stampSet(book, values, Math.max(now, ...answers, ...strays)) : book;
}

/** The book with a new followup, every field stamped `at` (past what the book had); the item keys must be set. */
export function bookWithNew(book: Fields, id: string, head: FollowupHead, followup: Followup, at: number): Fields {
  return stampSet(book, { [headField(id)]: headValue(head), ...fieldsOfFollowup(id, followup) }, at);
}

/**
 * The book with the followups kept on this computer's transcripts that it does not hold yet: what a computer had before
 * followups were the account's, and what an older copy of Kestrel saved since. Stamped as from before the account, so
 * any change another computer made wins; the items keyed by place, so two copies of one list make the same fields.
 * The same object when there is nothing new.
 */
export function bookWithEntries(book: Fields, entries: readonly FollowupEntry[]): Fields {
  let out = book;
  for (const entry of entries) {
    const id = followupId(entry.sessionId, entry.turn);
    if (book[headField(id)] !== undefined || book[letGoField(id)] !== undefined) continue;
    const { sessionId, turn, anchors, replyId, at, ...followup } = entry;
    out = bookWithNew(out, id, { session: sessionId, turn, project: null, replyId, at, ...(anchors?.length ? { anchors } : {}) }, withKeys(followup, placeKey), BEFORE_THE_ACCOUNT);
  }
  return out;
}

/** The book with these followups' head and checklist gone; with `marks`, their withdrawal marks too (their session is gone); with `runners`, who runs them stays. */
export function bookWithout(book: Fields, ids: ReadonlySet<string>, { marks = false, runners = false } = {}): Fields {
  if (ids.size === 0) return book;
  const prefixes = [...ids].map(partsOf);
  const heads = new Set([...ids].map(headField));
  if (!runners) for (const id of ids) heads.add(runnerField(id));
  if (marks) for (const id of ids) heads.add(withdrawnField(id)).add(letGoField(id));
  const kept = Object.entries(book).filter(([key]) => !heads.has(key) && !prefixes.some((p) => key.startsWith(p)));
  return kept.length === Object.keys(book).length ? book : Object.fromEntries(kept);
}

/** As many followups as the book keeps; past it, those made longest ago are let go of (a head stamped null). */
export const MAX_FOLLOWUPS = 500;

/** The session in a reply's followup id (`followupId`); null for one written by hand. */
function sessionOfId(id: string): string | null {
  try {
    const value: unknown = JSON.parse(id);
    return Array.isArray(value) && typeof value[0] === 'string' ? value[0] : null;
  } catch {
    return null;
  }
}

/**
 * The book as this computer keeps it, after a pass merged the account's into it. The same object when nothing changes.
 *
 * - The followups of sessions that are nowhere go whole, their marks too (`known`: every session this computer has or the
 *   account lists; null before the account's are read, when nothing goes).
 * - Past `MAX_FOLLOWUPS`, the oldest are let go of here: gone from this book, marked `fx|<id>` so a transcript's copy
 *   is never taken in again with the checks made since lost. Nothing of that travels: another computer keeps its copy.
 *   What decides its privacy stays in the mark, since who runs it is still sent.
 * - A followup that stays on this computer for privacy is withdrawn from the account (`fw|<id>` true, stamped `now`); one
 *   that may travel again is no longer; and a followup withdrawn by the computer it stays on is dropped here, its
 *   mark kept, so nothing here shows it or sends it on.
 */
export function bookKept(book: Fields, known: ReadonlySet<string> | null, names: FollowupNames | null = null, now = Date.now()): Fields {
  let out = book;
  if (known) {
    const gone = new Set<string>();
    for (const key of Object.keys(book)) {
      const id = key.startsWith(HEAD) ? key.slice(HEAD.length) : key.startsWith(WITHDRAWN) ? key.slice(WITHDRAWN.length) : key.startsWith(LET_GO) ? key.slice(LET_GO.length) : key.startsWith(RUNNER) ? key.slice(RUNNER.length) : null;
      if (id === null) continue;
      const head = asHead(book[key]![1]);
      const session = key.startsWith(HEAD) && head ? head.session : sessionOfId(id);
      if (session !== null && !known.has(session)) gone.add(id);
    }
    out = bookWithout(out, gone, { marks: true });
  }
  const heads = followupIds(out).flatMap((id) => {
    const head = asHead(out[headField(id)]?.[1]);
    return head ? [{ id, head }] : [];
  });
  if (heads.length > MAX_FOLLOWUPS) {
    // Let go of here only: the copies other computers hold stay theirs, and this computer sends no deletion.
    const over = new Set([...heads].sort((a, b) => b.head.at - a.head.at || a.id.localeCompare(b.id)).slice(MAX_FOLLOWUPS).map(({ id }) => id));
    out = stampSet(bookWithout(out, over, { runners: true }), letGoMarks(out, over), now);
  }
  if (!names) return out;
  const private_ = staying(out, names, false);
  // One let go of here that the account still knows by its run or its withdrawal: withdrawn, or kept so, all the same.
  const planned = planProjects(out);
  for (const id of followupIdsLetGo(out)) if ((runnerOf(out, id) || typeof out[withdrawnField(id)]?.[1] === 'string') && staysPrivate(out, id, names, planned)) private_.add(id);
  const me = names.me;
  if (me === undefined) return out;
  const marks: Record<string, FieldValue> = {};
  for (const id of private_) if (typeof out[withdrawnField(id)]?.[1] !== 'string') marks[withdrawnField(id)] = me;
  const dropped = new Set<string>();
  for (const key of Object.keys(out)) {
    if (!key.startsWith(WITHDRAWN)) continue;
    const id = key.slice(WITHDRAWN.length);
    const by = out[key]![1];
    if (private_.has(id) || typeof by !== 'string') continue;
    // This computer withdrew it and it may travel again: no longer withdrawn. Another did: its copy here goes.
    if (by === me) marks[key] = null;
    else if (out[headField(id)] !== undefined || out[runnerField(id)] !== undefined) dropped.add(id);
  }
  if (dropped.size) out = bookWithout(out, dropped);
  return Object.keys(marks).length ? stampSet(out, marks, now) : out;
}

/** The followup a field belongs to; null for the pin. */
export function followupOfField(key: string): string | null {
  if (key.startsWith(HEAD)) return key.slice(HEAD.length);
  if (!key.startsWith('f|')) return null;
  // `f|<id>|list`, `f|<id>|i|<key>|…`: the id is up to the last `|list`, `|archived`, `|run` or `|i|`.
  const rest = key.slice(2);
  const item = rest.lastIndexOf('|i|');
  if (item >= 0 && /\|(checked|lk|ls|done|ask|pick)$/.test(rest)) return rest.slice(0, item);
  const end = rest.lastIndexOf('|');
  return end >= 0 ? rest.slice(0, end) : null;
}

/** The pinned followup's id, as the book says it. */
export const pinnedOf = (book: Fields): string | null => text(book[PIN_FIELD]?.[1]);

/** The text a followup carries: what is looked through for a key shape before it is sent. */
const textsOf = (followup: Followup): string[] => [followup.title, followup.description ?? '', ...followup.items.flatMap((item) => [item.text, item.context ?? '', item.notes ?? '', item.decision?.topic ?? '', ...(item.decision?.options ?? []).flatMap((o) => [o.id, o.label, o.detail ?? '']), item.choice?.label ?? '', item.choice?.detail ?? ''])];

/** Whether a followup's text holds something with a key shape: such a followup stays on this computer. */
export const holdsAKey = (followup: Followup): boolean => textsOf(followup).some((t) => t && holdsKey(t));

/** Messages as they leave this computer: a checklist whose text has a key shape stays, on the message that offered it as in the book. */
export function withoutKeyedFollowups<M extends { followup?: Followup }>(messages: readonly M[]): M[] {
  return messages.map((message) => {
    if (!message.followup || !holdsAKey(message.followup)) return message;
    const { followup: _stays, ...rest } = message;
    return rest as M;
  });
}

/** How the book's project names travel: this computer's id to the account's name (null: it stays here), and back. */
export interface FollowupNames {
  /** A session of this computer that stays here (a sidebar, or of a project kept off). */
  sessionStays(id: string): boolean;
  /** The name a project travels under; null when it stays here. */
  project(id: string): string | null;
  projectIn(name: string): string;
  /** Whether followups with no session and no project stay here (no project is kept off). */
  noProjectStays: boolean;
  /** Whether a factory stays here: a followup its workflows keep is made of its store, so it stays too. */
  factoryStays?(id: string): boolean;
  /** This computer's id in the account: what it marks a followup it withdraws with. */
  me?: string;
}

/** The followups let go of here and not back since. */
const followupIdsLetGo = (book: Fields): string[] =>
  Object.keys(book).filter((key) => key.startsWith(LET_GO)).map((key) => key.slice(LET_GO.length)).filter((id) => followupOf(book, id) === null);

/** The marks of the followups being let go of, where they differ from what is written. */
function letGoMarks(book: Fields, ids: ReadonlySet<string>): Record<string, FieldValue> {
  const values = Object.fromEntries([...ids].map((id) => {
    const found = followupOf(book, id);
    return [letGoField(id), found ? letGoValue(found) : true];
  }));
  return Object.fromEntries(Object.entries(values).filter(([key, value]) => JSON.stringify(book[key]?.[1]) !== JSON.stringify(value)));
}

/**
 * Whether one followup stays on this computer for privacy: a session that stays here, a project kept off (its plan's too), a key shape.
 * One let go of is judged by what its mark kept; one this computer cannot tell about stays.
 */
export function staysPrivate(book: Fields, id: string, names: FollowupNames, planned: ReadonlyMap<string, ReadonlySet<string>> = planProjects(book)): boolean {
  // Its plan does work in a project that is kept off: the plan names it, so the followup stays with it.
  if ([...(planned.get(id) ?? [])].some((project) => names.project(project) === null)) return true;
  const found = followupOf(book, id);
  const from = found ? { ...found.head, key: holdsAKey(found.followup) } : letGoOf(book, id);
  if (!from) return true;
  const offProject = from.session === null && (from.project === null ? names.noProjectStays : names.project(from.project) === null);
  const factory = factoryOfFollowup(id);
  return (from.session !== null && names.sessionStays(from.session)) || offProject || from.key || (factory !== null && names.factoryStays?.(factory) === true);
}

/**
 * The followups that stay on this computer: for privacy, and with `size`, those with a field too large for a record
 * (`fieldFits`), which go whole rather than arrive elsewhere with a part missing.
 */
function staying(book: Fields, names: FollowupNames, size: boolean): Set<string> {
  const planned = planProjects(book);
  const out = new Set(followupIds(book).filter((id) => followupOf(book, id) !== null && staysPrivate(book, id, names, planned)));
  if (!size) return out;
  for (const [key, stamped] of Object.entries(book)) {
    if (fieldFits(key, stamped)) continue;
    const id = followupOfField(key);
    if (id !== null) out.add(id);
  }
  return out;
}

/** What of the book travels: every followup that may leave, its project renamed to the account's name, within a record's limits. Pure. */
export function travelling(book: Fields, names: FollowupNames): Fields {
  const stays = staying(book, names, true);
  const planned = planProjects(book);
  const renamed: Record<string, FieldValue> = planProjectsRenamed(book, names.project);
  for (const id of followupIds(book)) {
    if (stays.has(id)) continue;
    const head = asHead(book[headField(id)]![1]);
    if (!head || head.project === null) continue;
    const project = names.project(head.project);
    if (project !== head.project) renamed[headField(id)] = headValue({ ...head, project });
  }
  const out: Record<string, Stamped> = {};
  for (const [key, stamped] of Object.entries(book)) {
    if (key.startsWith(LET_GO)) continue;
    // Who runs it goes with a checklist too large to go, or let go of here: another computer may have it from before. It
    // stays with a private one, and where this computer never had the followup and so cannot tell: its runner sends it.
    if (key.startsWith(RUNNER) && staysPrivate(book, key.slice(RUNNER.length), names, planned)) continue;
    const id = followupOfField(key);
    if (id !== null && stays.has(id)) continue;
    if (!fieldFits(key, stamped)) continue;
    out[key] = key in renamed ? [stamped[0], renamed[key]!] : stamped;
  }
  const pin = pinnedOf(book);
  if (pin !== null && stays.has(pin)) delete out[PIN_FIELD];
  return boundFields(wholeWithin(out));
}

/**
 * The most a computer's followups record holds, as JSON in UTF-8, before it is sealed: Kestrel Connect takes 30 MB a
 * record (docs/designs/kestrel-connect.md), and sealing writes base64, a third more.
 */
export const RECORD_BYTES = 16 * 1024 * 1024;

const bytesOf = (key: string, stamped: Stamped): number => Buffer.byteLength(JSON.stringify(key)) + Buffer.byteLength(JSON.stringify(stamped)) + 2;

/**
 * Within a record's limits, by whole followups and never in part: what belongs to no followup first (the withdrawal
 * marks, the pin and who runs each list, so a withdrawal and a run always arrive), then the followups made most recently, while both the count of
 * fields with a value (`MAX_FIELDS`) and the bytes (`RECORD_BYTES`) allow.
 */
function wholeWithin(fields: Record<string, Stamped>, maxBytes = RECORD_BYTES): Fields {
  let bytes = 2;
  let valued = 0;
  const byFollowup = new Map<string, { bytes: number; valued: number }>();
  for (const [key, stamped] of Object.entries(fields)) {
    const id = followupOfField(key);
    const size = bytesOf(key, stamped);
    const counts = stamped[1] !== null ? 1 : 0;
    if (id === null) {
      bytes += size;
      valued += counts;
      continue;
    }
    const sum = byFollowup.get(id) ?? { bytes: 0, valued: 0 };
    byFollowup.set(id, { bytes: sum.bytes + size, valued: sum.valued + counts });
  }
  const newest = [...byFollowup.keys()].map((id) => ({ id, at: asHead(fields[headField(id)]?.[1])?.at ?? 0 })).sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
  const sent = new Set<string>();
  for (const { id } of newest) {
    const sum = byFollowup.get(id)!;
    if (bytes + sum.bytes > maxBytes || valued + sum.valued > MAX_FIELDS) continue;
    bytes += sum.bytes;
    valued += sum.valued;
    sent.add(id);
  }
  if (sent.size === byFollowup.size) return fields;
  return Object.fromEntries(Object.entries(fields).filter(([key]) => {
    const id = followupOfField(key);
    return id === null || sent.has(id);
  }));
}

/** `wholeWithin` with a smaller budget, for tests. */
export const withinBytesForTest = (fields: Fields, maxBytes: number): Fields => wholeWithin({ ...fields }, maxBytes);

/** The account's fields as this computer keeps them: a project named as this computer has it. Pure. */
export function arriving(fields: Fields, names: Pick<FollowupNames, 'projectIn'>): Fields {
  let out: Record<string, readonly [number, FieldValue]> | null = null;
  for (const [key, stamped] of Object.entries(fields)) {
    if (!key.startsWith(HEAD)) continue;
    const head = asHead(stamped[1]);
    if (!head || head.project === null) continue;
    const local = names.projectIn(head.project);
    if (local === head.project) continue;
    out ??= { ...fields };
    out[key] = [stamped[0], headValue({ ...head, project: local })];
  }
  for (const [key, value] of Object.entries(planProjectsRenamed(fields, names.projectIn))) {
    out ??= { ...fields };
    out[key] = [fields[key]![0], value];
  }
  return out ?? fields;
}
