// The user's answer to a question in a saved followup (docs/designs/followup-decisions.md): shown at once, saved as it is
// chosen, and put back as it was with the reason when it is refused. Answers to one question go one at a time, so the last
// one chosen is the one kept.
import { useSyncExternalStore } from 'react';
import type { FollowupChoice } from '@kestrel/agent-contract/core';
import { decisionRev, type FollowupItem, type FollowupRow } from '@kestrel/factories';
import { appStore, applyFollowups, call, messageFor, reportRefusal } from '../store.ts';
import { followupEndpoint } from './actions.ts';

type Where = Pick<FollowupRow, 'id' | 'sessionId' | 'turn'>;

const saving = new Map<string, Promise<unknown>>();
const listeners = new Set<() => void>();
const nameOf = (id: string, key: string) => `${id}\n${key}`;
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));
const tell = () => listeners.forEach((listener) => listener());

/** Whether an answer of this followup is on its way. */
export const useSavingChoice = (id: string | undefined): boolean =>
  useSyncExternalStore(subscribe, () => id !== undefined && [...saving.keys()].some((name) => name.startsWith(nameOf(id, ''))));

/** An answer on its way, by question: the one it shows meanwhile, and the last one known to be saved, which a refusal goes back to. */
const drafts = new Map<string, { saved: FollowupChoice | undefined; shown: FollowupChoice | undefined }>();
const isSame = (a: FollowupChoice | undefined, b: FollowupChoice | undefined): boolean => a?.option === b?.option && a?.rev === b?.rev;

const itemNow = (id: string, key: string): FollowupItem | undefined => appStore.get().followups?.rows.find((r) => r.id === id)?.items.find((i) => i.key === key);

function show(id: string, key: string, choice: FollowupChoice | undefined): void {
  const view = appStore.get().followups;
  if (!view) return;
  applyFollowups({ ...view, rows: view.rows.map((row) => row.id !== id ? row : { ...row, items: row.items.map((item) => {
    if (item.key !== key) return item;
    const { choice: _was, ...open } = item;
    return choice ? { ...open, choice } : open;
  }) }) });
}

/** Answer a question, or (`option` null) leave it open again. True once it is saved. */
export async function chooseOption(where: Where, item: FollowupItem, option: string | null): Promise<boolean> {
  const { key } = item;
  const picked = item.decision?.options.find((o) => o.id === option);
  if (!key || (option !== null && !picked)) return false;
  const rev = decisionRev(item);
  const choice = picked && { option: picked.id, rev, label: picked.label, ...(picked.detail ? { detail: picked.detail } : {}) };
  const name = nameOf(where.id, key);
  const before = itemNow(where.id, key)?.choice;
  const draft = drafts.get(name);
  // What is shown is saved unless an earlier answer put it there and is still on its way.
  drafts.set(name, { saved: draft && isSame(before, draft.shown) ? draft.saved : before, shown: choice });
  show(where.id, key, choice);
  const send = () => call(followupEndpoint(where.sessionId, where.turn), { method: 'PATCH', body: JSON.stringify({ choose: { key, option, rev } }) });
  const sent = (saving.get(name) ?? Promise.resolve()).then(send, send);
  saving.set(name, sent);
  tell();
  try {
    await sent;
    drafts.set(name, { ...drafts.get(name)!, saved: choice });
    return true;
  } catch (error) {
    // Only while this answer is still the one shown: a later one speaks for itself.
    if (saving.get(name) === sent && isSame(itemNow(where.id, key)?.choice, choice)) show(where.id, key, drafts.get(name)!.saved);
    reportRefusal(messageFor(error));
    return false;
  } finally {
    if (saving.get(name) === sent) {
      saving.delete(name);
      drafts.delete(name);
    }
    tell();
  }
}
