// The Artifacts library's data and actions (docs/designs/kestrel-artifacts.md, section 10; server: artifacts/library.ts).
// The library is one route held once in the store through useResource; the server says when any artifact changed
// (`artifacts-changed`, here or taken in from another computer) and every artifact route this window holds is asked
// again. Remove and restore are each other's Undo, the same route the other way (CLAUDE.md, "A toast says what was
// done"); a rename shows where it was done and gets no toast. Save a copy opens the version on the server and saves the
// ordinary file: nothing the user sees says how it is kept.
import { ready, type Sourced } from '@kestrel/agent-contract/core';
import {
  artifactBaseName,
  artifactFolders,
  inFolder,
  parentFolder,
  withArtifactRenamed,
  withFolderMade,
  withFolderRemoved,
  withFolderRenamed,
  type ArtifactLibrary,
  type ArtifactRow,
  type MadeArtifactFolder,
} from '@kestrel/artifacts';
import { artifactFolderNameProblem, artifactFolderProblem, artifactNameProblem, type ArtifactShareView } from '@kestrel/agent-contract/artifacts';
import type { ArtifactOwner } from '@kestrel/navigation';
import { act, appStore, call, fetchFile, putResource, reportRefusal, sendBytes } from '../store.ts';
import { askHeldAgain, fetchResource, useResource } from '../data/resources.ts';
import { toasts } from '../toasts.ts';
import { moveFolderChoices } from './folders.ts';

export const LIBRARY_PATH = '/api/artifacts';
export const artifactViewPath = (id: string) => `/api/artifacts/${encodeURIComponent(id)}/view`;
export const artifactBytesPath = (id: string, version: string) => `/api/artifacts/${encodeURIComponent(id)}/versions/${encodeURIComponent(version)}`;

// A new name or folder shows at the click, while the server makes it: each change on its way is laid over whatever the
// server last said, so an answer from before it never puts the old name back for a moment. Refused, it is taken off.
type LibraryChange = (library: ArtifactLibrary) => ArtifactLibrary;
let underway: readonly LibraryChange[] = [];
/** The library as the server last said it, without the changes on their way. */
let answered: ArtifactLibrary | null = null;
const withUnderway = (library: ArtifactLibrary) => underway.reduce((l, change) => change(l), library);

export const asLibrary = (raw: unknown): Sourced<ArtifactLibrary> => {
  const answer = raw && typeof raw === 'object' ? (raw as Partial<ArtifactLibrary>) : null;
  if (!answer || !Array.isArray(answer.artifacts) || !Array.isArray(answer.scopes)) return { state: 'unavailable', reason: 'Kestrel did not say which artifacts there are.' };
  answered = { artifacts: answer.artifacts, scopes: answer.scopes, folders: Array.isArray(answer.folders) ? answer.folders : [] };
  return ready(withUnderway(answered));
};

/** The library, held once: every page and tab that lists artifacts reads this. */
export const useArtifactLibrary = () => useResource(LIBRARY_PATH, asLibrary);

function heldLibrary(): ArtifactLibrary | null {
  const held = appStore.get().resources.get(LIBRARY_PATH) as Sourced<ArtifactLibrary> | undefined;
  return held?.state === 'ready' ? held.value : null;
}

/** The row of one artifact, from the library held (a tab's title, the Rename page). */
export const heldRow = (id: string): ArtifactRow | undefined => heldLibrary()?.artifacts.find((r) => r.id === id);

/** Every artifact route this window holds: the library, a tab's view, a session's artifacts and outputs. */
const isArtifactRoute = (path: string) => path.startsWith('/api/artifacts') || /^\/api\/runs\/[^/]+\/artifacts$/.test(path) || /^\/api\/sessions\/[^/]+\/(artifacts|outputs)/.test(path);

/** Something about the artifacts changed (here, or taken in from the account): ask again for what is held. */
export function artifactsChanged(): void {
  askHeldAgain(isArtifactRoute);
}

/** After an action, the library at once (the push follows for everything else). */
const relist = () => fetchResource(LIBRARY_PATH, asLibrary);

const count = (n: number) => `${n} artifact${n === 1 ? '' : 's'}`;

type Changed = { changed: string[]; refused?: string[] };

async function change(kind: 'remove' | 'restore', ids: readonly string[]): Promise<string[]> {
  if (!ids.length) return [];
  const answer = await act(() => call<Changed>(`/api/artifacts/${kind}`, { method: 'POST', body: JSON.stringify({ ids }) }));
  await relist();
  // Some could not be restored (one purged, a name taken since): said with the reason, while the rest still were.
  if (answer?.refused?.length) toasts.show(answer.refused[0]!);
  return answer?.changed ?? [];
}

/** Remove: out of sight, said in a toast whose Undo restores exactly those. */
export async function removeArtifacts(ids: readonly string[], name?: string): Promise<void> {
  const changed = await change('remove', ids);
  if (changed.length) toasts.show(changed.length === 1 && name ? `Removed ${name}` : `Removed ${count(changed.length)}`, async () => void (await change('restore', changed)));
}

