// The Artifacts library (docs/designs/kestrel-artifacts.md, section 10 and Additions after approval, 2026-12-22; the
// library, folders, grid, scope and expire drawings in design/artifacts/): one Listing with the Code reviews controls,
// in Table or Grid. Search, filters for scope, file type and who made it, and the order of the files (folders stay first,
// A to Z), kept per account and per list; multiselect with
// Save a copy as the action and Expiration date and Remove in its menu (Restore under Removed). The folders are the `/`
// prefixes of names, one tree: at the root its top folders come first as entries, then the files in no folder; in a
// folder, `..`, its subfolders, then its files. Removed is the same view over removed files. A folder entry has no
// checkbox and is never selected; a right-click renames it, or removes an empty one, and New folder's name is asked for
// where the folder will be (artifactNames.ts). A file's right-click is its … menu. Searching or
// filtering lists every matching file under the place with its folder, and so does Hide folders for every file. A file shows the last part of its name, on one
// line, the whole in its title. The Artifacts page and a project's or factory's Artifacts tab are this one listing, the
// latter with the owner fixed.
import { memo, useEffect, useMemo, useState, type DragEvent, type MouseEvent, type ReactNode } from 'react';
import { CornerLeftUp, Folder, FolderMinus, LayoutGrid, List } from 'lucide-react';
import {
  artifactBaseName,
  artifactFolderOf,
  artifactFolders,
  artifactSortFrom,
  artifactSorts,
  childFolders,
  expiryLine,
  fileTypeChoices,
  filterChoices,
  inFolder,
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
  type ArtifactSortBy,
  type MadeArtifactFolder,
} from '@kestrel/artifacts';
import { artifactSize } from '@kestrel/agent-contract/artifacts';
import type { ArtifactOwner } from '@kestrel/navigation';
import { agoText, dayLabel } from '@kestrel/agent-contract/core';
import { Listing } from '../components/Listing.tsx';
import { ListingActionButton } from '../components/ListingActionButton.tsx';
import { ListingCheckbox, ListingControls, rangeClick, rowClick, useListingSelection } from '../components/ListingSelection.tsx';
import { InboxPick, InboxRowMenu, InboxSearch } from '../components/InboxList.tsx';
import { ViewSwitch, type ViewChoice } from '../components/ViewSwitch.tsx';
import { RenameInput } from '../components/SidebarRename.tsx';
import { openFrom } from '../components/controls/anchor.ts';
import { saveCardSetting, useCardSetting } from '../cardMinimized.ts';
import { openView } from '../route.ts';
import { activeTab, tabActions, tabsView } from '../tabsStore.ts';
import { actions, useApp } from '../store.ts';
import { useMinuteNow } from '../useNow.ts';
import { handOverDrop, makeFolder, ownerScope, removeArtifacts, renameFolder, renameInPlace, restoreArtifacts, saveCopies, setRunnable, useArtifactLibrary } from './library.ts';
import { entryMenu, fileNaming, filtersFrom, filtersKeyOf, folderMenu, folderNaming, nameClick, newFolderNaming, sortKeyOf, useNamingEnds, type EntryMenu } from './artifactNames.ts';
import { LIBRARY_SOURCE, readAt } from './tabChoice.ts';
import { ArtifactFolders, placeKey } from './ArtifactFolders.tsx';
import { ArtifactThumb } from './ArtifactThumb.tsx';
import { openExpiry } from './ArtifactExpiry.tsx';
import { libraryKey, seedRemovedPlace, useArtifactView, useHideFolders, usePlace, type ArtifactViewChoice } from './folders.ts';
import '../styles/artifacts-library.css';

/** When, as the library says it: "12 minutes ago" within the day, then "Yesterday" or the date. */
const whenLine = (at: number, now: number) => (now - at < 20 * 3_600_000 ? agoText(at, now) : dayLabel(at, now));

/** The same for a file's making, in a sentence: "Created yesterday", "Created Dec 25". */
const createdLine = (at: number, now: number) => `Created ${whenLine(at, now).replace(/^(Today|Yesterday)$/, (day) => day.toLowerCase())}`;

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

/** The row's menu, from its … and from a right-click: Save a copy, Rename, Expiration date, May be run (a factory's), Remove; under Removed, Restore. */
function artifactMenu(row: ArtifactRow): EntryMenu {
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
  const onPick: EntryMenu['onPick'] = (item) => {
    if (item.id === 'restore') void restoreArtifacts([row.id], row.name);
    else if (item.id === 'copy') void saveCopies([row]);
    else if (item.id === 'rename') openRename(row.id);
    else if (item.id === 'expire') openExpiry([row]);
    else if (item.id === 'run') void setRunnable(row.id, !row.runnable);
    else if (item.id === 'remove') void removeArtifacts([row.id], row.name);
  };
  return { items, onPick };
}

