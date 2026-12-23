// The Artifacts library (docs/designs/kestrel-artifacts.md, section 10 and Additions after approval, 2026-12-22; the
// library, folders, grid, scope and expire drawings in design/artifacts/): one Listing with the Code reviews controls,
// in Table or Grid. Search and filters for scope, kind and who made it, kept per account and per list; multiselect with
// Save a copy as the action and Expiration date and Remove in its menu (Restore under Removed). The folders are the `/`
// prefixes of names, one tree: at the root its top folders come first as entries, then the files in no folder; in a
// folder, `..`, its subfolders, then its files. Removed is the same view over removed files. A folder entry only opens the folder: no checkbox, no menu, never selected. Searching or
// filtering lists every matching file under the place with its folder. A file shows the last part of its name, on one
// line, the whole in its title. The Artifacts page and a project's or factory's Artifacts tab are this one listing, the
// latter with the owner fixed.
import { memo, useEffect, useMemo, useState, type DragEvent, type MouseEvent, type ReactNode } from 'react';
import { CornerLeftUp, Folder, LayoutGrid, List } from 'lucide-react';
import {
  artifactBaseName,
  artifactFolderOf,
  asArtifactFilters,
  childFolders,
  expiryLine,
  filterChoices,
  isDirectlyIn,
  isFilteringArtifacts,
  isWithin,
  keptForLine,
  libraryRows,
  nearestPlace,
  NO_ARTIFACT_FILTERS,
  type ArtifactFilters,
  type ArtifactFolder,
  type ArtifactFolderPlace,
  type ArtifactRow,
} from '@kestrel/artifacts';
import { artifactSize } from '@kestrel/agent-contract/artifacts';
import type { ArtifactOwner } from '@kestrel/navigation';
import { agoText, dayLabel } from '@kestrel/agent-contract/core';
import { Listing } from '../components/Listing.tsx';
import { ListingActionButton } from '../components/ListingActionButton.tsx';
import { ListingCheckbox, ListingControls, rangeClick, rowClick, useListingSelection } from '../components/ListingSelection.tsx';
import { InboxPick, InboxRowMenu, InboxSearch } from '../components/InboxList.tsx';
import { openFrom } from '../components/controls/anchor.ts';
import { saveCardSetting, useCardSetting } from '../cardMinimized.ts';
import { openView } from '../route.ts';
import { activeTab, tabActions, tabsView } from '../tabsStore.ts';
import { useMinuteNow } from '../useNow.ts';
import { handOverDrop, removeArtifacts, restoreArtifacts, saveCopies, setRunnable, useArtifactLibrary } from './library.ts';
import { LIBRARY_SOURCE, readAt } from './tabChoice.ts';
import { ArtifactFolders, placeKey } from './ArtifactFolders.tsx';
import { ArtifactThumb } from './ArtifactThumb.tsx';
import { openExpiry } from './ArtifactExpiry.tsx';
import { libraryKey, seedRemovedPlace, useArtifactView, usePlace, type ArtifactViewChoice } from './folders.ts';
import '../styles/artifacts-library.css';

/** When, as the library says it: "12 minutes ago" within the day, then "Yesterday" or the date. */
const whenLine = (at: number, now: number) => (now - at < 20 * 3_600_000 ? agoText(at, now) : dayLabel(at, now));

/** Opens an artifact in a tab of the top strip: a tab of its own, or the one already showing it. */
export function openArtifact(id: string, opts: { changesTo?: string } = {}): void {
  // A version that waits opens on Changes against the version in use (the review drawing).
  if (opts.changesTo) readAt(LIBRARY_SOURCE, id, opts.changesTo, true);
  const path = `#/artifact/${encodeURIComponent(id)}`;
  const shown = tabsView().state.tabs.some((t) => t.kind === 'page' && t.path === path);
  tabActions.open({ kind: 'page', path }, !shown);
}

/** A row opens the version it names, the current one, or a waiting one on Changes against the version in use. */
function openRow(row: ArtifactRow): void {
  if (row.awaiting) readAt(LIBRARY_SOURCE, row.id, row.awaiting.id, true);
  else readAt(LIBRARY_SOURCE, row.id, '', false);
  openArtifact(row.id);
}

/** Rename, in place of the page it was asked from, which it goes back to (`renameReturn`). */
export function openRename(id: string): void {
  const tab = activeTab(tabsView());
  if (tab?.kind === 'page') renameReturns.set(id, tab.path);
  openView({ kind: 'artifact', id, rename: true });
}

/** Where a Rename page goes back to, by artifact: the page it was opened from, while this window remembers it. */
const renameReturns = new Map<string, string>();
export const renameReturn = (id: string): string | undefined => renameReturns.get(id);