/** Restore: back in the library, said in a toast whose Undo removes exactly those again. */
export async function restoreArtifacts(ids: readonly string[], name?: string): Promise<void> {
  const changed = await change('restore', ids);
  if (changed.length) toasts.show(changed.length === 1 && name ? `Restored ${name}` : `Restored ${count(changed.length)}`, async () => void (await change('remove', changed)));
}

/**
 * When these artifacts move to Removed by themselves (a time, ms since the epoch), or null for never: one or several at
 * once. Said in a toast whose Undo puts back what each had. Answers the refusal in words when none changed, else null.
 */
export async function setExpiry(targets: readonly { id: string; name: string; expires: number | null }[], expires: number | null): Promise<string | null> {
  const ids = targets.map((t) => t.id);
  if (!ids.length) return null;
  let answer: Changed;
  try {
    answer = await call<Changed>('/api/artifacts/expire', { method: 'POST', body: JSON.stringify({ ids, expires }) });
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  await relist();
  const changed = targets.filter((t) => answer.changed.includes(t.id));
  if (answer.refused?.length) toasts.show(answer.refused[0]!);
  if (!changed.length) return null;
  const what = changed.length === 1 ? changed[0]!.name.split('/').pop()! : count(changed.length);
  const undo = async () => {
    // Back to what each had: grouped by that time, one call per group (a time that has passed since stays cleared).
    const groups = new Map<number | null, string[]>();
    for (const t of changed) groups.set(t.expires, [...(groups.get(t.expires) ?? []), t.id]);
    for (const [was, group] of groups) await act(() => call('/api/artifacts/expire', { method: 'POST', body: JSON.stringify({ ids: group, expires: was !== null && was <= Date.now() ? null : was }) }));
    await relist();
  };
  toasts.show(expires === null ? `Cleared the expiration date of ${what}` : `${what} will expire ${new Date(expires).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`, undo);
  return null;
}

/**
 * A change shown at once and then made: `change` is what the library becomes, `send` asks the server, and `undo` puts
 * back what else moved with it when the server refuses (which is said). Answers what the server did, or undefined.
 */
async function shownAtOnce<T>(change: LibraryChange, send: () => Promise<T>, undo?: () => void): Promise<T | undefined> {
  const held = heldLibrary();
  if (!underway.length && held) answered = held;
  const redraw = () => answered && heldLibrary() && putResource(LIBRARY_PATH, ready(withUnderway(answered)));
  const settle = () => (underway = underway.filter((c) => c !== change));
  underway = [...underway, change];
  redraw();
  const answer = await act(send, (reason) => {
    settle();
    undo?.();
    redraw();
    reportRefusal(reason);
  });
  // The first answer may be to a question asked before the change; the second, asked after it, cannot be.
  await relist();
  if (underway.includes(change)) {
    settle();
    await relist();
  }
  return answer;
}

const post = <T>(path: string, body: object) => call<T>(`${LIBRARY_PATH}${path}`, { method: 'POST', body: JSON.stringify(body) });

/** The user's new name, its folder with it; true when the server kept it. */
export async function renameArtifact(id: string, name: string): Promise<boolean> {
  const answer = await shownAtOnce((l) => withArtifactRenamed(l, id, name), () => post<{ name: string }>(`/${encodeURIComponent(id)}/rename`, { name }));
  return !!answer;
}

/** A file's new name typed in its row: it stays in its folder (a `/` typed puts it in one further down). */
export async function renameInPlace(row: Pick<ArtifactRow, 'id' | 'name'>, typed: string): Promise<void> {
  if (typed === artifactBaseName(row.name)) return;
  const name = inFolder(parentFolder(row.name), typed);
  const problem = artifactNameProblem(name);
  if (problem) return reportRefusal(problem);
  await renameArtifact(row.id, name);
}

// Folders (section 21). On an owner's tab a folder is that owner's; on the Artifacts page it is its path, whoever owns
// the files in it, as the page shows it.

/** The key of an owner's scope (`ArtifactScopeChoice.key`), as the library names it. */
export const ownerScope = (library: ArtifactLibrary, owner: ArtifactOwner | undefined) => library.scopes.find((s) => (owner?.kind === 'project' ? s.projectId === owner.id : owner?.kind === 'factory' ? s.factoryId === owner.id : false));

const NOT_READY = 'Kestrel is still reading the artifacts. Try again in a moment.';

/** The owner a folder change is about, as the route takes it; or null when the library does not know that owner (said). */
function reach(owner: ArtifactOwner | undefined): { library: ArtifactLibrary; scope: string | null; body: { owner?: string } } | null {
  const library = heldLibrary();
  const scope = library && ownerScope(library, owner)?.key;
  if (!library || (owner && !scope)) {
    reportRefusal(NOT_READY);
    return null;
  }
  return { library, scope: scope ?? null, body: scope ? { owner: scope } : {} };
}

/** A folder's new name, with everything under it; where the user is and what is unfolded follow. */
export async function renameFolder(path: string, typed: string, owner?: ArtifactOwner): Promise<void> {
  if (typed === artifactBaseName(path)) return;
  const to = inFolder(parentFolder(path), typed);
  const problem = artifactFolderNameProblem(typed) ?? artifactFolderProblem(to);
  if (problem) return reportRefusal(problem);
  const at = reach(owner);
  if (!at) return;
  const change: LibraryChange = (l) => withFolderRenamed(l, path, to, at.scope);
  const after = change(at.library);
  // Another owner's files may still be under the old name; then only this owner's tab moves.
  const gone = !artifactFolders(after.artifacts.filter((r) => r.removedAt === null), after.folders).some((f) => f.path === path);
  const owners = at.library.scopes.flatMap((s): ArtifactOwner[] => (s.projectId ? [{ kind: 'project', id: s.projectId }] : s.factoryId ? [{ kind: 'factory', id: s.factoryId }] : []));
  const undo = moveFolderChoices(path, to, [...(owner ? [owner] : owners), ...(gone ? [undefined] : [])], gone);
  await shownAtOnce(change, () => post('/folders/rename', { path, name: typed, ...at.body }), undo);
}

/** A folder made by hand, which stays with nothing in it. */
export async function makeFolder(folder: MadeArtifactFolder, owner?: ArtifactOwner): Promise<void> {
  const problem = artifactFolderNameProblem(artifactBaseName(folder.path)) ?? artifactFolderProblem(folder.path);
  if (problem) return reportRefusal(problem);
  const at = reach(owner);
  if (at) await shownAtOnce((l) => withFolderMade(l, folder), () => post('/folders', { path: folder.path, scope: folder.scope.key, ...at.body }));
}

/** An empty folder removed, said in a toast whose Undo puts back exactly what went. */
export async function removeFolder(path: string, owner?: ArtifactOwner): Promise<void> {
  const at = reach(owner);
  if (!at) return;
  const answer = await shownAtOnce((l) => withFolderRemoved(l, path, at.scope), () => post<{ removed: number; undo: string }>('/folders/remove', { path, ...at.body }));
  if (!answer?.removed) return;
  toasts.show(`Removed ${artifactBaseName(path)}`, async () => {
    await act(() => post('/folders/restore', { undo: answer.undo }));
    await relist();
  });
}

/**
 * A public link (section 15): made with an end in days (1, 7, 30) or none, or ended. The answer is the link as it now
 * stands; a refusal is said where it was asked (the popover keeps what was there), never as a toast.
 */
export async function shareArtifact(id: string, days: number | null): Promise<ArtifactShareView> {
  const answer = await call<ArtifactShareView>(`/api/artifacts/${encodeURIComponent(id)}/link`, { method: 'POST', body: JSON.stringify({ days }) });
  artifactsChanged();
  return answer;
}

export async function endArtifactLink(id: string): Promise<ArtifactShareView> {
  const answer = await call<ArtifactShareView>(`/api/artifacts/${encodeURIComponent(id)}/link`, { method: 'DELETE' });
  artifactsChanged();
  return answer;
}

/** "May be run": the user's mark (section 8). */
export async function setRunnable(id: string, runnable: boolean): Promise<void> {
  await act(() => call(`/api/artifacts/${encodeURIComponent(id)}/runnable`, { method: 'POST', body: JSON.stringify({ runnable }) }));
  await relist();
}

/** The user's word: this version is the one in use, at once. */
export async function chooseVersion(id: string, version: string): Promise<boolean> {
  const answer = await act(() => call(`/api/artifacts/${encodeURIComponent(id)}/current`, { method: 'POST', body: JSON.stringify({ version }) }));
  await relist();
  return answer !== undefined;
}

/** Hands bytes to the browser as an ordinary download under the artifact's file name. */
export function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name.split('/').pop() || name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Save a copy of each artifact's current version (the library's action), one after another. */
export async function saveCopies(rows: readonly Pick<ArtifactRow, 'id' | 'name' | 'versionId'>[]): Promise<void> {
  for (const row of rows) {
    const blob = await act(() => fetchFile(artifactBytesPath(row.id, row.versionId)));
    if (blob) download(blob, row.name);
  }
}

/** Add the user's file (Add file): current at once. Answers the artifact's id, or null when it was refused (said). */
export async function addArtifact(file: Blob, scope: string, name: string, runnable: boolean): Promise<string | null> {
  const query = new URLSearchParams({ scope, name, ...(runnable ? { runnable: '1' } : {}) });
  const answer = await act(() => sendBytes<{ id: string }>(`${LIBRARY_PATH}?${query}`, file, { 'Content-Type': 'application/octet-stream' }));
  await relist();
  return answer?.id ?? null;
}

// A file dropped on a library goes to the Add file page with it: the page is opened by its route, which cannot carry a
// file, so the drop is handed over here and taken once.
let dropped: File | null = null;
export const handOverDrop = (file: File | null) => (dropped = file);
export function takeDrop(): File | null {
  const file = dropped;
  dropped = null;
  return file;
}
