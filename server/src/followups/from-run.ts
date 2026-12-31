// The followup a workflow keeps up to date (docs/designs/factories.md, "Followup"): a step of a run reports the items that
// hold now, and this lays them into the one followup of that factory and key. Pure but for the ids it mints.
//
// - The followup's id is its factory and key, and an item's key is its record's id, so two runs, on one computer or two,
//   make the same fields and the account's merge (shared/account-followups.ts) leaves one followup.
// - What the user did stands: an item they checked, edited, moved or removed is left so until it comes back, which is when
//   it is reported again after a run that did not have it, or its `again` changed. It is then unchecked (or listed again)
//   and says so.
// - An item no longer reported is checked off, not deleted, and says why. Only the oldest finished ones leave the list,
//   past `FINISHED_KEPT` or when the list would not fit the account's record.
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Refused, type Followup, type FollowupDecision, type FollowupItemSource, type FollowupPlan } from '@kestrel/agent-contract/core';
import { chosenOf, hasSubsteps, isTakenUp, parseDecision, summarized, withRemoved } from '@kestrel/factories';
import { plainText, storeValueText, type StoreRecord, type StoreValue } from '@kestrel/agent-contract/factories';
import { holdsKey } from '@kestrel/agent-contract/projects';
import { BEFORE_THE_ACCOUNT, type Fields } from '@kestrel/agent-contract/sidebar';
import { FOLLOWUP_ITEM_CONTEXT_MAX, FOLLOWUP_ITEM_TEXT_MAX, FOLLOWUP_STEP_ITEMS_MAX } from '@kestrel/agent-contract/workflows';
import { bookWithChange, bookWithHead, bookWithNew, followupOf, keptFollowupId, letGoOf, outlineFits, withdrawnField } from '../shared/account-followups.ts';
import { planOf } from '../shared/followup-plan-fields.ts';

type Item = Followup['items'][number];

export interface ReportedItem {
  id: string;
  text: string;
  context?: string;
  again?: string;
  decision?: FollowupDecision;
}

/** What a followup step asks for. */
export interface KeptFollowup {
  factory: string;
  key: string;
  title: string;
  /** The run's project here; the followup is filed under the one of the run that made it. */
  project: string | null;
  workflow: string;
  items: readonly ReportedItem[];
  /** Whether a project's things stay on this computer (kept off Kestrel Connect). */
  staysHere?(project: string | null): boolean;
  /** Whether a session of the account was archived: what it was started for is nobody's work any more. */
  isArchived?(session: string): boolean;
}

/** As many finished items as a kept followup lists; the ones finished longest ago leave it first. */
export const FINISHED_KEPT = 100;
export const PRIVATE_ELSEWHERE = 'Another computer of your account keeps this followup to itself (its project is kept off Kestrel Connect), so it cannot be updated here. Use another key.';
export const RUN_STAYS_HERE = 'This run’s project is kept off Kestrel Connect and the followup is shared with your other computers, so it was not updated. Use another key for this project.';

const itemKey = (id: string): string => `wf~${id}`;
const words = (value: StoreValue | undefined): string => storeValueText(value, '\n');

/** The items a collection's records are, as plain text; throws naming the record that cannot be one. */
export function reportedItems(collection: string, records: readonly StoreRecord[]): ReportedItem[] {
  if (records.length > FOLLOWUP_STEP_ITEMS_MAX) throw new Refused(`"${collection}" has more than ${FOLLOWUP_STEP_ITEMS_MAX} records, the most a followup takes. Keep only the ones to work through.`);
  return [...records].sort((a, b) => a.madeAt - b.madeAt || (a.id < b.id ? -1 : 1)).map(({ id, fields }) => {
    const refuse = (why: string): never => { throw new Refused(`The record ${collection}/${id} cannot be a followup item: ${why}`); };
    const text = plainText(words(fields.text)).replace(/\s+/g, ' ').trim();
    const context = plainText(words(fields.context)).trim();
    const again = words(fields.again).trim();
    if (!text) refuse('its "text" field is missing or empty.');
    if (text.length > FOLLOWUP_ITEM_TEXT_MAX) refuse(`its text has ${text.length} characters, and at most ${FOLLOWUP_ITEM_TEXT_MAX} fit. Put the rest in "context".`);
    if (context.length > FOLLOWUP_ITEM_CONTEXT_MAX) refuse(`its context has ${context.length} characters, and at most ${FOLLOWUP_ITEM_CONTEXT_MAX} fit.`);
    if (again.length > 200) refuse(`its "again" has ${again.length} characters, and at most 200 fit.`);
    if ([text, context, again].some(holdsKey)) refuse('it looks like it holds a secret (a key or a token).');
    let decision: FollowupDecision | undefined;
    if (fields.decision !== undefined && fields.decision !== null) {
      try {
        decision = parseDecision(fields.decision);
      } catch (error) {
        refuse((error as Error).message);
      }
    }
    return { id, text, ...(context ? { context } : {}), ...(again ? { again } : {}), ...(decision ? { decision } : {}) };
  });
}