/** The row's … menu: Save a copy, Rename, Expiration date, May be run (a factory's), Remove; under Removed, Restore. */
export function artifactMenu(event: MouseEvent<HTMLElement>, row: ArtifactRow, after?: { removed?: () => void; rename?: (newTab: boolean) => void }): void {
  const removed = row.removedAt !== null;
  const items = removed
    ? [{ id: 'restore', label: 'Restore' }]
    : [
        { id: 'copy', label: 'Save a copy' },
        { id: 'rename', label: 'Rename' },
        { id: 'expire', label: row.expires === null ? 'Expiration date…' : 'Change expiration date…' },
        ...(row.scope.kind === 'factory' ? [{ id: 'run', label: 'May be run', checked: row.runnable }] : []),
        { id: 'remove', label: 'Remove' },
      ];
  openFrom(event.currentTarget, items, (item) => {
    if (item.id === 'restore') void restoreArtifacts([row.id], row.name);
    else if (item.id === 'copy') void saveCopies([row]);
    else if (item.id === 'rename') (after?.rename ?? (() => openRename(row.id)))(false);
    else if (item.id === 'expire') openExpiry([row]);
    else if (item.id === 'run') void setRunnable(row.id, !row.runnable);
    else if (item.id === 'remove') void removeArtifacts([row.id], row.name).then(after?.removed);
  });
}

/** The line under a name when an expiry is chosen: quiet, and bold with the time once it is close. */
function ExpiryLine({ at, now }: { at: number; now: number }) {
  const line = expiryLine(at, now);
  return <span className={line.soon ? 'art-expiry soon' : 'art-expiry'} title={new Date(at).toLocaleString()}>{line.text}</span>;
}

const ArtifactLine = memo(function ArtifactLine({ row, checked, toggle, now, showFolder, showOwner }: { row: ArtifactRow; checked: boolean; toggle: (key: string, checked: boolean, range: boolean) => void; now: number; showFolder: boolean; showOwner: boolean }) {
  const removed = row.removedAt !== null;
  const folder = artifactFolderOf(row.name);
  return (
    <li className={`inbox-row art-row${checked ? ' picked' : ''}`} onClick={(e) => rowClick(e, row.id, { checked, toggle })}>
      <ListingCheckbox id={row.id} label={row.name} checked={checked} toggle={toggle} />
      <button
        type="button"
        className="inbox-open"
        title={row.name}
        onClickCapture={(e) => rangeClick(e, row.id, toggle)}
        onClick={(e) => !e.defaultPrevented && openRow(row)}
        onAuxClick={(e) => e.button === 1 && (e.preventDefault(), openRow(row))}
      >
        <ArtifactThumb row={row} />
        <span className="inbox-title">{artifactBaseName(row.name)}</span>
        {showFolder && folder && <span className="art-folder-line">{folder}</span>}
        <span className="inbox-meta">
          {row.kindLabel} · {artifactSize(row.size)} · Version {row.version}
          {row.runnable ? ' · May be run' : ''}
        </span>
        {removed ? (
          <span className="art-note">{keptForLine(row.removedAt!, now)}</span>
        ) : row.awaiting ? (
          <span className="art-wait">Version {row.awaiting.version} awaits your approval</span>
        ) : (
          row.note && <span className="art-note">{row.note}</span>
        )}
        {!removed && row.expires !== null && <ExpiryLine at={row.expires} now={now} />}
      </button>
      {showOwner && (
        <div className="art-owner">
          {row.scope.name}
          {row.scope.kind !== 'account' && <small>{row.scope.kind === 'factory' ? 'Factory' : 'Project'}</small>}
        </div>
      )}
      <div className="art-by">
        {row.by}
        <small>{whenLine(row.at, now)}</small>
      </div>
      <InboxRowMenu label={`More for ${row.name}`} onClick={(e) => artifactMenu(e, row)} />
    </li>
  );
});

/** A folder as an entry before the files: it only opens the folder. No checkbox and no menu, so never selected. */
const FolderLine = memo(function FolderLine({ folder, open, showOwner }: { folder: ArtifactFolder; open: (folder: ArtifactFolder) => void; showOwner: boolean }) {
  const files = `${folder.count} ${folder.count === 1 ? 'file' : 'files'}`;
  return (
    <li className="inbox-row art-row art-folder-row">
      <span className="listing-check-space" aria-hidden />
      <button type="button" className="inbox-open" title={folder.path} onClick={() => open(folder)}>
        <span className="art-thumb art-thumb-icon art-thumb-folder" aria-hidden><Folder /></span>
        <span className="inbox-title">{folder.name}</span>
        <span className="inbox-meta">Folder · {files}</span>
      </button>
      {showOwner && <div className="art-owner" />}
      <div className="art-by" />
      <span className="art-menu-space" aria-hidden />
    </li>
  );
});

