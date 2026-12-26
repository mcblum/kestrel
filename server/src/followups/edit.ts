import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { followupDescription, parseFollowupItems, type sessionAvailability } from '@kestrel/factories';
import type { Followup, FollowupSource } from '@kestrel/agent-contract/core';
import { BadRequest } from '../request-fields.ts';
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

/** A checklist as the editor compares it: an item's own key and what a workflow remembers of it (shared/account-followups.ts) are not something it shows. */
function withoutKeys(value: unknown): unknown {
  if (!value || typeof value !== 'object' || !('items' in value) || !Array.isArray(value.items)) return value;
  return { ...value, items: value.items.map((item: unknown) => {
    if (!item || typeof item !== 'object') return item;
    const { key: _key, source: _source, ...rest } = item as Record<string, unknown>;
    return rest;
  }) };
}

type Availability = ReturnType<typeof sessionAvailability>;

/** As many items no longer on a kept list as are remembered; past it, the ones no run reports any more are forgotten first. */
export const REMOVED_MAX = 300;

/** What a workflow remembers of a list, with these items of it taken off: a run does not add them again until they come back. */
export function withRemoved(source: FollowupSource, items: Followup['items']): FollowupSource {
  const gone = items.flatMap(({ source: from }) => (from ? [{ id: from.id, ...(from.state === 'done' || from.state === 'gone' ? { gone: true } : {}), ...(from.again !== undefined ? { again: from.again } : {}) }] : []));
  if (!gone.length) return source;
  const ids = new Set(gone.map((r) => r.id));
  const all = [...(source.removed ?? []).filter((r) => !ids.has(r.id)), ...gone];
  return { ...source, removed: [...all.filter((r) => r.gone), ...all.filter((r) => !r.gone)].slice(-REMOVED_MAX) };
}

/**
 * During a run, a heading summarizes its direct children at every depth.
 */
export function changeChecklist(current: Followup, change: Record<string, unknown>, internal = false, availability: Availability = () => 'live'): Followup {
  return summarized(updateChecklist(current, change, internal, availability));
}

/** The list with every heading's check following its children, while it runs. */
export function summarized(next: Followup): Followup {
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

function updateChecklist(current: Followup, { item, checked, edit, original, outline, followupArchived, itemOrigins, launchKey, launchedSessionId, expectSession, runSessionId, completion, undoCompletion, planLaunch, planDone }: Record<string, unknown>, internal: boolean, availability: Availability): Followup {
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
    const kept = new Set(itemOrigins);
    const source = current.source && withRemoved(current.source, current.items.filter((_, index) => !kept.has(index)));
    return { ...previous, ...updated, ...(source ? { source } : {}), items: updated.items.map((entry, i) => {
      const origin = itemOrigins[i];
      if (origin === null) return current.runSessionId ? { ...entry, launchKey: randomUUID() } : entry;
      if (!Number.isInteger(origin) || !current.items[origin] || used.has(origin)) throw new BadRequest('Invalid item origin.');
      used.add(origin);
      const { text, context, key, launchKey, launchedSessionId, agentCompletion, source: from } = current.items[origin]!;
      return { ...entry, ...(context ? { context } : {}), ...(key ? { key } : {}), ...(from ? { source: entry.text === text ? from : { ...from, edited: true } } : {}), ...(launchKey ? { launchKey } : {}), ...(launchedSessionId ? { launchedSessionId } : {}), ...(agentCompletion ? { agentCompletion: { ...agentCompletion, undone: agentCompletion.undone || entry.checked !== current.items[origin]!.checked } } : {}) };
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