/** What a run changed, counted for its history line. */
interface Counts {
  added: number;
  changed: number;
  back: number;
  done: number;
}

/** An item's memory. One saved by a Kestrel from before this step lost it, so its words are taken as the user's. */
const sourceOf = (item: Item, now: number): FollowupItemSource | null =>
  item.source ?? (item.key?.startsWith('wf~') ? { id: item.key.slice(3), state: 'open', at: now, edited: true } : null);

const isFinished = (item: Item): boolean => item.checked && (item.source?.state === 'done' || item.source?.state === 'gone');

/**
 * What a report says an item asks the user, on the item. The choice made stays with it, also of a question that is no longer
 * its own (`chosenOf` tells): a later report may ask the same again. Not on a heading, which only sums up what is under it.
 */
function asking(item: Item, reported: ReportedItem, isHeading: boolean): Item {
  const { decision: _was, ...rest } = item;
  if (reported.decision && !isHeading) return { ...item, decision: reported.decision };
  const { choice: _chosen, ...plain } = rest;
  return plain;
}

/** One item already on the list, as this report leaves it. */
function reviewed(before: Item, { isHeading, isStarted }: { isHeading: boolean; isStarted: boolean }, from: FollowupItemSource, reported: ReportedItem | undefined, now: number, counts: Counts): Item {
  const over = from.state === 'done' || from.state === 'gone';
  const item = reported ? asking(before, reported, isHeading) : before;
  if (!reported) {
    if (over) return item;
    if (item.checked) return { ...item, source: { ...from, state: 'gone', at: now } };
    counts.done++;
    return { ...item, checked: true, source: { ...from, state: 'done', at: now } };
  }
  const { again, text, context } = reported;
  const happenedAgain = again !== undefined && from.again !== undefined && again !== from.again;
  const source = { ...from, ...(again !== undefined ? { again } : {}) };
  // Reported as other work while the user's answer is at work or done: the action they confirmed stands until it happens again.
  if (!reported.decision && !isHeading && !over && !happenedAgain && chosenOf(before, isStarted) && (isStarted || before.checked)) return { ...before, source };
  const { context: _old, ...rest } = item;
  // Only what the user would answer differently: another order of the options, or another topic, is no change to them.
  const asksAnew = !isDeepStrictEqual(optionsOf(before), optionsOf(item));
  // A title the user edited stays theirs; the evidence under it is always the workflow's newest.
  const title = from.edited ? item.text : text;
  const reworded = item.text !== title || item.context !== context;
  if (over || (item.checked && happenedAgain)) {
    counts.back++;
    const { choice: _answered, ...open } = { ...rest, text: title, ...(context ? { context } : {}) };
    return {
      ...open, checked: false, source: { ...source, state: 'back', at: now },
      ...(item.agentCompletion ? { agentCompletion: { ...item.agentCompletion, undone: true } } : {}),
    };
  }
  // Done as ordinary work: what it asks since is no reason to open it again.
  if (before.checked && !before.decision) return { ...before, source };
  if (item.checked || !(reworded || asksAnew)) return { ...item, source };
  counts.changed++;
  if (!reworded) return { ...item, source };
  return { ...rest, text: title, ...(context ? { context } : {}), source };
}

const optionsOf = (item: Item) => [...(item.decision?.options ?? [])].sort((a, b) => (a.id < b.id ? -1 : 1));

/** The list within its limits: the items finished longest ago leave it, remembered, and never one with items under it. */
function within(id: string, followup: Followup): Followup {
  const finished = followup.items
    .filter((item, index) => isFinished(item) && (followup.items[index + 1]?.depth ?? 0) <= (item.depth ?? 0))
    .sort((a, b) => b.source!.at - a.source!.at);
  for (let keep = Math.min(finished.length, FINISHED_KEPT); ; keep = Math.floor(keep / 2)) {
    const drop = new Set(finished.slice(keep));
    const next = drop.size === 0 ? followup : { ...followup, items: followup.items.filter((item) => !drop.has(item)), source: withRemoved(followup.source!, [...drop]) };
    if (outlineFits(id, next)) return next;
    if (keep === 0) throw new Refused(`“${followup.title}” would be too large to share with your other computers. Report fewer or shorter items.`);
  }
}