/**
 * The `..` entry first in a folder: up one level, to the parent folder or the root. It says where you are when the
 * folder list is hidden (Matt, 2026-12-22). Like a folder entry it only navigates: no checkbox, no menu.
 */
function UpLine({ to, label, go, showOwner }: { to: ArtifactFolderPlace; label: string; go: (place: ArtifactFolderPlace) => void; showOwner: boolean }) {
  return (
    <li className="inbox-row art-row art-folder-row art-up-row">
      <span className="listing-check-space" aria-hidden />
      <button type="button" className="inbox-open" title={`Up to ${label}`} aria-label={`Up to ${label}`} onClick={() => go(to)}>
        <span className="art-thumb art-thumb-icon art-thumb-folder" aria-hidden><CornerLeftUp /></span>
        <span className="inbox-title">..</span>
        <span className="inbox-meta">Up to {label}</span>
      </button>
      {showOwner && <div className="art-owner" />}
      <div className="art-by" />
      <span className="art-menu-space" aria-hidden />
    </li>
  );
}

/** Table or Grid, beside Add file: one choice for every library, kept per account. */
export function ArtifactViewSwitch() {
  const [view, setView] = useArtifactView();
  const choices: [ArtifactViewChoice, string, typeof List][] = [['table', 'Table', List], ['grid', 'Grid', LayoutGrid]];
  return (
    <div className="art-view-switch" role="group" aria-label="View">
      {choices.map(([value, label, Icon]) => (
        <button key={value} type="button" className="icon-button" aria-pressed={view === value} aria-label={label} title={label} onClick={() => setView(value)}>
          <Icon aria-hidden />
        </button>
      ))}
    </div>
  );
}

