import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { decisionRev, followupDescription, hasSubsteps, lacksOptions, needsDecision, OPTIONS_MISSING, followupNotes, parseFollowupItems, summarized, type sessionAvailability } from '@kestrel/factories';
import type { Followup } from '@kestrel/agent-contract/core';
import { BadRequest } from '../request-fields.ts';
import { mergedEdit, type EditedDetails } from './merge-edit.ts';
import { Refused } from '@kestrel/agent-contract/core';

export function readChecklist(edit: unknown): Followup {
  if (!edit || typeof edit !== 'object' || !('title' in edit) || typeof edit.title !== 'string'
    || !edit.title.trim() || edit.title.trim().length > 100 || !('items' in edit) || !Array.isArray(edit.items)) {
    throw new BadRequest('Provide a title of 1–100 characters and a checklist.');
  }
  const entries = edit.items;
  try {
    const description = followupDescription('description' in edit ? edit.description : undefined);
    const items = parseFollowupItems(entries.map(entry => ({ text: entry?.text, depth: entry?.depth ?? 0, context: entry?.context })));
    return { title: edit.title.trim(), ...(description ? { description } : {}), items: items.map((entry, i) => {
      const value = entries[i]?.checked;
      if (typeof value !== 'boolean') throw new Error('Expected an item checked state.');
      return { ...entry, checked: value };
    }) };
  } catch (error) {
    throw new BadRequest((error as Error).message);
  }
}

/** What an edit says of each item's details. An editor from before them says nothing, and leaves them as they are. */
function editedDetails(edit: unknown): EditedDetails[] {
  const items = (edit as { items: unknown[] }).items;
  try {
    return items.map((raw) => {
      const { context, notes } = (raw ?? {}) as Record<string, unknown>;
      return { ...(typeof context === 'string' ? { context: context.trim() } : {}), ...(notes !== undefined ? { notes: followupNotes(notes) ?? '' } : {}) };
    });
  } catch (error) {
    throw new BadRequest((error as Error).message);
  }
}

/** An item added on its own: its title, or its title and details. */
function readItem(raw: unknown): Followup['items'][number] {
  const { text, context } = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : { text: raw, context: undefined };
  try {
    return parseFollowupItems([{ text, context }])[0]!;
  } catch (error) {
    throw new BadRequest((error as Error).message);
  }
}

type Availability = ReturnType<typeof sessionAvailability>;

export const ASKED_ANEW = 'This question changed since you saw it. Read it again and choose.';
export const CHOICE_IN_USE = 'The work of this choice has started, so it stays as it is.';
export const CHOOSE_FIRST = 'Choose an option for this question first.';

/** The list with one question answered, or (`option` null) asked again. `rev`: the question as the user saw it. */
function chosen(current: Followup, asked: unknown, availability: Availability): Followup {
  const { key, option, rev } = (asked ?? {}) as Record<string, unknown>;
  if (typeof key !== 'string' || typeof rev !== 'string' || (option !== null && typeof option !== 'string')) throw new BadRequest('Expected an item, its question and an option.');
  const index = current.items.findIndex((entry) => entry.key === key);
  const item = current.items[index];
  if (!item) throw new Refused('That item was removed.');
  if (!item.decision || hasSubsteps(current, index)) throw new Refused('That item asks nothing.');
  if (item.checked || isHeld(item, availability)) throw new Refused(CHOICE_IN_USE);
  if (rev !== decisionRev(item)) throw new Refused(ASKED_ANEW);
  const picked = option === null ? null : item.decision.options.find((o) => o.id === option);
  if (picked === undefined) throw new Refused(ASKED_ANEW);
  const { choice: _was, ...open } = item;
  const answered = picked ? { ...open, choice: { option: picked.id, rev, label: picked.label, ...(picked.detail ? { detail: picked.detail } : {}) } } : open;
  return { ...current, items: current.items.map((entry, i) => (i === index ? answered : entry)) };
}