/** The followup as this report leaves it. */
function updated(current: Followup, asked: KeptFollowup, now: number, counts: Counts, plan: FollowupPlan | null = null): Followup {
  const byId = new Map(asked.items.map((item) => [item.id, item]));
  const listed = new Set<string>();
  const items = current.items.map((item, index) => {
    const from = sourceOf(item, now);
    if (!from) return item;
    listed.add(from.id);
    return reviewed(item, { isHeading: hasSubsteps(current, index), isStarted: isTakenUp(plan, item, now, asked.isArchived) }, from, byId.get(from.id), now, counts);
  });
  const removed = new Map((current.source?.removed ?? []).map((r) => [r.id, r]));
  const added = asked.items.flatMap((reported): Item[] => {
    if (listed.has(reported.id)) return [];
    const was = removed.get(reported.id);
    const { id, text, context, again, decision } = reported;
    if (was && !was.gone && (again === undefined || was.again === undefined || again === was.again)) {
      if (again !== undefined) removed.set(id, { ...was, again });
      return [];
    }
    removed.delete(id);
    if (was) counts.back++;
    else counts.added++;
    return [{
      key: itemKey(id), text, checked: false, ...(context ? { context } : {}), ...(decision ? { decision } : {}), ...(current.runSessionId ? { launchKey: randomUUID() } : {}),
      source: { id, state: was ? 'back' : 'open', at: now, ...(again !== undefined ? { again } : {}) },
    }];
  });
  const left = [...removed.values()].map((r) => (byId.has(r.id) || r.gone ? r : { ...r, gone: true }));
  // A title the user changed stays theirs.
  const renamed = current.source === undefined || current.title !== current.source.title;
  const { followupArchived, ...rest } = current;
  const news = counts.added + counts.back > 0;
  return summarized({
    ...rest, title: renamed ? current.title : asked.title, items: [...items, ...added],
    source: { title: asked.title, ...(left.length ? { removed: left } : {}) },
    // Put away by the user: only something new, or something that came back, brings it out again.
    ...(followupArchived && !news ? { followupArchived } : {}),
  });
}

function lineOf(title: string, made: boolean, { added, changed, back, done }: Counts): string {
  if (made) return `Made the followup “${title}” with ${added} item${added === 1 ? '' : 's'}.`;
  const said = [[added, 'new'], [changed, 'changed'], [back, 'came back'], [done, 'checked off as no longer reported']].flatMap(([n, what]) => (n ? [`${n} ${what}`] : []));
  return `Updated the followup “${title}”: ${said.join(', ') || 'nothing changed'}.`;
}

/** The book with a factory's followup made, or brought up to date; the same object when there is nothing to change. */
export function bookWithKept(book: Fields, asked: KeptFollowup, now: number): { book: Fields; answer: string } {
  const id = keptFollowupId(asked.factory, asked.key);
  const found = followupOf(book, id);
  const counts: Counts = { added: 0, changed: 0, back: 0, done: 0 };
  if (!found) {
    // Withdrawn by the computer that has it: made here, it would be dropped again by the next pass of the sync.
    if (typeof book[withdrawnField(id)]?.[1] === 'string' && !letGoOf(book, id)) throw new Refused(PRIVATE_ELSEWHERE);
    if (asked.items.length === 0) return { book, answer: 'Nothing to list, so no followup was made.' };
    const empty: Followup = { title: asked.title, description: `Kept up to date by the workflow “${asked.workflow}”.`, items: [], source: { title: asked.title } };
    const followup = within(id, updated(empty, asked, now, counts));
    // Stamped as from before the account: a copy another computer already has, with what the user did to it, wins.
    return { book: bookWithNew(book, id, { session: null, turn: id, project: asked.project, replyId: null, at: now }, followup, BEFORE_THE_ACCOUNT), answer: lineOf(asked.title, true, counts) };
  }
  const { head, followup } = found;
  if (asked.project !== head.project && asked.staysHere?.(asked.project) && !asked.staysHere(head.project)) throw new Refused(RUN_STAYS_HERE);
  const next = within(id, updated(followup, asked, now, counts, planOf(book, id)));
  const saved = bookWithChange(book, id, followup, next, now);
  // Something to look at puts it on top again, and keeps it among the ones the book holds on to.
  return { book: counts.added + counts.back > 0 ? bookWithHead(saved, id, { ...head, at: now }, now) : saved, answer: lineOf(next.title, false, counts) };
}