/** Which list, and whose. The key keeps the filters, the place and selection apart per list. */
export function ArtifactsLibrary({ list, owner, head }: { list: 'all' | 'removed'; owner?: ArtifactOwner; head?: ReactNode }) {
  const { value } = useArtifactLibrary();
  const now = useMinuteNow();
  const [view] = useArtifactView();
  const [allPlace] = usePlace(owner);
  const [listPlace, setPlace] = usePlace(owner, list);
  // Removed starts where All is each time it is entered, then moves on its own (review, 2026-12-22).
  const [seeded, setSeeded] = useState(list === 'all');
  useEffect(() => {
    if (list !== 'removed') return;
    seedRemovedPlace(owner, allPlace);
    setSeeded(true);
  }, [list]);
  const place = seeded ? listPlace : allPlace;
  const listKey = `${libraryKey(owner)}:${list}`;
  const filtersKey = `artifact-filters:${libraryKey(owner)}`;
  const filtersText = useCardSetting(filtersKey, '');
  const filters = useMemo<ArtifactFilters>(() => {
    try {
      return filtersText ? asArtifactFilters(JSON.parse(filtersText)) : NO_ARTIFACT_FILTERS;
    } catch {
      return NO_ARTIFACT_FILTERS;
    }
  }, [filtersText]);
  const setFilters = (next: ArtifactFilters) => saveCardSetting(filtersKey, isFilteringArtifacts(next) ? JSON.stringify(next) : '');
  const whose = owner ? (owner.kind === 'project' ? { projectId: owner.id } : { factoryId: owner.id }) : undefined;
  const all = value.state === 'ready' ? value.value.artifacts : [];
  const inList = useMemo(() => libraryRows(all, list, NO_ARTIFACT_FILTERS, whose), [all, list, whose?.projectId, whose?.factoryId]);
  const filtered = useMemo(() => libraryRows(all, list, filters, whose), [all, list, filters, whose?.projectId, whose?.factoryId]);
  // Searching (words, a kind or a maker) lists every match under the place; otherwise the place's own files.
  const searching = !!(filters.text.trim() || filters.kind || filters.by);
  // The place, or its nearest ancestor that still has a file once the last one left it: only against a library that
  // has arrived, so a load or a failed request never moves the kept place to the root (review, 2026-12-22). Removed
  // stays in the folder even when it has nothing removed (it shows empty, with `..`).
  const ready = value.state === 'ready';
  const here = list === 'removed' || !ready ? place : nearestPlace(inList, place);
  useEffect(() => {
    if (ready && list === 'all' && placeKey(here) !== placeKey(place)) setPlace(here);
  }, [ready, list, placeKey(here), placeKey(place)]);
  const rows = useMemo(() => filtered.filter((r) => (searching ? isWithin(r, here) : isDirectlyIn(r, here))), [filtered, searching, placeKey(here)]);
  const folderEntries = useMemo(() => {
    if (searching) return [];
    const scoped = filters.scope ? inList.filter((r) => r.scope.key === filters.scope) : inList;
    return childFolders(scoped, here);
  }, [searching, inList, filters.scope, placeKey(here)]);
  const choices = useMemo(() => filterChoices(inList), [inList]);
  const visible = useMemo(() => rows.map((r) => r.id), [rows]);
  const selection = useListingSelection(visible, undefined);
  const { picked, selected, toggle } = selection;
  const chosen = rows.filter((r) => picked.has(r.id));
  const filtering = isFilteringArtifacts(filters);
  const showOwner = !owner;

  const onDrop = (event: DragEvent) => {
    const file = event.dataTransfer.files[0];
    if (!file || list === 'removed') return;
    event.preventDefault();
    handOverDrop(file);
    openView({ kind: 'artifacts', add: true, ...(owner ? { owner } : {}) });
  };

  if (value.state !== 'ready') return <div className="empty-quiet">{value.state === 'unavailable' ? value.reason : 'Loading…'}</div>;
  const nothing = rows.length === 0 && folderEntries.length === 0;
  // Up one level, first in a folder's own listing (not in search results, which are under the place already).
  const parentPath = here ? here.path.split('/').slice(0, -1).join('/') : '';
  const up = here && !searching
    ? { to: parentPath ? { path: parentPath } : null, label: parentPath ? parentPath.split('/').pop()! : owner ? inList[0]?.scope.name ?? 'Artifacts' : 'Artifacts' }
    : null;
  const listing = (
    <div className="art-library inbox-page" key={listKey} onDragOver={(e) => list === 'all' && e.dataTransfer.types.includes('Files') && e.preventDefault()} onDrop={onDrop}>
      {head}
      {list === 'removed' && <p className="inbox-view-note">Removed artifacts are kept for 30 days.</p>}
      <div className="inbox-toolbar" role="group" aria-label="Filter artifacts">
        <InboxSearch label="Search artifacts" value={filters.text} onChange={(text) => setFilters({ ...filters, text })} />
        {!owner && <InboxPick label="Scope" any="All scopes" value={filters.scope} choices={choices.scopes.map((s) => ({ value: s.key, label: s.name }))} onChange={(scope) => setFilters({ ...filters, scope })} />}
        <InboxPick label="Kind" any="All kinds" value={filters.kind} choices={choices.kinds} onChange={(kind) => setFilters({ ...filters, kind })} />
        <InboxPick label="Made by" any="Made by anyone" value={filters.by} choices={choices.makers} onChange={(by) => setFilters({ ...filters, by })} />
      </div>
      {filtering && inList.length > 0 && (
        <div className="inbox-filter-summary">
          <span role="status">{rows.length} of {inList.filter((r) => isWithin(r, here)).length} artifacts</span>
          <button type="button" className="link-button" onClick={() => setFilters(NO_ARTIFACT_FILTERS)}>Clear filters</button>
        </div>
      )}
      <ListingControls selection={selection}>
        {list === 'removed' ? (
          <ListingActionButton label="Restore" disabled={!selected.length} onClick={() => void restoreArtifacts(selected).then(() => selection.selectShown(selected, false))} />
        ) : (
          <ListingActionButton
            label="Save a copy"
            disabled={!selected.length}
            onClick={() => void saveCopies(chosen)}
            menu={{
              label: 'More actions for selected artifacts',
              disabled: !selected.length,
              items: [{ id: 'expire', label: 'Expiration date…' }, { id: 'remove', label: 'Remove' }],
              onPick: (item) => {
                if (item.id === 'expire') openExpiry(chosen);
                else void removeArtifacts(selected).then(() => selection.selectShown(selected, false));
              },
            }}
          />
        )}
      </ListingControls>
      {nothing && !up ? (
        <div className="empty-quiet">{filtering && inList.length ? 'No artifacts match these filters.' : list === 'removed' ? 'No removed artifacts.' : 'Drop a file here or choose Add file.'}</div>
      ) : (
        <Listing layout="list" className={view === 'grid' ? 'art-grid' : 'art-table'} aria-label="Artifacts">
          {up && <UpLine to={up.to} label={up.label} go={setPlace} showOwner={showOwner} />}
          {folderEntries.map((f) => (
            <FolderLine key={f.key} folder={f} showOwner={showOwner} open={(folder) => setPlace({ path: folder.path })} />
          ))}
          {rows.map((row) => (
            <ArtifactLine key={row.id} row={row} checked={picked.has(row.id)} toggle={toggle} now={now} showFolder={searching} showOwner={showOwner} />
          ))}
        </Listing>
      )}
    </div>
  );
  return (
    <ArtifactFolders rows={inList} place={here} choose={setPlace} root={owner ? inList[0]?.scope.name ?? 'Artifacts' : 'Artifacts'}>
      {listing}
    </ArtifactFolders>
  );
}