/** Throws where a question the user has not answered would be checked off or started. `started`: its work is under way, so the answer it was started with stands. */
function checkAnswered(item: Followup['items'][number], started = false): void {
  if (needsDecision(item, started)) throw new Refused(lacksOptions(item) ? OPTIONS_MISSING : CHOOSE_FIRST);
}

/** Whether a session has the item: while one does, its answer cannot be changed (`chosen`), so it must not be asked for either. */
const isHeld = (item: Followup['items'][number], availability: Availability): boolean => item.launchedSessionId !== undefined && availability(item.launchedSessionId) !== 'archived';

/**
 * During a run, a heading summarizes its direct children at every depth.
 */
export function changeChecklist(current: Followup, change: Record<string, unknown>, internal = false, availability: Availability = () => 'live'): Followup {
  return summarized(updateChecklist(current, change, internal, availability));
}

function checkLaunch(holder: string | undefined, expected: unknown, availability: Availability): void {
  if (expected !== undefined && (holder ?? null) !== expected) throw new Refused('That item now belongs to another session.');
  if (holder && availability(holder) !== 'archived') throw new Refused('That item already has an assigned session.');
}

function updateChecklist(current: Followup, { item: place, itemKey, checked, edit, original, outline, followupArchived, itemOrigins, addItem, choose, launchKey, launchedSessionId, expectSession, expectKey, runSessionId, completion, undoCompletion, planLaunch, planDone }: Record<string, unknown>, internal: boolean, availability: Availability): Followup {
  if (internal && typeof runSessionId === 'string') return { ...current, runSessionId,
    items: current.items.map(entry => ({ ...entry, launchKey: entry.launchKey ?? randomUUID() })) };
  // A box of the run's plan was given to a session: all its items are that session's now, over an earlier try's (`tries`),
  // never over a session the user gave one of them to meanwhile.
  if (internal && planLaunch) {
    const { keys, session, tries, exists } = planLaunch as { keys: readonly string[]; session: string; tries: readonly string[]; exists?: boolean };
    const others = current.items.some(({ key, checked: done, launchedSessionId: holder }) => key && keys.includes(key) && !done && holder && holder !== session && !tries.includes(holder) && availability(holder) === 'live');
    if (others) throw new Refused('That item now belongs to another session.');
    // A session an older Kestrel started already is recorded: hiding it would let the item be started twice.
    if (!exists) for (const entry of current.items) if (entry.key && keys.includes(entry.key) && !entry.checked) checkAnswered(entry, true);
    return { ...current, items: current.items.map((entry) => (entry.key && keys.includes(entry.key) && !entry.checked ? { ...entry, launchKey: entry.launchKey ?? randomUUID(), launchedSessionId: session } : entry)) };
  }
  // A factory's request came back done: it says so of all it was asked, with Undo as for a session's. A question nobody
  // answered was never its to do (an older Kestrel may have sent it), so that stays open.
  if (internal && planDone) {
    const { keys, title } = planDone as { keys: readonly string[]; title: string };
    return { ...current, items: current.items.map((entry) => (entry.key && keys.includes(entry.key) && !entry.checked && !needsDecision(entry, true) ? { ...entry, checked: true, agentCompletion: { token: randomUUID(), title } } : entry)) };
  }
  if (internal && (completion || undoCompletion)) {
    if (current.followupArchived && completion) throw new Refused('Restore the followup before completing its items.');
    const report = completion as { key: string; worker: string; title: string; result?: string } | undefined;
    return { ...current, items: current.items.map(entry => {
      if (report && entry.launchKey === report.key && entry.launchedSessionId === report.worker && !entry.checked) {
        checkAnswered(entry, true);
        return { ...entry, checked: true, agentCompletion: { token: randomUUID(), title: report.title, ...(report.result ? { result: report.result } : {}) } };
      }
      if (entry.agentCompletion && entry.agentCompletion.token === undoCompletion && !entry.agentCompletion.undone) {
        return { ...entry, checked: false, agentCompletion: { ...entry.agentCompletion, undone: true } };
      }
      return entry;
    }) };
  }
  if (followupArchived !== undefined) {
    if (typeof followupArchived !== 'boolean') throw new BadRequest('Expected a followup archive state.');
    return { ...current, followupArchived };
  }
  if (launchedSessionId !== undefined) {
    if (typeof launchKey !== 'string' || !launchKey || typeof launchedSessionId !== 'string' || !launchedSessionId) {
      throw new BadRequest('Expected an item key and session ID.');
    }
    const existing = current.items.find(entry => entry.launchKey === launchKey);
    if (!existing) throw new Refused('That item was removed.');
    const holder = existing.launchedSessionId;
    if (holder === launchedSessionId) return current;
    checkLaunch(holder, expectSession, availability);
    // Every item of a run has a key, so naming a session is no proof that the start was let through. Kestrel's own is.
    checkAnswered(existing, internal);
    return { ...current, items: current.items.map(entry => entry.launchKey === launchKey ? { ...entry, launchedSessionId } : entry) };
  }
  if (current.followupArchived) throw new Refused('Restore this followup before editing it.');
  if (choose !== undefined) return chosen(current, choose, availability);
  // Put after what the list ends with in this very write, so items added one after another keep their order.
  if (addItem !== undefined) return { ...current, items: [...current.items, { ...readItem(addItem), ...(current.runSessionId ? { launchKey: randomUUID() } : {}) }] };
  if (edit !== undefined) return mergedEdit(current, { original, edit: readChecklist(edit), editsDescription: edit !== null && typeof edit === 'object' && 'description' in edit, details: editedDetails(edit), itemOrigins }, (item) => isHeld(item, availability));
  // An agent names an item by its key, read in this very write, so a list that shifted never moves its check.
  const item = internal && typeof itemKey === 'string' ? current.items.findIndex((entry) => entry.key === itemKey) : place;
  if (item === -1 && itemKey !== undefined) throw new Refused('That item was removed.');
  if (typeof item !== 'number' || !Number.isInteger(item)) throw new BadRequest('Expected an item index.');
  if (outline !== undefined && !isDeepStrictEqual(outline, current.items.map(entry => [entry.text, entry.depth ?? 0]))) {
    throw new Refused('The checklist changed. Try again on the updated item.');
  }
  if (!current.items[item]) throw new BadRequest('Followup item not found.');
  // Two items may say the same, and the outline is the same with them the other way round: the key tells them apart.
  if (expectKey !== undefined && current.items[item].key !== expectKey) throw new Refused('The checklist changed. Try again on the updated item.');
  if (launchKey !== undefined) {
    checkAnswered(current.items[item]);
    if (typeof launchKey !== 'string' || !launchKey || launchKey.length > 100 || outline === undefined) throw new BadRequest('Expected an item key and checklist outline.');
    if (current.items.some((entry, i) => i !== item && entry.launchKey === launchKey)
      || (current.items[item].launchKey && current.items[item].launchKey !== launchKey)) {
      throw new Refused('The checklist changed. Try again on the updated item.');
    }
    if (expectSession !== undefined) checkLaunch(current.items[item].launchedSessionId, expectSession, availability);
    return { ...current, items: current.items.map((entry, i) => i === item ? { ...entry, launchKey } : entry) };
  }
  if (typeof checked !== 'boolean') throw new BadRequest('Expected a checked state.');
  // A check made for the session an item was started from (completing it, or its Undo) applies only while that session
  // still holds the item: once it was given to a new session, the old one's check must not land on the new one's.
  if (expectSession !== undefined && current.items[item].launchedSessionId !== expectSession) {
    throw new Refused('That item now belongs to another session.');
  }
  if (checked && !current.items[item].checked) checkAnswered(current.items[item], isHeld(current.items[item], availability));
  return { ...current, items: current.items.map((entry, index) => index === item ? { ...entry, checked, ...(entry.agentCompletion && checked !== entry.checked ? { agentCompletion: { ...entry.agentCompletion, undone: true } } : {}) } : entry) };
}
