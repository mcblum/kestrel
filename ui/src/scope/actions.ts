// What the user does to a Scope of Work from its column or the workstream page: each the one route
// (server/src/scope-of-work/routes.ts), the new view taken from the answer or the push, a refusal said in the toast
// stack. Removing says what it did in a toast whose Undo restores the same parts by the same route the other way.
import { OUT_OF_SCOPE_CHANGED, type ScopesView } from '@kestrel/agent-contract/shared/scope-of-work';
import { applyScopes, call, messageFor, reportRefusal } from '../store.ts';
import { toasts } from '../toasts.ts';

const route = (sessionId: string, action: string) => `/api/scopes/${encodeURIComponent(sessionId)}/${action}`;

async function reload(): Promise<void> {
  applyScopes(await call<ScopesView>('/api/scopes'));
}

/** Moves a queued part by `by` places (negative earlier), as far as a drop or one arrow key asks. The order shows where it was done; no toast. Whether it moved. */
export async function moveQueued(sessionId: string, part: string, by: number): Promise<boolean> {
  try {
    applyScopes(await call<ScopesView>(route(sessionId, 'move'), { method: 'POST', body: JSON.stringify({ part, by }) }));
    return true;
  } catch (error) {
    reportRefusal(messageFor(error));
    return false;
  }
}

export async function restoreQueued(sessionId: string, parts: readonly string[]): Promise<void> {
  try {
    await call(route(sessionId, 'restore'), { method: 'POST', body: JSON.stringify({ parts }) });
    await reload();
  } catch (error) {
    reportRefusal(messageFor(error));
  }
}

/** The words of a removal's toast: the one part's title, or how many. */
export const removedText = (titles: readonly string[]): string =>
  titles.length === 1 ? `“${titles[0]}” removed from the queue` : `${titles.length} parts removed from the queue`;

export async function removeQueued(sessionId: string, parts: readonly { id: string; title: string }[]): Promise<void> {
  if (parts.length === 0) return;
  try {
    const { removed } = await call<{ removed: string[] }>(route(sessionId, 'remove'), { method: 'POST', body: JSON.stringify({ parts: parts.map((p) => p.id) }) });
    await reload();
    if (removed.length === 0) return;
    const titles = parts.filter((p) => removed.includes(p.id)).map((p) => p.title);
    toasts.show(removedText(titles), () => void restoreQueued(sessionId, removed));
  } catch (error) {
    reportRefusal(messageFor(error));
  }
}

/** How a Save of the out-of-scope lines went: saved, refused because they changed elsewhere (with them as they are now), or failed. */
export type OutOfScopeSave = { saved: true } | { changed: readonly string[] } | { failed: true };

/**
 * The out-of-scope lines as typed, one a line (blank lines are dropped by the book), made from `from`, the lines as they
 * were when Edit was clicked: when they changed elsewhere since, nothing is saved and the lines as they are now come back.
 */
export async function saveOutOfScope(sessionId: string, lines: readonly string[], from: readonly string[]): Promise<OutOfScopeSave> {
  try {
    await call(route(sessionId, 'out-of-scope'), { method: 'PUT', body: JSON.stringify({ lines, from }) });
    await reload();
    return { saved: true };
  } catch (error) {
    const message = messageFor(error);
    reportRefusal(message);
    if (message !== OUT_OF_SCOPE_CHANGED) return { failed: true };
    const view = await call<ScopesView>('/api/scopes').catch(() => null);
    if (view) applyScopes(view);
    return { changed: view?.scopes.find((scope) => scope.sessionId === sessionId)?.outOfScope ?? from };
  }
}
