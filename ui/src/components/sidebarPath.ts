// A chevron in the path that keeps the session in front in sight (a folded section, project or group still shows
// it) opens that row and every container above it, then scrolls the row into view (Matt, 2026-11-29). Folding an
// open row folds only that row, as before. The folds stay this window's (`collapsed`), not the account's.
import { pathStep, type PathKind } from '@kestrel/agent-contract/shared/sidebar';
import { tabActions } from '../tabsStore.ts';

export { pathStep };

/** The path of the containers above a row, as one string (so a memo-ed row's props keep their identity). */
export const pathOf = (...steps: readonly (string | false | null | undefined)[]): string => steps.filter(Boolean).join('|');

/** A row's place in the sidebar, by what its element says of itself (`data-menu-kind`, `data-menu-id`). */
interface RowRef {
  kind: PathKind | 'folder';
  id: string;
}

/** The row's element in its own home: a reference to it under a tag or a workstream is passed over when there is another. */
function rowElement(row: RowRef): HTMLElement | null {
  const kind = row.kind === 'group' ? 'folder' : row.kind;
  const all = [...document.querySelectorAll<HTMLElement>(`.side-scroll [data-menu-kind="${kind}"][data-menu-id="${CSS.escape(row.id)}"]`)];
  return (kind === 'workstream' ? undefined : all.find((el) => !el.closest('.tag-block'))) ?? all[0] ?? null;
}

/** Opens every row on `path` (and the row itself), then brings the row into view once it is drawn. */
export function openPath(row: RowRef, path: readonly string[]): void {
  tabActions.unfoldPath(path);
  // Two frames: one for the store's change to be drawn, one for the layout it made.
  requestAnimationFrame(() => requestAnimationFrame(() => rowElement(row)?.scrollIntoView({ block: 'nearest' })));
}
