import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { followupDescription, parseFollowupItems, type sessionAvailability } from '@kestrel/agent-host/shared/followups';
import type { Followup } from '@kestrel/agent-contract/model';
import { BadRequest } from '../request-fields.ts';
import { Refused } from '@kestrel/agent-contract/refused';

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

/** A checklist as the editor compares it: an item's own key (shared/account-followups.ts) is not something it shows. */
function withoutKeys(value: unknown): unknown {
  if (!value || typeof value !== 'object' || !('items' in value) || !Array.isArray(value.items)) return value;
  return { ...value, items: value.items.map((item: unknown) => {
    if (!item || typeof item !== 'object' || !('key' in item)) return item;
    const { key: _key, ...rest } = item as Record<string, unknown>;
    return rest;
  }) };
}

type Availability = ReturnType<typeof sessionAvailability>;

/**
 * During a run, a heading summarizes its direct children at every depth.
 */
export function changeChecklist(current: Followup, change: Record<string, unknown>, internal = false, availability: Availability = () => 'live'): Followup {
  const next = updateChecklist(current, change, internal, availability);
  if (!next.runSessionId) return next;
  const complete = new Map<number, boolean>();
  const items = [...next.items];
  for (let i = items.length - 1; i >= 0; i--) {
    const entry = items[i]!;
    const depth = entry.depth ?? 0;
    const childrenDone = complete.get(depth + 1);
    if (childrenDone !== undefined && entry.checked !== childrenDone) {
      items[i] = { ...entry, checked: childrenDone };
    }
    complete.delete(depth + 1);
    complete.set(depth, (complete.get(depth) ?? true) && items[i]!.checked);
  }
  return { ...next, items };
}

function checkLaunch(holder: string | undefined, expected: unknown, availability: Availability): void {
  if (expected !== undefined && (holder ?? null) !== expected) throw new Refused('That item now belongs to another session.');
  if (holder && availability(holder) !== 'archived') throw new Refused('That item already has an assigned session.');
}

function updateChecklist(current: Followup, { item, checked, edit, original, outline, followupArchived, itemOrigins, launchKey, launchedSessionId, expectSession, runSessionId, completion, undoCompletion }: Record<string, unknown>, internal: boolean, availability: Availability): Followup {
  if (internal && typeof runSessionId === 'string') return { ...current, runSessionId,
    items: current.items.map(entry => ({ ...entry, launchKey: entry.launchKey ?? randomUUID() })) };
  if (internal && (completion || undoCompletion)) {
    if (current.followupArchived && completion) throw new Refused('Restore the followup before completing its items.');
    const report = completion as { key: string; worker: string; title: string } | undefined;
    return { ...current, items: current.items.map(entry => {
      if (report && entry.launchKey === report.key && entry.launchedSessionId === report.worker && !entry.checked) {
        return { ...entry, checked: true, agentCompletion: { token: randomUUID(), title: report.title } };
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
  if (edit !== undefined) {
    const editsDescription = edit !== null && typeof edit === 'object' && 'description' in edit;
    const expected = { title: current.title, items: current.items, ...(editsDescription && current.description ? { description: current.description } : {}) };
    if (!isDeepStrictEqual(withoutKeys(original), withoutKeys(expected))) {
      throw new Refused('This followup changed. Reopen the editor to load the latest version.');
    }
    const updated = readChecklist(edit);
    if (!editsDescription && current.description) updated.description = current.description;
    if (!Array.isArray(itemOrigins)) {
      if (current.items.some(entry => entry.launchKey || entry.context)) throw new Refused('Reopen the editor to preserve item details.');
      return updated;
    }
    if (itemOrigins.length !== updated.items.length) throw new BadRequest('Expected an origin for each edited item.');
    const used = new Set<number>();
    const { description: _previousDescription, ...previous } = current;
    return { ...previous, ...updated, items: updated.items.map((entry, i) => {
      const origin = itemOrigins[i];
      if (origin === null) return current.runSessionId ? { ...entry, launchKey: randomUUID() } : entry;
      if (!Number.isInteger(origin) || !current.items[origin] || used.has(origin)) throw new BadRequest('Invalid item origin.');
      used.add(origin);
      const { context, key, launchKey, launchedSessionId, agentCompletion } = current.items[origin]!;
      return { ...entry, ...(context ? { context } : {}), ...(key ? { key } : {}), ...(launchKey ? { launchKey } : {}), ...(launchedSessionId ? { launchedSessionId } : {}), ...(agentCompletion ? { agentCompletion: { ...agentCompletion, undone: agentCompletion.undone || entry.checked !== current.items[origin]!.checked } } : {}) };
    }) };
  }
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