/** The line under a name when an expiry is chosen: quiet, and bold with the time once it is close. */
function ExpiryLine({ at, now }: { at: number; now: number }) {
  const line = expiryLine(at, now);
  return <span className={line.soon ? 'art-expiry soon' : 'art-expiry'} title={new Date(at).toLocaleString()}>{line.text}</span>;
}

const ArtifactLine = memo(function ArtifactLine({ row, checked, toggle, now, showFolder, showOwner, sortedBy }: { row: ArtifactRow; checked: boolean; toggle: (key: string, checked: boolean, range: boolean) => void; now: number; showFolder: boolean; showOwner: boolean; sortedBy: ArtifactSortBy }) {
  const removed = row.removedAt !== null;
  const folder = artifactFolderOf(row.name);
  const naming = useApp((s) => s.renaming === fileNaming(row.id)) && !removed;
  const rename = removed ? null : () => actions.startRename(fileNaming(row.id));
  const about = (
    <>
      <ArtifactThumb row={row} />
      <span className="inbox-title">{naming ? <RenameInput label="File name" stem value={artifactBaseName(row.name)} onDone={(name) => void renameInPlace(row, name)} /> : artifactBaseName(row.name)}</span>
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
    </>
  );
  return (
    <li className={`inbox-row art-row${checked ? ' picked' : ''}`} onClick={(e) => rowClick(e, row.id, { checked, toggle })} {...entryMenu(() => artifactMenu(row), () => rename?.())}>
      <ListingCheckbox id={row.id} label={row.name} checked={checked} toggle={toggle} />
      {naming ? (
        <div className="inbox-open art-naming">{about}</div>
      ) : (
        <button
          type="button"
          className="inbox-open"
          title={row.name}
          onClickCapture={(e) => rangeClick(e, row.id, toggle)}
          onClick={(e) => !e.defaultPrevented && nameClick(e, () => openRow(row), rename)}
          onAuxClick={(e) => e.button === 1 && (e.preventDefault(), openRow(row))}
        >
          {about}
        </button>
      )}
      {showOwner && (
        <div className="art-owner">
          {row.scope.name}
          {row.scope.kind !== 'account' && <small>{row.scope.kind === 'factory' ? 'Factory' : 'Project'}</small>}
        </div>
      )}
      <div className="art-by">
        {row.by}
        <small title={`Created ${new Date(row.createdAt).toLocaleString()}\nUpdated ${new Date(row.at).toLocaleString()}`}>{sortedBy === 'created' ? createdLine(row.createdAt, now) : whenLine(row.at, now)}</small>
      </div>
      <InboxRowMenu label={`More for ${row.name}`} onClick={(e) => { const { items, onPick } = artifactMenu(row); openFrom(e.currentTarget, items, onPick); }} />
    </li>
  );
});

/** What a folder entry says beside its icon, or the box its name is typed in; the places of a file's other columns stay empty. */
function FolderEntry({ children, showOwner, ...row }: { children: ReactNode; showOwner: boolean } & Partial<ReturnType<typeof entryMenu>>) {
  return (
    <li className="inbox-row art-row art-folder-row" {...row}>
      <span className="listing-check-space" aria-hidden />
      {children}
      {showOwner && <div className="art-owner" />}
      <div className="art-by" />
      <span className="art-menu-space" aria-hidden />
    </li>
  );
}

const folderIcon = <span className="art-thumb art-thumb-icon art-thumb-folder" aria-hidden><Folder /></span>;

/**
 * A folder as an entry before the files: a click opens it, a double click on its name or its right-click menu renames
 * it. No checkbox, so never selected. `count`: how many files it holds whatever the filters, so Remove shows only on an
 * empty one. Under Removed it only opens.
 */
function FolderLine({ folder, count, open, showOwner, owner, readOnly }: { folder: ArtifactFolder; count: number; open: (folder: ArtifactFolder) => void; showOwner: boolean; owner?: ArtifactOwner; readOnly: boolean }) {
  const key = folderNaming('listing', folder.path);
  const naming = useApp((s) => s.renaming === key) && !readOnly;
  const rename = () => actions.startRename(key);
  const files = <span className="inbox-meta">Folder · {folder.count} {folder.count === 1 ? 'file' : 'files'}</span>;
  if (naming) {
    return (
      <FolderEntry showOwner={showOwner}>
        <div className="inbox-open art-naming">
          {folderIcon}
          <span className="inbox-title"><RenameInput label="Folder name" value={folder.name} onDone={(name) => void renameFolder(folder.path, name, owner)} /></span>
          {files}
        </div>
      </FolderEntry>
    );
  }
  return (
    <FolderEntry showOwner={showOwner} {...(readOnly ? {} : entryMenu(() => folderMenu({ path: folder.path, count, where: 'listing', owner }), rename))}>
      <button type="button" className="inbox-open" title={folder.path} onClick={(e) => nameClick(e, () => open(folder), readOnly ? null : rename)}>
        {folderIcon}
        <span className="inbox-title">{folder.name}</span>
        {files}
      </button>
    </FolderEntry>
  );
}

