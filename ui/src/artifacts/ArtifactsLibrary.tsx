// The Artifacts library (docs/designs/kestrel-artifacts.md, section 10; the "library" drawing in design/artifacts/): one
// application table with the Code reviews controls. Search and filters for scope, kind and who made it, kept per account
// and per list; multiselect with Save a copy as the action and Remove in its menu (Restore under Removed). A row is the
// name with kind, size and current version beneath and, only when something is unusual, one quiet line worded by the
// server; where it belongs; who made it and when; a … menu. The Artifacts page and a project's or factory's Artifacts
// tab are this one listing, the latter with the owner fixed.
import { memo, useMemo, type DragEvent, type MouseEvent } from 'react';
import { FileCode, FileImage, FileTerminal, FileText, File as FileIcon } from 'lucide-react';
import { asArtifactFilters, filterChoices, isFilteringArtifacts, keptForLine, libraryRows, NO_ARTIFACT_FILTERS, type ArtifactFilters, type ArtifactRow } from '@kestrel/server/artifact-library';
import { artifactSize } from '@kestrel/agent-contract/shared/artifacts';
import type { ArtifactOwner } from '@kestrel/server/routes';
import { agoText, dayLabel } from '@kestrel/agent-contract/shared/when';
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
import '../styles/artifacts-library.css';

const ICONS = { code: FileTerminal, image: FileImage, svg: FileImage, html: FileCode, markdown: FileText, text: FileText, pdf: FileText, file: FileIcon } as const;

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

/** The row's … menu: Save a copy, Rename, May be run (a factory's), Remove; under Removed, Restore. */
export function artifactMenu(event: MouseEvent<HTMLElement>, row: ArtifactRow, after?: { removed?: () => void; rename?: (newTab: boolean) => void }): void {
  const removed = row.removedAt !== null;
  const items = removed
    ? [{ id: 'restore', label: 'Restore' }]
    : [
        { id: 'copy', label: 'Save a copy' },
        { id: 'rename', label: 'Rename' },
        ...(row.scope.kind === 'factory' ? [{ id: 'run', label: 'May be run', checked: row.runnable }] : []),
        { id: 'remove', label: 'Remove' },
      ];
  openFrom(event.currentTarget, items, (item) => {
    if (item.id === 'restore') void restoreArtifacts([row.id], row.name);
    else if (item.id === 'copy') void saveCopies([row]);
    else if (item.id === 'rename') (after?.rename ?? (() => openRename(row.id)))(false);
    else if (item.id === 'run') void setRunnable(row.id, !row.runnable);
    else if (item.id === 'remove') void removeArtifacts([row.id], row.name).then(after?.removed);
  });
}

const ArtifactLine = memo(function ArtifactLine({ row, checked, toggle, now }: { row: ArtifactRow; checked: boolean; toggle: (key: string, checked: boolean, range: boolean) => void; now: number }) {
  const Icon = ICONS[row.kind] ?? FileIcon;
  const removed = row.removedAt !== null;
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
        <Icon aria-hidden />
        <span className="inbox-title">{row.name}</span>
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
      </button>
      <div className="art-owner">
        {row.scope.name}
        {row.scope.kind !== 'account' && <small>{row.scope.kind === 'factory' ? 'Factory' : 'Project'}</small>}
      </div>
      <div className="art-by">
        {row.by}
        <small>{whenLine(row.at, now)}</small>
      </div>
      <InboxRowMenu label={`More for ${row.name}`} onClick={(e) => artifactMenu(e, row)} />
    </li>
  );
});

/** Which list, and whose. The key keeps the filters and selection apart per list. */
export function ArtifactsLibrary({ list, owner }: { list: 'all' | 'removed'; owner?: ArtifactOwner }) {
  const { value } = useArtifactLibrary();
  const now = useMinuteNow();
  const listKey = `${owner ? `${owner.kind}:${owner.id}` : 'library'}:${list}`;
  const filtersKey = `artifact-filters:${owner ? `${owner.kind}:${owner.id}` : 'library'}`;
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
  const rows = useMemo(() => libraryRows(all, list, filters, whose), [all, list, filters, whose?.projectId, whose?.factoryId]);
  const choices = useMemo(() => filterChoices(inList), [inList]);
  const visible = useMemo(() => rows.map((r) => r.id), [rows]);
  const selection = useListingSelection(visible, undefined);
  const { picked, selected, toggle } = selection;
  const chosen = rows.filter((r) => picked.has(r.id));
  const filtering = isFilteringArtifacts(filters);

  const onDrop = (event: DragEvent) => {
    const file = event.dataTransfer.files[0];
    if (!file || list === 'removed') return;
    event.preventDefault();
    handOverDrop(file);
    openView({ kind: 'artifacts', add: true, ...(owner ? { owner } : {}) });
  };

  if (value.state !== 'ready') return <div className="empty-quiet">{value.state === 'unavailable' ? value.reason : 'Loading…'}</div>;
  return (
    <div className="art-library inbox-page" key={listKey} onDragOver={(e) => list === 'all' && e.dataTransfer.types.includes('Files') && e.preventDefault()} onDrop={onDrop}>
      {list === 'removed' && <p className="inbox-view-note">Removed artifacts are kept for 30 days.</p>}
      <div className="inbox-toolbar" role="group" aria-label="Filter artifacts">
        <InboxSearch label="Search artifacts" value={filters.text} onChange={(text) => setFilters({ ...filters, text })} />
        {!owner && <InboxPick label="Scope" any="All scopes" value={filters.scope} choices={choices.scopes.map((s) => ({ value: s.key, label: s.name }))} onChange={(scope) => setFilters({ ...filters, scope })} />}
        <InboxPick label="Kind" any="All kinds" value={filters.kind} choices={choices.kinds} onChange={(kind) => setFilters({ ...filters, kind })} />
        <InboxPick label="Made by" any="Made by anyone" value={filters.by} choices={choices.makers} onChange={(by) => setFilters({ ...filters, by })} />
      </div>
      {filtering && inList.length > 0 && (
        <div className="inbox-filter-summary">
          <span role="status">{rows.length} of {inList.length} artifacts</span>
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
              items: [{ id: 'remove', label: 'Remove' }],
              onPick: () => void removeArtifacts(selected).then(() => selection.selectShown(selected, false)),
            }}
          />
        )}
      </ListingControls>
      {rows.length === 0 ? (
        <div className="empty-quiet">{filtering && inList.length ? 'No artifacts match these filters.' : list === 'removed' ? 'No removed artifacts.' : 'Drop a file here or choose Add file.'}</div>
      ) : (
        <Listing layout="list">
          {rows.map((row) => (
            <ArtifactLine key={row.id} row={row} checked={picked.has(row.id)} toggle={toggle} now={now} />
          ))}
        </Listing>
      )}
    </div>
  );
}
