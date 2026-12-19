// A session marked complete that was started from a followup item: its item is checked off too, asked each time or
// always (Settings → Workflow → Completing a session; shared/completion-prefs.ts). The check is the one write every
// check goes through (checkItem), and a toast says what was checked off, with Undo.
import type { CompletionPrefs } from '@kestrel/server/completion-prefs';
import { ready } from '@kestrel/agent-contract/shared/sourced';
import { appStore, call, putResource } from '../store.ts';
import { toasts } from '../toasts.ts';
import { COMPLETION_PREFS_PATH, changeCompletionPrefs } from '../completionPrefs.ts';
import type { CheckedFollowup } from '@kestrel/agent-contract/shared/pr-workflow';
import { checkItem } from './actions.ts';
import { indexNow, itemsStartedFrom, type Pending } from './started-from.ts';

async function prefsNow(): Promise<CompletionPrefs | null> {
  try {
    const prefs = await call<CompletionPrefs>(COMPLETION_PREFS_PATH);
    putResource(COMPLETION_PREFS_PATH, ready(prefs));
    return prefs;
  } catch {
    return null; // an older server: ask
  }
}

/**
 * Checks (or unchecks) each item where it is now, found by what it started, never by the index it had when asked: the
 * list may have been reordered behind the dialog or before Undo. Resolves with the items the server took.
 */
const setChecked = async (items: readonly Pending[], checked: boolean): Promise<Pending[]> => {
  const done: Pending[] = [];
  for (const item of items) {
    const latest = appStore.get().followups?.rows.find((entry) => entry.id === item.row.id);
    const index = latest ? indexNow(latest, item) : -1;
    if (!latest || index < 0 || latest.items[index]!.checked === checked) continue;
    if (await checkItem({ sessionId: latest.sessionId, turn: latest.turn, id: latest.id }, index, checked, latest.items, item.launchedSessionId)) done.push(item);
  }
  return done;
};

export async function offerFollowupItems(completed: readonly string[]): Promise<void> {
  const pending = itemsStartedFrom(appStore.get().followups?.rows ?? [], completed);
  if (!pending.length) return;
  if ((await prefsNow())?.followupItem !== 'always') {
    // The dialog draws with React, loaded only when it is needed (as askDialog does).
    const { askToCheckItems } = await import('./CompleteItemDialog.tsx');
    const answer = await askToCheckItems(pending.map(({ row, text }) => ({ followup: row.title, text })));
    if (!answer.check) return;
    if (answer.always) await changeCompletionPrefs({ followupItem: 'always' });
  }
  const checked = await setChecked(pending, true);
  if (!checked.length) return;
  const said = checked.length === 1 ? `Checked off “${checked[0]!.text}” in “${checked[0]!.row.title}”` : `Checked off ${checked.length} followup items`;
  toasts.show(said, () => void setChecked(checked, false));
}

export async function undoWorkflowFollowups(items: readonly CheckedFollowup[]): Promise<void> {
  for (const { id, launchKey, launchedSessionId } of items) {
    const row = appStore.get().followups?.rows.find(entry => entry.id === id);
    // By key and session: an item given to a new session since keeps its key, and is not this Undo's to uncheck.
    const index = row?.items.findIndex(item => item.launchKey === launchKey && item.launchedSessionId === launchedSessionId && item.checked) ?? -1;
    if (row && index >= 0) await checkItem(row, index, false, row.items, launchedSessionId);
  }
}
