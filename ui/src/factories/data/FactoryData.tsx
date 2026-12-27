// A factory's Data page (docs/designs/factories.md, section 15; design/factory-data): the collections of its store, one
// of them listed, and one record, read or edited. The store is read on this computer, which holds the account's copy of it,
// so the page is the same on every computer of the account.
import { useEffect, useRef } from 'react';
import { Plus, TriangleAlert } from 'lucide-react';
import { STORE_NAMES_UNKNOWN } from '@kestrel/agent-contract/factories';
import type { FactorySummary, StoreCollectionsView } from '@kestrel/factories';
import { openView } from '../../route.ts';
import { Floor } from '../Floor.tsx';
import { linkTo } from '../links.ts';
import { readChoice, rememberChoice } from '../remembered.ts';
import { NewCollection } from './EditRecord.tsx';
import { ReadFailed } from './ReadFailed.tsx';
import { RecordList } from './RecordList.tsx';
import { useCollections } from './storeData.ts';
import './factory-data.css';

function Collections({ factory, view, collection, record, edit }: { factory: string; view: StoreCollectionsView; collection: string | undefined; record: string | undefined; edit: boolean }) {
  const { collections, notice } = view;
  const key = `${factory}.data.collection`;
  const kept = readChoice(key);
  const making = edit && collection === undefined;
  const name = making ? undefined : collection ?? (collections.some((each) => each.name === kept) ? kept : collections[0]?.name);
  useEffect(() => { if (name) rememberChoice(key, name); }, [key, name]);
  const said = notice !== undefined && <div className="notice data-notice" role="status"><TriangleAlert aria-hidden /><div><strong>Some records can’t be read here</strong><p>{notice} Where this computer has an older copy of one, that copy is shown, marked Not synced. The rest are missing from counts, search and exports.{view.namesUnknown && ' Until then, no new collection can be made here.'}</p></div></div>;
  const newCollection = (className: string) => <button type="button" className={className} disabled={view.namesUnknown} title={view.namesUnknown && STORE_NAMES_UNKNOWN}
    onClick={() => openView({ kind: 'factories', factory, section: 'data', edit: true })}><Plus aria-hidden />New collection</button>;
  if (!making && (!name || (!collections.length && record === undefined && !edit))) return <>{said}<div className="empty-quiet" role="status">
    <p className="empty-quiet-title">{notice === undefined ? 'No collections yet' : 'No collections can be read here'}</p>
    {notice === undefined && <p>A collection appears when a workflow, agent or script writes its first record to this factory’s store, or when you make one.</p>}
    {newCollection('secondary-button small')}
  </div></>;
  return <>{said}<div className="teams data-store">
    <nav className="project-list" aria-label="Collections">
      <div className="rail-label">Collections · {collections.length}</div>
      {collections.map((each) => {
        const at = { kind: 'factories' as const, factory, section: 'data' as const, item: each.name };
        return <a key={each.name} className={each.name === name ? 'on' : ''} aria-current={each.name === name ? 'page' : undefined} title={each.name} {...linkTo((newTab) => openView(at, newTab), at)}>
          <span>{each.name}</span><small>{each.count.toLocaleString()}</small>
        </a>;
      })}
      {newCollection('link-button collection-new')}
    </nav>
    {making ? <div className="records"><NewCollection factory={factory} collections={collections} namesUnknown={view.namesUnknown === true} remembered={`${factory}.data.+.`} /></div>
      : name && <RecordList key={name} factory={factory} collection={name} collections={collections.some((each) => each.name === name) ? collections : [{ name, count: 0, changedAt: 0 }, ...collections]} newCollection={newCollection('link-button collection-new')} unmade={view.namesUnknown === true && !collections.some((each) => each.name === name)} record={record} edit={edit} />}
  </div></>;
}

export function FactoryData({ f, collection, record, edit }: { f: FactorySummary; collection: string | undefined; record: string | undefined; edit: boolean }) {
  const { value, refresh } = useCollections(f.id);
  // An open editor holds what was typed, so a later read that fails or waits must not take the page from under it.
  const last = useRef(value);
  const readable = value.state === 'ready' && value.value.location !== 'waiting';
  useEffect(() => { if (readable) last.current = value; }, [readable, value]);
  const held = edit && !readable && last.current.state === 'ready' ? last.current : value;
  const local = held.state === 'ready' && held.value.location === 'local';
  return <Floor factory={f} section="data" crumb="Data" title="Data" className="factory-data" line={local ? 'This factory keeps its data on this computer.' : null}>
    {held.state === 'loading' ? <p role="status" className="note">Loading collections…</p>
      : held.state === 'unavailable' ? <ReadFailed what="this factory’s data" reason={held.reason} again={refresh} />
      : held.value.location === 'waiting' ? <p role="status" className="note">This computer hasn’t read your account yet. Collections will appear after the first sync.</p>
      : <Collections factory={f.id} view={held.value} collection={collection} record={record} edit={edit} />}
  </Floor>;
}