/** New folder, asking for its name where it will be. Escape, or leaving it empty, makes nothing. */
function NewFolderLine({ make, showOwner }: { make: (name: string) => void; showOwner: boolean }) {
  return (
    <FolderEntry showOwner={showOwner}>
      <div className="inbox-open art-naming">
        {folderIcon}
        <span className="inbox-title"><RenameInput label="New folder name" value="" placeholder="Folder name" onDone={make} /></span>
        <span className="inbox-meta">New folder</span>
      </div>
    </FolderEntry>
  );
}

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

const VIEWS: readonly ViewChoice<ArtifactViewChoice>[] = [{ value: 'table', label: 'Table', Icon: List }, { value: 'grid', label: 'Grid', Icon: LayoutGrid }];

/** Hide folders, and Table or Grid, beside Add file: one choice each for every library, kept per account. */
export function ArtifactViewSwitch() {
  const [view, setView] = useArtifactView();
  const [hidden, setHidden] = useHideFolders();
  return <>
    <div className="view-switch">
      <button type="button" className="icon-button" aria-pressed={hidden} aria-label="Hide folders" title={hidden ? 'Show folders' : 'Hide folders'} onClick={() => setHidden(!hidden)}><FolderMinus aria-hidden /></button>
    </div>
    <ViewSwitch choices={VIEWS} value={view} onChange={setView} />
  </>;
}

const NO_ROWS: readonly ArtifactRow[] = [];
const NO_FOLDERS: readonly MadeArtifactFolder[] = [];
const EMPTY_HINT = 'Drop a file here or choose Add file.';

