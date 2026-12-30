import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { followupDescription, parseFollowupItems, summarized, type sessionAvailability } from '@kestrel/factories';
import type { Followup } from '@kestrel/agent-contract/core';
import { BadRequest } from '../request-fields.ts';
import { mergedEdit } from './merge-edit.ts';
import { Refused } from '@kestrel/agent-contract/core';

export function readChecklist(edit: unknown): Followup {
  if (!edit || typeof edit !== 'object' || !('title' in edit) || typeof edit.title !== 'string'
    || !edit.title.trim() || edit.title.trim().length > 100 || !('items' in edit) || !Array.isArray(edit.items)) {
    throw new BadRequest('Provide a title of 1–100 characters and a checklist.');
  }
  const entries = edit.items;
  try {
    const description = followupDescription('description' in edit ? edit.description : undefined);
    const items = parseFollowupItems(entries.map(entry => ({ text: entry?.text, depth: entry?.depth ?? 0 })));
    return { title: edit.title.trim(), ...(description ? { description } : {}), items: items.map((entry, i) => {
      const value = entries[i]?.checked;
      if (typeof value !== 'boolean') throw new Error('Expected an item checked state.');
      return { ...entry, checked: value };
    }) };
  } catch (error) {
    throw new BadRequest((error as Error).message);
  }
}

function readItem(text: unknown): Followup['items'][number] {
  try {
    return parseFollowupItems([{ text }])[0]!;
  } catch (error) {
    throw new BadRequest((error as Error).message);
  }
}

type Availability = ReturnType<typeof sessionAvailability>;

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

function updateChecklist(current: Followup, { item: place, itemKey, checked, edit, original, outline, followupArchived, itemOrigins, addItem, launchKey, launchedSessionId, expectSession, runSessionId, completion, undoCompletion, planLaunch, planDone }: Record<string, unknown>, internal: boolean, availability: Availability): Followup {
  if (internal && typeof runSessionId === 'string') return { ...current, runSessionId,
    items: current.items.map(entry => ({ ...entry, launchKey: entry.launchKey ?? randomUUID() })) };
  // A box of the run's plan was given to a session: all its items are that session's now, over an earlier try's (`tries`),
  // never over a session the user gave one of them to meanwhile.
  if (internal && planLaunch) {
    const { keys, session, tries } = planLaunch as { keys: readonly string[]; session: string; tries: readonly string[] };
    const others = current.items.some(({ key, checked: done, launchedSessionId: holder }) => key && keys.includes(key) && !done && holder && holder !== session && !tries.includes(holder) && availability(holder) === 'live');
    if (others) throw new Refused('That item now belongs to another session.');
    return { ...current, items: current.items.map((entry) => (entry.key && keys.includes(entry.key) && !entry.checked ? { ...entry, launchKey: entry.launchKey ?? randomUUID(), launchedSessionId: session } : entry)) };
  }
  // A factory's request came back done: it says so of all it was asked, with Undo as for a session's.
  if (internal && planDone) {
    const { keys, title } = planDone as { keys: readonly string[]; title: string };
    return { ...current, items: current.items.map((entry) => (entry.key && keys.includes(entry.key) && !entry.checked ? { ...entry, checked: true, agentCompletion: { token: randomUUID(), title } } : entry)) };
  }
  if (internal && (completion || undoCompletion)) {
    if (current.followupArchived && completion) throw new Refused('Restore the followup before completing its items.');
    const report = completion as { key: string; worker: string; title: string; result?: string } | undefined;
    return { ...current, items: current.items.map(entry => {
      if (report && entry.launchKey === report.key && entry.launchedSessionId === report.worker && !entry.checked) {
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
    return { ...current, items: current.items.map(entry => entry.launchKey === launchKey ? { ...entry, launchedSessionId } : entry) };
  }
  if (current.followupArchived) throw new Refused('Restore this followup before editing it.');
  // Put after what the list ends with in this very write, so items added one after another keep their order.
  if (addItem !== undefined) return { ...current, items: [...current.items, { ...readItem(addItem), ...(current.runSessionId ? { launchKey: randomUUID() } : {}) }] };
  if (edit !== undefined) return mergedEdit(current, { original, edit: readChecklist(edit), editsDescription: edit !== null && typeof edit === 'object' && 'description' in edit, itemOrigins });
  // An agent names an item by its key, read in this very write, so a list that shifted never moves its check.
  const item = internal && typeof itemKey === 'string' ? current.items.findIndex((entry) => entry.key === itemKey) : place;
  if (item === -1 && itemKey !== undefined) throw new Refused('That item was removed.');
  if (typeof item !== 'number' || !Number.isInteger(item)) throw new BadRequest('Expected an item index.');
  if (outline !== undefined && !isDeepStrictEqual(outline, current.items.map(entry => [entry.text, entry.depth ?? 0]))) {
    throw new Refused('The checklist changed. Try again on the updated item.');
  }
  if (!current.items[item]) throw new BadRequest('Followup item not found.');
  if (launchKey !== undefined) {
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
  return { ...current, items: current.items.map((entry, index) => index === item ? { ...entry, checked, ...(entry.agentCompletion && checked !== entry.checked ? { agentCompletion: { ...entry.agentCompletion, undone: true } } : {}) } : entry) };
}
