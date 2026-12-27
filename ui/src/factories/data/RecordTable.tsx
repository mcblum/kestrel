// The rows of a collection: its plain fields as columns, or, where any record holds a list or an object, each record's
// JSON in a line or two that opens in place. Which it is, the columns and every row's text are the server's (StorePageView).
import { memo, useMemo } from 'react';
import { ChevronRight, TriangleAlert } from 'lucide-react';
import type { StorePageView, StoreRow } from '@kestrel/factories';
import { Listing } from '../../components/Listing.tsx';
import { ListingCheckbox, rangeClick, rowClick, type RowSelection } from '../../components/ListingSelection.tsx';
import { openView } from '../../route.ts';
import { useMinuteNow } from '../../useNow.ts';
import { ago } from '../floorModel.ts';
import { linkTo } from '../links.ts';
import { STACKED_PX } from './listPlace.ts';
import { opens, RecordJson } from './RecordJson.tsx';
import { RecordName } from './RecordName.tsx';
import { when } from './RecordPage.tsx';
import { tableFit, WIDE_PX } from './tableFit.ts';

/** An id longer than this gets a wider column. */
const LONG_ID_CHARS = 20;
/** The most records opened by one press: each is a tree to read and draw, and hundreds hold the page for seconds. */
const EXPAND_MAX = 100;

interface Where { factory: string; collection: string; focus: string; folds: string }
type RowProps = Where & {
  row: StoreRow; documents: boolean; columns: readonly string[]; sync: boolean; stacked: boolean; wide: boolean; open: boolean; now: number;
  setOpen: (ids: readonly string[], open: boolean) => void;
  /** Called as a record opens, to come back to this place. */
  leaving: () => void;
} & RowSelection;

const Row = memo(function Row({ row, documents, columns, sync, stacked, wide, open, now, setOpen, leaving, checked, toggle, factory, collection, focus, folds }: RowProps) {
  const view = { kind: 'factories' as const, factory, section: 'data' as const, item: collection, record: row.id };
  const link = linkTo((newTab) => { if (!newTab) leaving(); openView(view, newTab); }, view);
  const json = documents && <RecordJson preview={row.preview} deep={wide} open={open && opens(row.preview)} toggle={() => setOpen([row.id], !open)}
    factory={factory} collection={collection} id={row.id} version={row.revision} focus={focus} folds={folds} />;
  const status = sync && row.notSynced !== undefined && <small className="sync-status" title={row.notSynced}><TriangleAlert aria-hidden />Not synced</small>;
  return <tr className={checked ? 'chosen' : ''} onClick={(event) => rowClick(event, row.id, { checked, toggle })}>
    <td><ListingCheckbox id={row.id} label={row.id} checked={checked} toggle={toggle} /></td>
    <td className="record-id">
      <span onClickCapture={(event) => rangeClick(event, row.id, toggle)}>
        <a title={row.id} data-record={row.id} {...link}><b><RecordName id={row.id} /></b><ChevronRight aria-hidden /></a>
      </span>
      {columns.length > 0 && <small className="record-first">{row.cells?.[0] ?? '—'}</small>}
      {stacked && status}
      {stacked && json}
    </td>
    {documents && !stacked && <td>{json}</td>}
    {columns.map((path, at) => <td key={path} className={`record-col-${at}`} title={row.cells?.[at] ?? undefined}><span className="record-text">{row.cells?.[at] ?? '—'}</span></td>)}
    {sync && !stacked && <td className="record-sync">{status}</td>}
    <td className="record-changed"><time dateTime={new Date(row.changedAt).toISOString()} title={when(row.changedAt)}>{ago(row.changedAt, now)}</time></td>
  </tr>;
});

export function RecordTable({ page, rows, label, busy, width, opened, setOpen, picked, toggle, leaving, ...where }: Where & {
  page: StorePageView;
  rows: readonly StoreRow[];
  /** A path as the table names it. */
  label: (path: string) => string;
  busy: boolean;
  /** The list's own (useListPlace). */
  width: number;
  opened: ReadonlySet<string>;
  setOpen: (ids: readonly string[], open: boolean) => void;
  picked: ReadonlySet<string>;
  toggle: RowSelection['toggle'];
  leaving: () => void;
}) {
  const now = useMinuteNow();
  const { documents } = page;
  const stacked = width < STACKED_PX;
  const wide = width >= WIDE_PX;
  const fit = useMemo(() => tableFit(width, page), [width, page]);
  const { columns } = fit;
  const sync = page.unsynced > 0;
  const foldable = rows.filter((row) => opens(row.preview)).map(({ id }) => id);
  const expandable = foldable.slice(0, EXPAND_MAX);
  const allOpen = expandable.length > 0 && expandable.every((id) => opened.has(id));
  const open = foldable.filter((id) => opened.has(id));
  const long = columns.find((path) => page.long.includes(path));
  const expand = foldable.length > 1 && <button type="button" className="link-button" onClick={() => setOpen(allOpen ? open : expandable, !allOpen)}>
    {allOpen ? `Collapse ${open.length} rows` : `Expand ${expandable.length < foldable.length ? 'first ' : ''}${expandable.length} rows`}
  </button>;
  const className = ['record-table', documents && 'documents', stacked && 'stacked', wide && 'wide', page.idChars > LONG_ID_CHARS && 'long-ids', open.length > 0 && 'some-open'].filter(Boolean).join(' ');
  return <Listing className={className} aria-label={where.collection} aria-busy={busy}>
    <thead><tr>
      <th className="record-check"><span className="visually-hidden">Selected</span></th>
      <th className="record-id" style={{ width: fit.id }}><div className="record-heading"><span>Record ID</span>{stacked && expand}</div></th>
      {documents && !stacked && <th><div className="record-heading"><span title={where.focus || undefined}>{where.focus ? label(where.focus) : 'JSON preview'}</span>{expand}</div></th>}
      {columns.map((path, at) => <th key={path} className={`record-col-${at}${path === long ? ' long' : ''}`} title={label(path)} style={{ width: fit.fields?.[at] }}>{label(path)}</th>)}
      {sync && !stacked && <th className="record-sync">Sync</th>}
      <th className="record-changed">Changed</th>
    </tr></thead>
    <tbody>{rows.map((row) => <Row key={row.id} {...where} row={row} documents={documents} columns={columns} sync={sync} stacked={stacked} wide={wide} open={opened.has(row.id)} now={now}
      setOpen={setOpen} leaving={leaving} checked={picked.has(row.id)} toggle={toggle} />)}</tbody>
  </Listing>;
}
