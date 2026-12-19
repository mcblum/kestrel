// What Remove on a project's Files tab does, apart from the store so it can be tested: the file leaves the
// list at once, the server removes it, and a toast says so with Undo, which is the restore route, the same
// file put back. A refusal puts the list back as it was. Not announced: the Undo itself.
import type { ProjectFile, ProjectFilesView } from '@kestrel/agent-contract/shared/project-files';

export interface RemoveSteps {
  /** The list held now, or null when none is held yet. */
  held(): ProjectFilesView | null;
  /** Hold this list. */
  put(view: ProjectFilesView): void;
  /** Ask the server to remove it; its list after, or null when it refused (the refusal is said by the caller's `act`). */
  remove(): Promise<ProjectFilesView | null>;
  /** Ask the server to put it back; its list after, or null when it refused. */
  restore(): Promise<ProjectFilesView | null>;
  /** Show a toast with Undo. */
  toast(message: string, undo: () => Promise<void>): void;
}

/** The list without one file, its total less that file's size. */
export const withoutFile = (view: ProjectFilesView, file: Pick<ProjectFile, 'id' | 'size'>): ProjectFilesView =>
  view.files.some((f) => f.id === file.id) ? { ...view, files: view.files.filter((f) => f.id !== file.id), total: Math.max(0, view.total - file.size) } : view;

export const removedText = (name: string): string => `Removed “${name}” from the project's files`;

export async function removeWithUndo(file: ProjectFile, steps: RemoveSteps): Promise<void> {
  const before = steps.held();
  if (before) steps.put(withoutFile(before, file));
  const after = await steps.remove();
  if (!after) {
    if (before) steps.put(before);
    return;
  }
  steps.put(after);
  steps.toast(removedText(file.name), async () => {
    const back = await steps.restore();
    if (back) steps.put(back);
  });
}
