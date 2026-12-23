// The Artifacts library's data and actions (docs/designs/kestrel-artifacts.md, section 10; server: artifacts/library.ts).
// The library is one route held once in the store through useResource; the server says when any artifact changed
// (`artifacts-changed`, here or taken in from another computer) and every artifact route this window holds is asked
// again. Remove and restore are each other's Undo, the same route the other way (CLAUDE.md, "A toast says what was
// done"); a rename shows where it was done and gets no toast. Save a copy opens the version on the server and saves the
// ordinary file: nothing the user sees says how it is kept.
import { ready, type Sourced } from '@kestrel/agent-contract/core';
import type { ArtifactLibrary, ArtifactRow } from '@kestrel/artifacts';
import type { ArtifactShareView } from '@kestrel/agent-contract/artifacts';
import { act, appStore, call, fetchFile, sendBytes } from '../store.ts';
import { askHeldAgain, fetchResource, useResource } from '../data/resources.ts';
import { toasts } from '../toasts.ts';

export const LIBRARY_PATH = '/api/artifacts';
export const artifactViewPath = (id: string) => `/api/artifacts/${encodeURIComponent(id)}/view`;
export const artifactBytesPath = (id: string, version: string) => `/api/artifacts/${encodeURIComponent(id)}/versions/${encodeURIComponent(version)}`;

export const asLibrary = (raw: unknown): Sourced<ArtifactLibrary> => {
  const answer = raw && typeof raw === 'object' ? (raw as Partial<ArtifactLibrary>) : null;
  return answer && Array.isArray(answer.artifacts) && Array.isArray(answer.scopes)
    ? ready({ artifacts: answer.artifacts, scopes: answer.scopes })
    : { state: 'unavailable', reason: 'Kestrel did not say which artifacts there are.' };
};

/** The library, held once: every page and tab that lists artifacts reads this. */
export const useArtifactLibrary = () => useResource(LIBRARY_PATH, asLibrary);

/** The row of one artifact, from the library held (a tab's title, the Rename page). */
export function heldRow(id: string): ArtifactRow | undefined {
  const held = appStore.get().resources.get(LIBRARY_PATH) as Sourced<ArtifactLibrary> | undefined;
  return held?.state === 'ready' ? held.value.artifacts.find((r) => r.id === id) : undefined;
}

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

/** The user's new name; true when the server kept it. */
export async function renameArtifact(id: string, name: string): Promise<boolean> {
  const answer = await act(() => call<{ name: string }>(`/api/artifacts/${encodeURIComponent(id)}/rename`, { method: 'POST', body: JSON.stringify({ name }) }));
  await relist();
  return !!answer;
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
