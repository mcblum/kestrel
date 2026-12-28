// A collection read as one JSON tree in place of its table (design/factory-data/tree): each record's id is a key under
// one root, folded or open, over the same search, filter, sort and pages. A record's fields are read, and its tree is
// drawn, only while it is near what is on screen, so any number may be open. Picking records stays the table's.
import { Suspense, useEffect, useLayoutEffect, useRef, useState, type FocusEvent } from 'react';
import { ArrowRight, TriangleAlert } from 'lucide-react';
import { storeEntries, type StoreRow } from '@kestrel/factories';
import { LISTING_PAGE } from '../../components/listingPages.ts';
import { FoldChevron } from '../../components/SidebarRowParts.tsx';
import { openView } from '../../route.ts';
import { linkTo } from '../links.ts';
import { useOpenedRecords } from './openedRecords.ts';
import { JsonTree } from './RecordJson.tsx';
import { RecordName } from './RecordName.tsx';
import { useOpenRecord } from './storeData.ts';
import './collection-tree.css';

/** How far past the page's edges an open record is still drawn. */
const NEAR = '700px';
/** The room an open record is given before it was ever drawn. */
const UNDRAWN_PX = 120;

interface Where { factory: string; collection: string; /** The prefix this collection's choices are remembered under. */ remembered: string }
type BranchProps = Where & { row: StoreRow };

/** Says it is on the page once whatever it is beside is. */
function Drawn({ onDrawn }: { onDrawn: () => void }) {
  useEffect(onDrawn, [onDrawn]);
  return null;
}

function Fields({ factory, collection, remembered, row, onDrawn }: BranchProps & { onDrawn: () => void }) {
  const held = useOpenRecord(factory, collection, row.id, row.revision);
  const waiting = <p role="status">Loading record…</p>;
  if (!held || held.state === 'loading') return waiting;
  const drawn = <Drawn onDrawn={onDrawn} />;
  if (held.state === 'unavailable') return <><p role="alert">Couldn’t read this record. {held.reason}</p>{drawn}</>;
  const { record } = held.value;
  if (!record) return <><p role="status">This record is no longer here.</p>{drawn}</>;
  if (!storeEntries(record.fields).length) return <><div>{'}'}</div>{drawn}</>;
  return <Suspense fallback={waiting}><JsonTree value={record.fields} store={`${remembered}treeFolds`} record={row.id} place="branch" />{drawn}</Suspense>;
}

/** An open record's fields, or the room they took while they are far from the screen, so nothing on it moves. */
function NearFields(props: BranchProps) {
  const frame = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [drawn, setDrawn] = useState(false);
  const height = useRef(UNDRAWN_PX);
  const onDrawn = useRef(() => setDrawn(true)).current;
  /** Far from the screen, and drawn still only because it holds the focus. */
  const held = useRef(false);
  const release = useRef((node: HTMLElement) => {
    held.current = false;
    height.current = node.getBoundingClientRect().height || height.current;
    setNear(false);
    setDrawn(false);
  }).current;
  useLayoutEffect(() => {
    const node = frame.current!;
    const observer = new IntersectionObserver((entries) => {
      if (entries.at(-1)!.isIntersecting) {
        held.current = false;
        return setNear(true);
      }
      // What holds the focus stays, however far it is scrolled, until the focus leaves it.
      if (node.contains(document.activeElement)) held.current = true;
      else release(node);
    }, { root: node.closest('.page'), rootMargin: NEAR });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const onBlur = ({ currentTarget, relatedTarget }: FocusEvent<HTMLElement>) => {
    // The window losing the focus leaves it where it was in the page.
    if (held.current && !currentTarget.contains(relatedTarget) && !currentTarget.contains(document.activeElement)) release(currentTarget);
  };
  return <div ref={frame} className="tree-fields" onBlur={onBlur} style={near && drawn ? undefined : { minHeight: height.current }}>
    {near && <Fields {...props} onDrawn={onDrawn} />}
  </div>;
}

function RecordBranch({ row, open, toggle, leaving, ...where }: BranchProps & { open: boolean; toggle: () => void; leaving: () => void }) {
  const view = { kind: 'factories' as const, factory: where.factory, section: 'data' as const, item: where.collection, record: row.id };
  const link = linkTo((newTab) => { if (!newTab) leaving(); openView(view, newTab); }, view);
  return <div className="tree-record" role="group" aria-label={row.id}>
    <div className="tree-head">
      <button type="button" className="tree-key" aria-expanded={open} aria-label={`${open ? 'Collapse' : 'Expand'} ${row.id}`} onClick={toggle}>
        <FoldChevron open={open} /><span><RecordName id={row.id} />:</span> {open ? '{' : '{…}'}
      </button>
      {row.notSynced !== undefined && <small className="sync-status" title={row.notSynced}><TriangleAlert aria-hidden />Not synced</small>}
      <a className="link-button" data-record={row.id} aria-label={`Open record ${row.id}`} {...link}>Open record<ArrowRight aria-hidden /></a>
    </div>
    {open && <NearFields {...where} row={row} />}
  </div>;
}

export function CollectionTree({ rows, total, busy, leaving, ...where }: Where & {
  rows: readonly StoreRow[];
  /** How many records the search and filter find, drawn or not. */
  total: number;
  busy: boolean;
  /** Called as a record opens on its own page, to come back to this place. */
  leaving: () => void;
}) {
  const [opened, setOpen] = useOpenedRecords(`${where.remembered}treeOpen`, rows.slice(0, 1).map(({ id }) => id));
  const ids = rows.map(({ id }) => id);
  const closed = ids.filter((id) => !opened.has(id));
  const next = closed.slice(0, LISTING_PAGE);
  return <div className="collection-tree" aria-busy={busy}>
    <div className="tree-tools">
      {rows.length < total && <span>{rows.length.toLocaleString()} of {total.toLocaleString()} shown</span>}
      <div>
        <button type="button" className="link-button" disabled={!next.length} onClick={() => setOpen(next, true)}>{closed.length > next.length ? `Expand next ${next.length}` : 'Expand records'}</button>
        <button type="button" className="link-button" disabled={closed.length === ids.length} onClick={() => setOpen(ids, false)}>Collapse records</button>
      </div>
    </div>
    <div className="tree-document" role="group" aria-label={where.collection}>
      {'{'}
      <div className="tree-branches">
        {rows.map((row) => <RecordBranch key={row.id} {...where} row={row} open={opened.has(row.id)} toggle={() => setOpen([row.id], !opened.has(row.id))} leaving={leaving} />)}
      </div>
      {'}'}
    </div>
  </div>;
}
