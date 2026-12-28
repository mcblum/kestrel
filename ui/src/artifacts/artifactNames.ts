// Naming in the Artifacts library (docs/designs/kestrel-artifacts.md, section 21): a folder's or file's name is edited
// where it stands with the app sidebar's own box (SidebarRename.tsx, `actions.startRename`), and a folder's right-click
// menu. A double click on a name renames it. In the folder list the first click acts at once, as the sidebar's does,
// because the row stays where it is; in the listing it would take the row away, so there a click on the name itself
// waits for a second one, and everything else in the row opens at once.
import { useEffect, type KeyboardEvent, type MouseEvent } from 'react';
import type { MenuItem } from '@kestrel/agent-contract/core';
import type { ArtifactOwner } from '@kestrel/navigation';
import { asArtifactFilters, NO_ARTIFACT_FILTERS, type ArtifactFilters } from '@kestrel/artifacts';
import { readCardSetting, saveCardSetting } from '../cardMinimized.ts';
import { openFrom } from '../components/controls/anchor.ts';
import { contextMenu } from '../menuState.ts';
import { actions, appStore } from '../store.ts';
import { isTypedText } from '../typed-text.ts';
import { wantsNewTab } from '../route.ts';
import { removeFolder } from './library.ts';
import { libraryKey } from './folders.ts';

// ---- what is being named (the store's `renaming`) --------------------------------------------------------------------

const NAMING = 'artifact-name:';
export const fileNaming = (id: string) => `${NAMING}file:${id}`;
/** A folder is named in the list (`rail`) or as an entry of the listing: the box is where the user asked for it. */
export const folderNaming = (where: 'rail' | 'listing', path: string) => `${NAMING}${where}:${path}`;
export const newFolderNaming = (owner?: ArtifactOwner) => `${NAMING}new:${libraryKey(owner)}`;

/** Leaving the library: a name left half typed does not come back with it, and a click still waiting opens nothing. */
export function useNamingEnds(): void {
  useEffect(() => () => {
    clearTimeout(waiting);
    if (appStore.get().renaming?.startsWith(NAMING)) actions.startRename(null);
  }, []);
}

// ---- the filters, kept per library -----------------------------------------------------------------------------------

export const filtersKeyOf = (owner?: ArtifactOwner) => `artifact-filters:${libraryKey(owner)}`;
export function filtersFrom(saved: string): ArtifactFilters {
  try {
    return saved ? asArtifactFilters(JSON.parse(saved)) : NO_ARTIFACT_FILTERS;
  } catch {
    return NO_ARTIFACT_FILTERS;
  }
}

/** The order of a library's files, kept per library and per list. */
export const sortKeyOf = (list: 'all' | 'removed', owner?: ArtifactOwner) => `artifact-sort:${libraryKey(owner)}:${list}`;

/** New folder: its name is asked for where it will appear. A search shows no folders, so it ends; the scope stays. */
export function startNewFolder(owner?: ArtifactOwner): void {
  const key = filtersKeyOf(owner);
  const { scope } = filtersFrom(readCardSetting(key, ''));
  saveCardSetting(key, scope ? JSON.stringify({ ...NO_ARTIFACT_FILTERS, scope }) : '');
  actions.startRename(newFolderNaming(owner));
}

// ---- double click on a name in the listing ---------------------------------------------------------------------------

/** How long a click on a name waits for a second one. */
export const SECOND_CLICK_MS = 300;
let waiting: ReturnType<typeof setTimeout> | undefined;

/** A click on a listing entry: `open` it, or `rename` it on a double click of its name (`rename` null: it cannot be). */
export function nameClick(event: MouseEvent<HTMLElement>, open: () => void, rename: (() => void) | null): void {
  clearTimeout(waiting);
  const onName = event.target instanceof Element && event.target.closest('.inbox-title') !== null;
  // A key press has no click count, and a click with a modifier asks for opening.
  if (!rename || !onName || !event.detail || wantsNewTab(event)) return open();
  if (event.detail > 1) return rename();
  waiting = setTimeout(open, SECOND_CLICK_MS);
}

// ---- menus -----------------------------------------------------------------------------------------------------------

export interface EntryMenu {
  items: MenuItem[];
  onPick: (item: MenuItem) => void;
}

/** A folder's menu: Rename, and Remove while nothing is in it. */
export function folderMenu({ path, count, where, owner }: { path: string; count: number; where: 'rail' | 'listing'; owner?: ArtifactOwner }): EntryMenu {
  return {
    items: [{ id: 'rename', label: 'Rename' }, ...(count === 0 ? [{ id: 'remove', label: 'Remove' }] : [])],
    onPick: (item) => {
      if (item.id === 'rename') actions.startRename(folderNaming(where, path));
      else void removeFolder(path, owner);
    },
  };
}

/** What gives an entry its menu: a right-click at the pointer, and from the keyboard Shift+F10 or the menu key; F2 renames. */
export function entryMenu(menu: () => EntryMenu, rename: () => void) {
  return {
    onContextMenu: (event: MouseEvent) => {
      if (isTypedText(event.target)) return;
      event.preventDefault();
      const { items, onPick } = menu();
      contextMenu.open(event.clientX, event.clientY, items, { onPick });
    },
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (isTypedText(event.target)) return;
      if (event.key === 'F2') {
        event.preventDefault();
        rename();
      } else if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
        event.preventDefault();
        const { items, onPick } = menu();
        openFrom(event.target as HTMLElement, items, onPick);
      }
    },
  };
}
