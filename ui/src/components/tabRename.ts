// What renaming a tab renames. A tab has no name of its own: it shows the name of what it holds, so its rename is that
// thing's, through the same action as its sidebar row, and every place that shows the name follows. Null for a tab whose
// name is Kestrel's (Overview, Settings, a list) or that is not something yet (a new session).
import type { WorkspaceState } from '@kestrel/agent-contract/core';
import type { Tab } from '@kestrel/agent-contract/sidebar';
import { artifactBaseName } from '@kestrel/artifacts';
import { tabMenuRow } from '@kestrel/navigation';
import { renameInPlace } from '../artifacts/library.ts';
import type { View } from '../route.ts';
import { actions } from '../store.ts';
import { tabActions } from '../tabsStore.ts';

export interface TabName {
  label: string;
  value: string;
  /** A file's name: its extension is not selected. */
  stem?: true;
  save: (name: string) => unknown;
}

/** What the store's `renaming` holds while a tab is renamed: the tab's own, so the row in the sidebar is not edited as well. */
export const tabRenameKey = (tabId: string): string => `tab-name:${tabId}`;

type Names = Pick<WorkspaceState, 'projects' | 'groups' | 'workstreams' | 'archivedWorkstreams'>;

/** `session` and `artifact`: what the tab holds, by the name it has now, when it is one of those. */
export function tabName(tab: Tab, view: View | null, ws: Names | null, held: { session?: { title: string }; artifact?: { id: string; name: string } }): TabName | null {
  const { artifact } = held;
  if (view?.kind === 'artifact') {
    return artifact && !view.rename ? { label: 'File name', value: artifactBaseName(artifact.name), stem: true, save: (name) => renameInPlace(artifact, name) } : null;
  }
  const row = tabMenuRow(tab, view);
  if (!row) return null;
  const { id } = row;
  const named = (label: string, value: string | undefined, save: (name: string) => unknown): TabName | null => (value === undefined ? null : { label, value, save });
  switch (row.kind) {
    case 'session':
      return named('Session name', held.session?.title, (name) => actions.renameSession(id, name));
    case 'project':
      return named('Project name', ws?.projects.find((p) => p.id === id)?.name, (name) => actions.renameProject(id, name));
    case 'folder':
      return named('Group name', ws?.groups.find((g) => g.id === id)?.name, (name) => actions.renameGroup(id, name));
    case 'workstream':
      return named('Workstream name', [...(ws?.workstreams ?? []), ...(ws?.archivedWorkstreams ?? [])].find((w) => w.id === id)?.name, (name) => actions.renameWorkstream(id, name));
    case 'tag':
      return named('Tag name', id, (name) => actions.renameTagEverywhere(id, name).then((done) => done && tabActions.tagRenamed(id, name)));
    default:
      return null;
  }
}
