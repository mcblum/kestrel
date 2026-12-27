// One collection of a factory's store: searched, filtered, sorted, picked from and exported, all over the whole of it,
// with one record open in its place when the address names one. The list keeps its rows, its scroll and the row a
// record was opened from, so Back returns to them.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Download, Plus } from 'lucide-react';
import { STORE_NAMES_UNKNOWN, type StoreCollection } from '@kestrel/agent-contract/factories';
import { STORE_UNSYNCED, storeFocus, storeQueryFits, storeRowsAsked, type StoreBrowseQuery, type StorePageView } from '@kestrel/factories';
import { InboxPick, InboxSearch } from '../../components/InboxList.tsx';
import { ListingActionButton } from '../../components/ListingActionButton.tsx';
import { ListingMore } from '../../components/ListingMore.tsx';
import { LISTING_PAGE, useListingPages } from '../../components/listingPages.ts';
import { ListingControls, useListingSelection } from '../../components/ListingSelection.tsx';
import { PageSection } from '../../components/PageSection.tsx';
import { openView } from '../../route.ts';
import { act } from '../../store.ts';
import { selectionKey, useRemembered } from '../remembered.ts';
import { EditRecord, NewRecord } from './EditRecord.tsx';
import { useListPlace, type Place } from './listPlace.ts';
import { ReadFailed } from './ReadFailed.tsx';
import { RecordPage } from './RecordPage.tsx';
import { RecordTable } from './RecordTable.tsx';
import { useSelectMatching } from './selectMatching.ts';
import { exportRecords, goneIds, useStoreMark, useStorePage } from './storeData.ts';
import { useDeletion } from './useDeletion.tsx';

/** How long typing pauses before the collection is searched. */
const SEARCH_MS = 250;
/** The most opened rows remembered for one collection; any number are open while it is shown. */
const OPENED_KEPT = 300;
const NO_IDS: readonly string[] = [];
/** In a record id's place while a new one is made; no id can be it. */
const NEW = '+';

const number = (n: number): string => n.toLocaleString();
const plain = (key: string) => key.replaceAll('~1', '/').replaceAll('~0', '~');

function useSettled(value: string): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), SEARCH_MS);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}

