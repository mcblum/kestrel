import { isDeepStrictEqual } from 'node:util';
import { parseFollowupItems } from '../shared/followups.ts';
import type { Followup } from '../model.ts';
import { BadRequest } from '../request-fields.ts';
import { Refused } from '../refused.ts';

export function readChecklist(edit: unknown): Followup {
  if (!edit || typeof edit !== 'object' || !('title' in edit) || typeof edit.title !== 'string'
    || !edit.title.trim() || edit.title.trim().length > 100 || !('items' in edit) || !Array.isArray(edit.items)) {
    throw new BadRequest('Provide a title of 1–100 characters and a checklist.');
  }
  const entries = edit.items;
  try {
    const items = parseFollowupItems(entries.map(entry => ({ text: entry?.text, depth: entry?.depth ?? 0 })));
    return { title: edit.title.trim(), items: items.map((entry, i) => {
      const value = entries[i]?.checked;
      if (typeof value !== 'boolean') throw new Error('Expected an item checked state.');
      return { ...entry, checked: value };
    }) };
  } catch (error) {
    throw new BadRequest((error as Error).message);
  }
}

export function changeChecklist(current: Followup, { item, checked, edit, original, outline, followupArchived }: Record<string, unknown>): Followup {
  if (followupArchived !== undefined) {
    if (typeof followupArchived !== 'boolean') throw new BadRequest('Expected a followup archive state.');
    return { ...current, followupArchived };
  }
  if (current.followupArchived) throw new Refused('Restore this followup before editing it.');
  if (edit !== undefined) {
    if (!isDeepStrictEqual(original, { title: current.title, items: current.items })) {
      throw new Refused('This followup changed. Reopen the editor to load the latest version.');
    }
    return readChecklist(edit);
  }
  if (typeof item !== 'number' || !Number.isInteger(item) || typeof checked !== 'boolean') throw new BadRequest('Expected an item index and checked state.');
  if (outline !== undefined && !isDeepStrictEqual(outline, current.items.map(entry => [entry.text, entry.depth ?? 0]))) {
    throw new Refused('The checklist changed. Try again on the updated item.');
  }
  if (!current.items[item]) throw new BadRequest('Followup item not found.');
  return { ...current, items: current.items.map((entry, index) => index === item ? { ...entry, checked } : entry) };
}