/** Which list, and whose. The key keeps the filters, the place and selection apart per list. */
export function ArtifactsLibrary({ list, owner, head }: { list: 'all' | 'removed'; owner?: ArtifactOwner; head?: ReactNode }) {
  const { value } = useArtifactLibrary();
  const now = useMinuteNow();
  const [view] = useArtifactView();
  const [hideFolders] = useHideFolders();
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
  const filtersKey = filtersKeyOf(owner);
  const filtersText = useCardSetting(filtersKey, '');
  const filters = useMemo<ArtifactFilters>(() => filtersFrom(filtersText), [filtersText]);
  const setFilters = (next: ArtifactFilters) => saveCardSetting(filtersKey, isFilteringArtifacts(next) ? JSON.stringify(next) : '');
  const sortKey = sortKeyOf(list, owner);
  const { sort, value: sortValue } = artifactSortFrom(list, useCardSetting(sortKey, ''));
  const whose = owner ? (owner.kind === 'project' ? { projectId: owner.id } : { factoryId: owner.id }) : undefined;
  const library = value.state === 'ready' ? value.value : null;
  const all = library?.artifacts ?? NO_ROWS;
  const ownScope = library ? ownerScope(library, owner) : undefined;
  // The folders made by hand: the owner's on its tab. Removed shows only what was removed.
  const made = useMemo(() => (list === 'removed' ? NO_FOLDERS : (library?.folders ?? NO_FOLDERS).filter((f) => !owner || f.scope.key === ownScope?.key)), [library?.folders, list, owner?.id, ownScope?.key]);
  const creating = useApp((s) => s.renaming === newFolderNaming(owner)) && list === 'all';
  useNamingEnds();
  const inList = useMemo(() => libraryRows(all, list, NO_ARTIFACT_FILTERS, whose), [all, list, whose?.projectId, whose?.factoryId]);
  const filtered = useMemo(() => libraryRows(all, list, filters, whose, sort), [all, list, filters, whose?.projectId, whose?.factoryId, sort]);
  // Searching (words, a file type or a maker) or hiding the folders lists every match under the place; otherwise the place's own files.
  const flat = hideFolders || !!(filters.text.trim() || filters.type || filters.by);
  // The place, or its nearest ancestor that still has a file (or was made by hand) once the last one left it: only against a library that
  // has arrived, so a load or a failed request never moves the kept place to the root (review, 2026-12-22). Removed
  // stays in the folder even when it has nothing removed (it shows empty, with `..`).
  const ready = value.state === 'ready';
  const here = list === 'removed' || !ready ? place : nearestPlace(inList, place, made);
  useEffect(() => {
    if (ready && list === 'all' && placeKey(here) !== placeKey(place)) setPlace(here);
  }, [ready, list, placeKey(here), placeKey(place)]);
  const rows = useMemo(() => filtered.filter((r) => (flat ? isWithin(r, here) : isDirectlyIn(r, here))), [filtered, flat, placeKey(here)]);
  const folderEntries = useMemo(() => {
    if (flat) return [];
    const scoped = <T extends { scope: { key: string } }>(items: readonly T[]) => (filters.scope ? items.filter((r) => r.scope.key === filters.scope) : items);
    return childFolders(scoped(inList), here, scoped(made));
  }, [flat, inList, made, filters.scope, placeKey(here)]);
  // How many files each holds whoever owns them, when the scope filter hides some: only an empty one can be removed.
  const heldCounts = useMemo(() => new Map(artifactFolders(inList).map((f) => [f.path, f.count])), [inList]);
  const choices = useMemo(() => filterChoices(inList, made), [inList, made]);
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

  if (value.state !== 'ready' || !library) return <div className="empty-quiet">{value.state === 'unavailable' ? value.reason : 'Loading…'}</div>;
  const nothing = rows.length === 0 && folderEntries.length === 0 && !creating;
  const root = owner ? ownScope?.name ?? inList[0]?.scope.name ?? 'Artifacts' : 'Artifacts';
  // A new folder is the tab's owner's; on the page the scope filter's, else the account's.
  const newFolderScope = ownScope ?? library.scopes.find((s) => (filters.scope ? s.key === filters.scope : s.kind === 'account'));
  const makeHere = (name: string) => newFolderScope && void makeFolder({ path: inFolder(here?.path ?? '', name), scope: newFolderScope }, owner);
  // Up one level, first in a folder's own listing (not in a flat list, which is under the place already).
  const parentPath = here ? here.path.split('/').slice(0, -1).join('/') : '';
  const up = here && !flat
    ? { to: parentPath ? { path: parentPath } : null, label: parentPath ? parentPath.split('/').pop()! : root }
    : null;
  const listing = (
    <div className="art-library inbox-page" key={listKey} onDragOver={(e) => list === 'all' && e.dataTransfer.types.includes('Files') && e.preventDefault()} onDrop={onDrop}>
      {head}
      {list === 'removed' && <p className="inbox-view-note">Removed artifacts are kept for 30 days.</p>}
      <div className="inbox-toolbar" role="group" aria-label="Filter and sort artifacts">
        <InboxSearch label="Search artifacts" value={filters.text} onChange={(text) => setFilters({ ...filters, text })} />
        {!owner && <InboxPick label="Scope" any="All scopes" value={filters.scope} choices={choices.scopes.map((s) => ({ value: s.key, label: s.name }))} onChange={(scope) => setFilters({ ...filters, scope })} />}
        <InboxPick label="File type" any="All file types" value={filters.type} choices={fileTypeChoices(choices.types, filters.type)} onChange={(type) => setFilters({ ...filters, type })} />
        <InboxPick label="Made by" any="Made by anyone" value={filters.by} choices={choices.makers} onChange={(by) => setFilters({ ...filters, by })} />
        <select className="form-control inbox-pick set inbox-sort" aria-label="Sort artifacts" value={sortValue} onChange={(event) => saveCardSetting(sortKey, event.target.value === artifactSorts(list)[0]!.value ? '' : event.target.value)}>
          {artifactSorts(list).map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
        </select>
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
        <div className="empty-quiet">{filtering && inList.length ? 'No artifacts match these filters.' : list === 'removed' ? 'No removed artifacts.' : EMPTY_HINT}</div>
      ) : <>
        <Listing layout="list" className={view === 'grid' ? 'art-grid' : 'art-table'} aria-label="Artifacts">
          {up && <UpLine to={up.to} label={up.label} go={setPlace} showOwner={showOwner} />}
          {creating && <NewFolderLine make={makeHere} showOwner={showOwner} />}
          {folderEntries.map((f) => (
            <FolderLine key={f.key} folder={f} count={heldCounts.get(f.path) ?? 0} showOwner={showOwner} owner={owner} readOnly={list === 'removed'} open={(folder) => setPlace({ path: folder.path })} />
          ))}
          {rows.map((row) => (
            <ArtifactLine key={row.id} row={row} checked={picked.has(row.id)} toggle={toggle} now={now} showFolder={flat} showOwner={showOwner} sortedBy={sort.by} />
          ))}
        </Listing>
        {nothing && list === 'all' && !filtering && <div className="empty-quiet">{EMPTY_HINT}</div>}
      </>}
    </div>
  );
  return (
    <ArtifactFolders rows={inList} made={made} place={here} choose={setPlace} root={root} owner={owner} readOnly={list === 'removed'}>
      {listing}
    </ArtifactFolders>
  );
}