const idsIn = (saved: string): string[] => {
  try {
    const value: unknown = JSON.parse(saved);
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
};

/** An export under way: its button says so, and a second press waits for the first. */
function useExport(factory: string, collection: string) {
  const [busy, setBusy] = useState(false);
  const run = async (options: Parameters<typeof exportRecords>[2]) => {
    setBusy(true);
    await act(() => exportRecords(factory, collection, options));
    setBusy(false);
  };
  return { busy, run };
}

function CollectionPicker({ factory, collection, collections, newCollection }: { factory: string; collection: string; collections: readonly StoreCollection[]; newCollection: ReactNode }) {
  return <span className="inbox-toolbar collection-picker">
    <select className="form-control inbox-pick set" aria-label="Collection" value={collection} onChange={(event) => openView({ kind: 'factories', factory, section: 'data', item: event.target.value })}>
      {collections.map(({ name, count }) => <option key={name} value={name}>{name} ({number(count)})</option>)}
    </select>
    {newCollection}
  </span>;
}

const DELETE_SELECTED = { id: 'delete', label: 'Delete selected…' };

export function RecordList({ factory, collection, collections, newCollection, unmade, record, edit }: { factory: string; collection: string; collections: readonly StoreCollection[]; /** It has no record here, and may have some that cannot be read. */ unmade: boolean; /** The way to make another, where the picker stands for the rail. */ newCollection: ReactNode; record: string | undefined; /** The record is being edited, or with none a new one made. */ edit: boolean }) {
  /** What is open in the list's place: a record, its editor, a new record's, or nothing. */
  const over = record === undefined ? (edit ? NEW : '') : `${record}${edit ? '/edit' : ''}`;
  const remembered = `${factory}.data.${collection}.`;
  const [search, setSearch] = useRemembered(`${remembered}search`, '', storeQueryFits);
  const [path, setPath] = useRemembered(`${remembered}path`, '', storeQueryFits);
  const [is, setIs] = useRemembered(`${remembered}is`, '', storeQueryFits);
  const [sort, setSort] = useRemembered(`${remembered}sort`, '', (saved) => storeQueryFits(saved.slice(1)));
  const [openedSaved, saveOpened] = useRemembered(`${remembered}open`, '[]');
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set(idsIn(openedSaved)));
  const words = useSettled(search);
  // '' is Last changed, '+' the oldest change first; a field's sort is its path after its direction.
  const query: StoreBrowseQuery = useMemo(() => ({ search: words, path, is, sort: sort.slice(1), descending: !sort.startsWith('+') }), [words, path, is, sort]);
  const pages = useListingPages(JSON.stringify(query));
  // One page more than is drawn, so Show more draws, and moves the focus, at once; never more than can be asked for.
  const { page, stale, failed, refresh } = useStorePage(factory, collection, query, storeRowsAsked(pages.limit, LISTING_PAGE), !over);
  const searching = stale || words !== search;

  const rows = useMemo(() => page?.rows.slice(0, pages.limit) ?? [], [page, pages.limit]);
  const ids = useMemo(() => rows.map(({ id }) => id), [rows]);
  const selection = useListingSelection(ids, selectionKey(`${remembered}rows`));
  const { picked, selected, selectShown, toggle } = selection;
  const mark = useStoreMark(factory);
  const selectAll = useSelectMatching({ factory, collection, query, mark, page, settled: !searching && failed === null, shown: ids, picked, select: (found) => selectShown(found, true) });
  const pickedNow = useRef(picked);
  useEffect(() => { pickedNow.current = picked; }, [picked]);
  // A picked record that was deleted leaves the selection, drawn or not.
  useEffect(() => {
    if (!pickedNow.current.size) return;
    void goneIds(factory, collection, [...pickedNow.current]).then((gone) => { if (gone.length) selectShown(gone, false); }, () => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [factory, collection, mark]);

  const openedNow = useRef(opened);
  useEffect(() => { openedNow.current = opened; }, [opened]);
  const setOpen = useCallback((which: readonly string[], open: boolean) => {
    const others = [...openedNow.current].filter((id) => !which.includes(id));
    openedNow.current = new Set(open ? [...others, ...which] : others);
    setOpened(openedNow.current);
    saveOpened(JSON.stringify([...openedNow.current].slice(-OPENED_KEPT)));
  }, [saveOpened]);

  const frame = useRef<HTMLDivElement>(null);
  const { width, place, restore } = useListPlace(frame);
  const left = useRef<Place>({ top: 0 });
  const leaving = useCallback(() => { left.current = place(); }, [place]);
  const before = useRef(over);
  useLayoutEffect(() => {
    const last = before.current;
    before.current = over;
    if (last === over) return;
    restore(over ? { top: 0 } : left.current);
    // Back where the page was opened from. An editor takes the focus itself.
    const target = !over ? [`[data-record="${CSS.escape(last.split('/')[0]!)}"]`, '.record-new'] : last === `${over}/edit` ? ['.record-edit'] : ['.record-back'];
    const page = frame.current;
    if (!edit) target.map((each) => page?.querySelector<HTMLElement>(each)).find(Boolean)?.focus({ preventScroll: true });
  }, [over, edit, restore]);

  const exporting = useExport(factory, collection);
  const deletion = useDeletion(factory, collection, ({ changed, unreadable }, asked) => {
    const kept = new Set([...changed, ...unreadable]);
    selectShown(asked.filter((id) => !kept.has(id)), false);
    void refresh();
  });
  if (edit) return <div className="records" ref={frame}>{record === undefined
    ? <NewRecord factory={factory} collection={collection} unmade={unmade} remembered={remembered} />
    : <EditRecord key={record} factory={factory} collection={collection} id={record} remembered={remembered} />}</div>;
  if (record !== undefined) return <div className="records" ref={frame}><RecordPage key={record} factory={factory} collection={collection} id={record} remembered={remembered} /></div>;

  const partial = page?.notice !== undefined;
  const clear = () => { setSearch(''); setPath(''); setIs(''); };
  const narrowed = [search, path, is, sort].some(Boolean);
  return <div className="records" ref={frame}>
    <PageSection
      title={<><span className="collection-title">{collection}{page && <span className="num">{number(page.total)}</span>}</span>
        <CollectionPicker factory={factory} collection={collection} collections={collections} newCollection={newCollection} /></>}
      headingAction={page && <span className="record-actions">
        {page.total > 0 && <button type="button" className="secondary-button small" disabled={exporting.busy} onClick={() => void exporting.run({ partial })}>
          <Download aria-hidden />{partial ? `Export the ${number(page.total)} readable here` : `Export all ${number(page.total)} as JSON`}
        </button>}
        <button type="button" className="primary-button small record-new" disabled={unmade} title={unmade ? STORE_NAMES_UNKNOWN : undefined} onClick={() => { leaving(); openView({ kind: 'factories', factory, section: 'data', item: collection, edit: true }); }}><Plus aria-hidden />New record</button>
      </span>}>
      {page && page.total > 0 && <Controls page={page} query={query} search={search} setSearch={setSearch} sort={sort} setSort={setSort} searching={searching} clear={clear}
        setPath={(next) => { setPath(next); setIs(''); }} setIs={setIs}>
        <ListingControls selection={selection} scoped picked={picked.size} label={`Select all ${number(rows.length)} shown`}>
          {selectAll && <button type="button" className="link-button" onClick={selectAll.run}>Select all {number(selectAll.count)}</button>}
          {picked.size > selected.length && <button type="button" className="link-button" onClick={() => selectShown([...picked], false)}>Clear selection</button>}
          <ListingActionButton label="Export selected" disabled={!picked.size || exporting.busy} onClick={() => void exporting.run({ ids: [...picked] })}
            menu={{ label: 'More record actions', disabled: !picked.size, items: [DELETE_SELECTED], onPick: () => void deletion.askFor([...picked], (id) => pickedNow.current.has(id)) }} />
        </ListingControls>
      </Controls>}
    </PageSection>
    {failed !== null ? <ReadFailed what="these records" reason={failed} again={refresh} clear={!page && narrowed ? () => { clear(); setSort(''); } : undefined} />
      : !page ? <p role="status" className="note">Loading records…</p>
      : !page.total ? <div className="empty-quiet" role="status"><p className="empty-quiet-title">No records in {collection}.</p><p>{page.notice ?? 'Its records were deleted, or the link is wrong.'}</p></div>
      : !rows.length ? <div className="empty-quiet" role="status"><p className="empty-quiet-title">No records match.</p><p>Try another search or clear the filters.</p></div>
      : <RecordTable page={page} rows={rows} label={(at) => pathLabel(page, at)} busy={searching} width={width} opened={opened} setOpen={setOpen} picked={picked} toggle={toggle} leaving={leaving}
        factory={factory} collection={collection} focus={storeFocus(page.documents, query)} folds={`${remembered}folds`} />}
    {failed === null && page && rows.length > 0 && <ListingMore shown={rows.length} total={page.matched} next={Math.min(page.matched, storeRowsAsked(rows.length, LISTING_PAGE)) - rows.length} onMore={() => pages.showMore()} />}
    {deletion.dialog}
  </div>;
}

/** A path as the page names it: a flat collection's fields by name, a document's by their whole path. */
const pathLabel = (page: Pick<StorePageView, 'documents'>, path: string): string => (page.documents ? path : plain(path.slice(1)));

function Controls({ page, query, search, setSearch, setPath, setIs, sort, setSort, searching, clear, children }: {
  page: StorePageView;
  query: StoreBrowseQuery;
  search: string;
  setSearch: (value: string) => void;
  setPath: (value: string) => void;
  setIs: (value: string) => void;
  sort: string;
  setSort: (value: string) => void;
  searching: boolean;
  clear: () => void;
  children: React.ReactNode;
}) {
  const { path, is } = query;
  const label = (at: string) => pathLabel(page, at);
  const sorted = query.sort && !page.paths.includes(query.sort) ? [...page.paths, query.sort] : page.paths;
  const chosen = path && path !== STORE_UNSYNCED && !page.paths.includes(path) ? [path] : NO_IDS;
  const filtered = search.trim() !== '' || path !== '';
  // Longer lists than a menu can hold are cut, and said to be.
  const cut = [page.morePaths && (page.documents ? 'paths' : 'fields'), page.moreValues && 'values'].filter(Boolean).join(' and ');
  return <div className="inbox-controls">
    <div className="inbox-toolbar" role="group" aria-label="Filter and sort records">
      <InboxSearch label="Search records" value={search} onChange={setSearch} />
      <InboxPick label="Filter by field" any={page.documents ? 'All paths' : 'All fields'} value={path} onChange={setPath}
        choices={[...page.paths, ...chosen].map((value) => ({ value, label: label(value) })).concat(page.unsynced || path === STORE_UNSYNCED ? [{ value: STORE_UNSYNCED, label: 'Not synced' }] : [])} />
      {path && path !== STORE_UNSYNCED && <InboxPick label="Field value" any="Any value" value={is} onChange={setIs}
        choices={[{ value: 'set', label: 'Is set' }, { value: 'unset', label: 'Is not set' }, ...page.values]} />}
      <select className="form-control inbox-pick inbox-sort" aria-label="Sort records" value={sort} onChange={(event) => setSort(event.target.value)}>
        <option value="">Last changed</option><option value="+">Oldest change</option>
        {sorted.map((at) => <optgroup key={at} label={label(at)}><option value={`+${at}`}>{label(at)} ↑</option><option value={`-${at}`}>{label(at)} ↓</option></optgroup>)}
      </select>
    </div>
    {(filtered || cut) && <div className="inbox-filter-summary">
      <span role="status">{[filtered && (searching ? 'Searching…' : `${number(page.matched)} of ${number(page.total)} records`), cut && `Not all ${cut} are listed: search finds the rest`].filter(Boolean).join(' · ')}</span>
      {filtered && <button type="button" className="link-button" onClick={clear}>Clear filters</button>}
    </div>}
    {children}
  </div>;
}
