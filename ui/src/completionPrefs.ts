// Settings → Workflow → Completing a session, as the page holds it (server: shared/completion-prefs.ts): one resource,
// read with useCompletionPrefs and changed with changeCompletionPrefs, by the setting, the followup item dialog and the
// PR workflow card alike. A plain module, so a store action can load it without React.
import type { CompletionPrefs, CompletionPrefsChange } from '@kestrel/server/completion-prefs';
import { ready, type Sourced } from '@kestrel/agent-contract/shared/sourced';
import { useResource } from './data/resources.ts';
import { act, call, putResource } from './store.ts';

export const COMPLETION_PREFS_PATH = '/api/completion-prefs';
const asPrefs = (raw: unknown): Sourced<CompletionPrefs> => ready(raw as CompletionPrefs);

/** Change one field; the held copy becomes what the server stored. */
export async function changeCompletionPrefs(change: CompletionPrefsChange): Promise<void> {
  const prefs = await act(() => call<CompletionPrefs>(COMPLETION_PREFS_PATH, { method: 'PATCH', body: JSON.stringify(change) }));
  if (prefs) putResource(COMPLETION_PREFS_PATH, ready(prefs));
}

export const useCompletionPrefs = () => useResource(COMPLETION_PREFS_PATH, asPrefs).value;
