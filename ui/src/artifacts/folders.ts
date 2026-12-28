// What the Artifacts library remembers per account besides its filters (docs/designs/kestrel-artifacts.md, Additions
// after approval, 2026-12-22): Table or Grid and whether folders are listed (one choice each for every library), where each library is (Home or a folder of
// one owner), and whether its folder rail is shown and how wide. Kept like the listing's other choices, so returning
// from a file, a reload or another tab finds the same place.
import { useMemo } from 'react';
import { asArtifactFolderPlace, isFolderWithin, movedPath, type ArtifactFolderPlace } from '@kestrel/artifacts';
import type { ArtifactOwner } from '@kestrel/navigation';
import { readCardSetting, saveCardSetting, useCardSetting } from '../cardMinimized.ts';

export type ArtifactViewChoice = 'table' | 'grid';

const VIEW_KEY = 'artifact-view';
const HIDE_FOLDERS_KEY = 'artifact-hide-folders';
const RAIL_KEY = 'artifact-folders-rail';
const WIDTH_KEY = 'artifact-folders-width';
const OPEN_KEY = 'artifact-folders-open';
/** How many unfolded folders are remembered; the oldest go first. */
const OPEN_KEPT = 200;
export const FOLDER_RAIL_WIDTH = 204;
export const FOLDER_RAIL_MIN = 160;
export const FOLDER_RAIL_MAX = 320;

/** Which library: the Artifacts page's, or one owner's tab. */
export const libraryKey = (owner?: ArtifactOwner): string => (owner ? `${owner.kind}:${owner.id}` : 'library');

export function useArtifactView(): [ArtifactViewChoice, (next: ArtifactViewChoice) => void] {
  const saved = useCardSetting(VIEW_KEY, 'table');
  return [saved === 'grid' ? 'grid' : 'table', (next) => saveCardSetting(VIEW_KEY, next)];
}

/** Whether the listing leaves out the folders and lists every file under the place instead; the folder list is the way through them. */
export function useHideFolders(): [boolean, (next: boolean) => void] {
  return [useCardSetting(HIDE_FOLDERS_KEY, '') === '1', (next) => saveCardSetting(HIDE_FOLDERS_KEY, next ? '1' : '')];
}

/**
 * Where a library's list is. All's place is kept; Removed has its own, which starts where All is each time Removed is
 * entered (`seedRemovedPlace`), so moving about in Removed never changes where All is.
 */
export function usePlace(owner?: ArtifactOwner, list: 'all' | 'removed' = 'all'): [ArtifactFolderPlace, (next: ArtifactFolderPlace) => void] {
  const key = placeKeyOf(owner, list);
  const saved = useCardSetting(key, '');
  const place = useMemo(() => placeFrom(saved), [saved]);
  return [place, (next) => saveCardSetting(key, next ? JSON.stringify(next) : '')];
}

export function useFolderRail(): { shown: boolean; setShown: (shown: boolean) => void; width: number; setWidth: (px: number | null) => void } {
  const shown = useCardSetting(RAIL_KEY, '1') !== '0';
  const saved = Number(useCardSetting(WIDTH_KEY, ''));
  const width = Number.isFinite(saved) && saved > 0 ? Math.min(FOLDER_RAIL_MAX, Math.max(FOLDER_RAIL_MIN, saved)) : FOLDER_RAIL_WIDTH;
  return {
    shown,
    setShown: (next) => saveCardSetting(RAIL_KEY, next ? '1' : '0'),
    width,
    setWidth: (px) => saveCardSetting(WIDTH_KEY, px === null ? '' : String(Math.round(Math.min(FOLDER_RAIL_MAX, Math.max(FOLDER_RAIL_MIN, px))))),
  };
}

/** Which folders of the rail are unfolded, by path: remembered per account like the app sidebar's folds; folded until opened. */
export function useOpenFolders(): [ReadonlySet<string>, (paths: readonly string[], open: boolean) => void] {
  const saved = useCardSetting(OPEN_KEY, '');
  const paths = useMemo(() => foldsFrom(saved), [saved]);
  const set = useMemo(() => new Set(paths), [paths]);
  return [set, (changed, open) => {
    const rest = paths.filter((p) => !changed.includes(p));
    const next = open ? [...rest, ...changed].slice(-OPEN_KEPT) : rest;
    if (next.length === paths.length && next.every((p, i) => p === paths[i])) return;
    saveCardSetting(OPEN_KEY, next.length ? JSON.stringify(next) : '');
  }];
}

function placeFrom(saved: string): ArtifactFolderPlace {
  try {
    return saved ? asArtifactFolderPlace(JSON.parse(saved)) : null;
  } catch {
    return null;
  }
}

function foldsFrom(saved: string): string[] {
  try {
    const raw: unknown = saved ? JSON.parse(saved) : [];
    return Array.isArray(raw) ? raw.filter((p): p is string => typeof p === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * A folder renamed: the kept places of these libraries and the unfolded folders follow it. `gone`: nothing is left
 * under the old name, so its folds move rather than are copied. Answers what puts them back (the rename was refused),
 * leaving alone any the user changed meanwhile. Removed's place starts from All's each time, so it needs nothing.
 */
export function moveFolderChoices(from: string, to: string, libraries: readonly (ArtifactOwner | undefined)[], gone: boolean): () => void {
  const undos: (() => void)[] = [];
  const save = (key: string, was: string, now: string) => {
    if (was === now) return;
    saveCardSetting(key, now);
    undos.push(() => readCardSetting(key, '') === now && saveCardSetting(key, was));
  };
  for (const owner of libraries) {
    const key = placeKeyOf(owner, 'all');
    const was = readCardSetting(key, '');
    const place = placeFrom(was);
    if (place && isFolderWithin(place.path, from)) save(key, was, JSON.stringify({ path: movedPath(place.path, from, to) }));
  }
  const was = readCardSetting(OPEN_KEY, '');
  const open = foldsFrom(was);
  if (open.some((p) => isFolderWithin(p, from))) {
    const moved = open.map((p) => movedPath(p, from, to));
    save(OPEN_KEY, was, JSON.stringify([...new Set(gone ? moved : [...open, ...moved])].slice(-OPEN_KEPT)));
  }
  return () => undos.forEach((undo) => undo());
}

const placeKeyOf = (owner: ArtifactOwner | undefined, list: 'all' | 'removed') => `artifact-place:${libraryKey(owner)}${list === 'removed' ? ':removed' : ''}`;

/** Start Removed's place where All's is. */
export function seedRemovedPlace(owner: ArtifactOwner | undefined, allPlace: ArtifactFolderPlace): void {
  saveCardSetting(placeKeyOf(owner, 'removed'), allPlace ? JSON.stringify(allPlace) : '');
}
