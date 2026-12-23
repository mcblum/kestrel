import type { WorkspaceState } from '@kestrel/agent-contract/core';
import { toasts } from '../toasts.ts';
import { openView } from '../route.ts';
import { actions, appStore } from '../store.ts';

export const guideName = 'Kestrel Onboarding';

export function guideProject(ws: WorkspaceState | null) {
  if (!ws) return;
  // A second desktop may have retained a live chat after its duplicate examples were removed.
  const all = [...ws.sessions, ...ws.archived.sessions];
  return (all.find(s => s.purpose === 'onboarding') ?? all.find(s => s.purpose === 'onboarding-live'))?.startedIn;
}

/** Help returns to the actual project, including after a rename or archive. */
export async function openGuide() {
  const ws = appStore.get().workspace;
  const id = guideProject(ws);
  if (!id) {
    toasts.show('This workspace has no Kestrel Onboarding project.');
    return;
  }
  if (ws?.archived.projects.some(p => p.id === id) && !(await actions.archive('project', id, false))) return;
  openView({ kind: 'project', id }, true);
}
