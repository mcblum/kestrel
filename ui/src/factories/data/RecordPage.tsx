// One record of a factory's store, whole: when it was made and changed, who wrote it last, whether it has synced, and
// its fields as a tree or as JSON. Edited in EditRecord.tsx, deleted from here.
import { Suspense } from 'react';
import { ArrowLeft, Pencil, Trash2, TriangleAlert } from 'lucide-react';
import { STORE_UPDATE_NEEDED } from '@kestrel/agent-contract/factories';
import { storeEntries, type StoreFullRecord } from '@kestrel/factories';
import { openView } from '../../route.ts';
import '../../styles/markdown.css';
import { CodeFrame } from '../../components/CodeBlock.tsx';
import { PageSection } from '../../components/PageSection.tsx';
import { PageHeaderTab } from '../../pages/PageHeader.tsx';
import { To } from '../Floor.tsx';
import { useRemembered } from '../remembered.ts';
import { ReadFailed } from './ReadFailed.tsx';
import { JsonTree } from './RecordJson.tsx';
import { RecordName } from './RecordName.tsx';
import { useStoreRecord } from './storeData.ts';
import { useDeletion } from './useDeletion.tsx';

const VIEWS = ['JSON', 'Tree'];
export const when = (at: number): string => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' });

/** A newer Kestrel changed it: what is here is not all of it, so nothing may be written over it or deleted from here. */
export const locked = ({ sync }: StoreFullRecord): boolean => sync.state === 'not-synced' && sync.reason === STORE_UPDATE_NEEDED;

/** Back to the collection's list, or with none to the page's first. */
export function BackToRecords({ factory, collection }: { factory: string; collection: string | undefined }) {
  return <To className="link-button record-back" view={{ kind: 'factories', factory, section: 'data', ...(collection === undefined ? {} : { item: collection }) }}><ArrowLeft aria-hidden />Back to {collection ?? 'Data'}</To>;
}

export function RecordPage({ factory, collection, id, remembered }: { factory: string; collection: string; id: string; /** The prefix this collection's choices are remembered under. */ remembered: string }) {
  const { value: held, refresh } = useStoreRecord(factory, collection, id);
  const [view, setView] = useRemembered(`${remembered}view`, 'JSON', (saved) => VIEWS.includes(saved));
  const deletion = useDeletion(factory, collection, ({ deleted, gone }) => { if (deleted + gone.length) openView({ kind: 'factories', factory, section: 'data', item: collection }); });
  const back = <BackToRecords factory={factory} collection={collection} />;
  if (held.state === 'loading') return <>{back}<p role="status" className="note">Loading record…</p></>;
  if (held.state === 'unavailable') return <>{back}<ReadFailed what="this record" reason={held.reason} again={refresh} /></>;
  const { record, notice } = held.value;
  if (!record) return <>{back}<div className="empty-quiet" role="status">
    <p className="empty-quiet-title">{notice ? 'This record can’t be read here.' : 'This record is no longer here.'}</p>
    <p>{notice ?? `${id} was deleted from ${collection}, or the link is wrong.`}</p>
  </div></>;
  const readOnly = locked(record);
  const why = readOnly ? { disabled: true, title: STORE_UPDATE_NEEDED, 'aria-describedby': 'record-not-synced' } : {};
  const json = JSON.stringify(record.fields, null, 2);
  const source = <div className="prose"><CodeFrame lang="json" code={json} /></div>;
  return <>
    {record.sync.state === 'not-synced' && <div id="record-not-synced" className="notice data-notice" role="status">
      <TriangleAlert aria-hidden /><div><strong>Not synced</strong><p>{record.sync.reason}</p></div>
    </div>}
    {back}
    <PageSection title={<RecordName id={record.id} />} headingAction={<span className="record-actions">
      <button type="button" className="secondary-button small" {...why} onClick={() => deletion.ask([[record.id, record.revision]])}><Trash2 aria-hidden />Delete</button>
      <button type="button" className="primary-button small record-edit" {...why} onClick={() => openView({ kind: 'factories', factory, section: 'data', item: collection, record: id, edit: true })}><Pencil aria-hidden />Edit record</button>
    </span>}>
      <dl className="record-facts">
        <dt>Created</dt><dd>{when(record.madeAt)}</dd>
        <dt>Last changed</dt><dd>{when(record.changedAt)}</dd>
        <dt>Last written by</dt><dd>{record.writer}</dd>
      </dl>
    </PageSection>
    {storeEntries(record.fields).length === 0 ? source : <div className="record-document">
      <div className="local-tabs" role="group" aria-label="Record view">
        {VIEWS.map((name) => <PageHeaderTab key={name} label={name} selected={view === name} aria-pressed={view === name} onClick={() => setView(name)} />)}
      </div>
      {view === 'JSON' ? source : <Suspense fallback={<p role="status" className="note">Loading record…</p>}>
        <JsonTree key={record.id} value={record.fields} store={`${remembered}folds`} record={record.id} place="page" />
      </Suspense>}
    </div>}
    {deletion.dialog}
  </>;
}
