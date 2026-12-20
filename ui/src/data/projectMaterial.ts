// A project's instructions and files (server: project-material/api.ts), held once in the store by
// route through useResource; every change writes back what the server answered. Remove shows a toast
// whose Undo is the restore route, the same file put back (projectFilesPlan.ts; CLAUDE.md, "A toast says what was done").
// The server says when a project's material changed (`project-material`, here or on another computer of the
// account; issue 92), and every entry of it this window holds is asked again: `putResource` replaces one only when
// the answer really changed. The text is never pushed itself.
import { ready, type Sourced } from '@kestrel/agent-contract/shared/sourced';
import type { InstructionsView } from '@kestrel/agent-contract/shared/project-instructions';
import type { ElsewhereFile, ProjectFile, ProjectFilesView } from '@kestrel/agent-contract/shared/project-files';
import { act, appStore, call, projectMaterialSocket, putResource, sendBytes } from '../store.ts';
import { fetchResource } from './resources.ts';
import { materialPathsOf } from '../projectMaterialPaths.ts';
import { toasts } from '../toasts.ts';
import { removeWithUndo, withoutElsewhere } from '../projectFilesPlan.ts';

const base = (projectId: string) => `/api/projects/${encodeURIComponent(projectId)}`;
export const instructionsPath = (projectId: string) => `${base(projectId)}/instructions`;
export const filesPath = (projectId: string) => `${base(projectId)}/files`;

type FileAnswer = { file: ProjectFile; files: ProjectFilesView };

export const asInstructions = (raw: unknown): Sourced<InstructionsView> => {
  const answer = raw as InstructionsView;
  return ready({ instructions: answer.instructions ?? null, ...(answer.readOnly ? { readOnly: answer.readOnly } : {}), ...(answer.notes?.length ? { notes: answer.notes } : {}) });
};
export const asFiles = (raw: unknown): Sourced<ProjectFilesView> => ready(raw as ProjectFilesView);

/** Ask again every material entry this window holds that the push names. */
export function refreshMaterial(projectId: string | null): void {
  for (const { path, kind } of materialPathsOf(appStore.get().resources.keys(), projectId)) void fetchResource(path, kind === 'instructions' ? asInstructions : asFiles);
}

projectMaterialSocket.register({
  message: (message) => refreshMaterial(typeof message.projectId === 'string' ? message.projectId : null),
  // Reconnected (the server may have restarted, or changed meanwhile): what is held is asked again.
  opened: () => refreshMaterial(null),
});

/** Save the instructions as typed; true when the server kept them. */
export async function saveInstructions(projectId: string, text: string): Promise<boolean> {
  const answer = await act(() => call<{ instructions: InstructionsView['instructions'] }>(instructionsPath(projectId), { method: 'PUT', body: JSON.stringify({ text }) }));
  if (!answer) return false;
  // What is said about the text (a key in it, newer text elsewhere) comes with the push's asking again.
  const held = appStore.get().resources.get(instructionsPath(projectId)) as Sourced<InstructionsView> | undefined;
  putResource(instructionsPath(projectId), ready({ ...(held?.state === 'ready' ? held.value : {}), instructions: answer.instructions }));
  return true;
}

const held = (projectId: string): ProjectFilesView | null => {
  const value = appStore.get().resources.get(filesPath(projectId)) as Sourced<ProjectFilesView> | undefined;
  return value?.state === 'ready' ? value.value : null;
};

/** Add files chosen or dropped, one after another; each refusal is said, and the rest still go. */
export async function addProjectFiles(projectId: string, files: readonly File[]): Promise<void> {
  for (const file of files) {
    // One add id per file: a project held elsewhere adds it once however often it is resent (`project.fileAdd`).
    const query = new URLSearchParams({ name: file.name, addId: crypto.randomUUID() });
    const answer = await act(() => sendBytes<FileAnswer>(`${filesPath(projectId)}?${query}`, file, { 'Content-Type': file.type || 'application/octet-stream' }));
    if (answer) putResource(filesPath(projectId), ready(answer.files));
  }
}

/** Remove a file: gone from the list at once, said in a toast whose Undo puts it back (projectFilesPlan.ts). */
export function removeProjectFile(projectId: string, file: ProjectFile): Promise<void> {
  const route = `${filesPath(projectId)}/${encodeURIComponent(file.id)}`;
  const answered = async (work: () => Promise<FileAnswer>) => (await act(work))?.files ?? null;
  return removeWithUndo(file, {
    held: () => held(projectId),
    put: (view) => putResource(filesPath(projectId), ready(view)),
    remove: () => answered(() => call<FileAnswer>(route, { method: 'DELETE' })),
    restore: () => answered(() => call<FileAnswer>(`${route}/restore`, { method: 'POST' })),
    toast: (message, undo) => toasts.show(message, undo),
  });
}

/**
 * Remove another computer's file of the project: removed on exactly that computer, gone from the list at once, with
 * Undo in the toast, as for one of this computer's own.
 */
export function removeElsewhereFile(projectId: string, file: ElsewhereFile): Promise<void> {
  const route = `${filesPath(projectId)}/elsewhere/${encodeURIComponent(file.on.id)}/${encodeURIComponent(file.id)}`;
  const answered = async (work: () => Promise<FileAnswer>) => (await act(work))?.files ?? null;
  return removeWithUndo(file, {
    held: () => held(projectId),
    put: (view) => putResource(filesPath(projectId), ready(view)),
    without: (view) => withoutElsewhere(view, file),
    remove: () => answered(() => call<FileAnswer>(route, { method: 'DELETE' })),
    restore: () => answered(() => call<FileAnswer>(`${route}/restore`, { method: 'POST' })),
    toast: (message, undo) => toasts.show(message, undo),
  });
}

/** Open a file in this computer's default app for it. */
export const openProjectFile = (projectId: string, fileId: string): Promise<unknown> => act(() => call(`${filesPath(projectId)}/${encodeURIComponent(fileId)}/open`, { method: 'POST' }));

/** Open another computer's file of the project, read from Kestrel Connect first when it is not here yet. */
export const openElsewhereFile = (projectId: string, machineId: string, fileId: string): Promise<unknown> =>
  act(() => call(`${filesPath(projectId)}/elsewhere/${encodeURIComponent(machineId)}/${encodeURIComponent(fileId)}/open`, { method: 'POST' }));
