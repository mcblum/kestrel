// A record's JSON under its row in the table: one line or two of it, folded, and the tree in its place, opened.
import { Fragment, lazy, Suspense, type ReactNode } from 'react';
import { storeValueAt, type StorePreview, type StorePreviewText } from '@kestrel/factories';
import '../../styles/artifacts-library.css';
import '../../styles/code-tokens.css';
import { FoldToggle } from '../../components/SidebarRowParts.tsx';
import { useOpenRecord } from './storeData.ts';

export const JsonTree = lazy(() => import('./JsonTree.tsx'));

const token = (value: { string: boolean }) => (value.string ? 'tok-string' : 'tok-constant');
const BRACKETS = { array: ['[', ']'], object: ['{', '}'] } as const;

function Entries({ preview, deep }: { preview: Exclude<StorePreview, { kind: 'value' }>; deep: boolean }) {
  const [start, end] = BRACKETS[preview.kind];
  return <>
    {start}
    {preview.entries.map(({ key, value }, at) => <Fragment key={key}>
      {at > 0 && ', '}
      {preview.kind === 'object' && <><span className="tok-name">{JSON.stringify(key)}</span>: </>}
      <Entry value={value} deep={deep} />
    </Fragment>)}
    {preview.more && ', …'}
    {end}
  </>;
}

const Entry = ({ value, deep }: { value: StorePreviewText; deep: boolean }) => (deep && value.inside ? <Entries preview={value.inside} deep />
  : <span className={/^[[{]/.test(value.text) && !value.string ? undefined : token(value)}>{value.text}</span>);

const Summary = ({ preview, deep }: { preview: StorePreview; deep: boolean }) => (preview.kind === 'value' ? <code className={token(preview)}>{preview.text}</code>
  : <code><Entries preview={preview} deep={deep} /></code>);

/** A preview with something in it to open. */
export const opens = (preview: StorePreview | undefined): boolean => preview !== undefined && preview.kind !== 'value' && preview.entries.length > 0;

interface OpenedProps {
  factory: string;
  collection: string;
  id: string;
  /** Changes when the row's record does. */
  version: string;
  focus: string;
  folds: string;
  /** What is drawn until the record is here. */
  waiting: ReactNode;
}

function Opened({ factory, collection, id, version, focus, folds, waiting }: OpenedProps) {
  const held = useOpenRecord(factory, collection, id, version);
  if (!held) return waiting;
  if (held.state === 'unavailable') return <p role="alert">Couldn’t read this record. {held.reason}</p>;
  const value = held.state === 'ready' && held.value.record ? storeValueAt(held.value.record.fields, focus) : undefined;
  if (value === undefined) return waiting;
  return <Suspense fallback={waiting}><JsonTree value={value} store={folds} record={`${id}${focus}`} place="row" /></Suspense>;
}

export function RecordJson({ preview, deep, open, toggle, ...opened }: { preview: StorePreview | undefined; /** There is room for what is nested in it. */ deep: boolean; open: boolean; toggle: () => void } & Omit<OpenedProps, 'waiting'>) {
  if (!preview) return <span className="record-json">—</span>;
  const line = <span className="record-text"><Summary preview={preview} deep={deep} /></span>;
  if (!opens(preview)) return <div className="record-json"><span className="record-json-body">{line}</span></div>;
  return <div className={open ? 'record-json opened' : 'record-json'}>
    <FoldToggle open={open} toggle={toggle} label={`JSON for ${opened.id}`} />
    {open ? <div className="record-json-body" role="group" aria-label={`JSON for ${opened.id}`} onClick={(event) => event.stopPropagation()}><Opened {...opened} waiting={line} /></div>
      : <span className="record-json-body">{line}</span>}
  </div>;
}
