// What a person is asked while changing a factory's records: which version to keep when the record changed under them,
// and whether to delete.
import type { ReactNode } from 'react';
import { GitCompare, Trash2 } from 'lucide-react';
import type { StoreRecord } from '@kestrel/agent-contract/factories';
import type { StoreFields } from '@kestrel/factories';
import '../../styles/markdown.css';
import '../../styles/pull-request.css';
import { CodeFrame } from '../../components/CodeBlock.tsx';
import { DialogShell } from '../../components/DialogShell.tsx';
import './record-editor.css';

const EYEBROW = 'Factory data';
/** The most ids a deletion lists; past it, how many more. */
const LISTED = 20;

const fieldOf = (fields: StoreFields, name: string): ReactNode =>
  (Object.hasOwn(fields, name) ? <CodeFrame lang="json" code={JSON.stringify(fields[name], null, 2)} /> : <p className="record-removed">Removed</p>);

export function ConflictDialog({ latest, draft, names, busy, close, useLatest, saveMine }: {
  latest: StoreRecord;
  draft: StoreFields;
  /** The fields changed in both. */
  names: readonly string[];
  busy: boolean;
  close: () => void;
  useLatest: () => void;
  saveMine: () => void;
}) {
  return <DialogShell icon={<GitCompare size={18} />} eyebrow={EYEBROW} title="This record changed" className="record-dialog record-conflict" busy={busy} focusClose closeLabel="Keep editing" onClose={close}
    actions={<>
      <button type="button" disabled={busy} onClick={useLatest}>Use latest</button>
      <button type="button" className="pr-merge-confirm" disabled={busy} onClick={saveMine}>{busy ? 'Saving…' : 'Save mine'}</button>
    </>}>
    <p className="worktree-summary">{latest.writer} updated <strong>{latest.id}</strong> while you were editing.</p>
    <p className="worktree-summary">Saving your version replaces {names.length === 1 ? 'the whole field' : 'each field'} below, including nested values. Other fields keep their latest changes.</p>
    <div className="record-compare">
      {names.map((name) => <section key={name} aria-label={name}>
        <h3>{name}</h3>
        <div>
          <div className="prose"><span>Latest in store</span>{fieldOf(latest.fields, name)}</div>
          <div className="prose"><span>Your draft</span>{fieldOf(draft, name)}</div>
        </div>
      </section>)}
    </div>
  </DialogShell>;
}

/** The record was deleted while it was being edited. It is not made again from here: only a new record is made on purpose. */
export function DeletedDialog({ id, collection, replaced, close }: { id: string; collection: string; /** Another record has its ID by now. */ replaced: boolean; close: () => void }) {
  return <DialogShell icon={<Trash2 size={18} />} eyebrow={EYEBROW} title={replaced ? 'This record was replaced' : 'This record was deleted'} className="record-dialog" busy={false} focusClose closeLabel="Keep editing" onClose={close} actions={null}>
    <p className="worktree-summary"><strong>{id}</strong> was deleted from <strong>{collection}</strong> while you were editing{replaced && ', and another record was made with its ID'}, so your changes were not saved.</p>
    <p className="worktree-summary">Your draft is still here. To keep it, copy its JSON into a new record.</p>
  </DialogShell>;
}

export function DeleteDialog({ collection, ids, gone, last, busy, close, confirm }: {
  collection: string;
  ids: readonly string[];
  /** How many more were picked but are no longer there. */
  gone: number;
  /** They are all the collection has. */
  last: boolean;
  busy: boolean;
  close: () => void;
  confirm: () => void;
}) {
  const one = ids.length === 1;
  const label = one ? 'Delete record' : `Delete ${ids.length.toLocaleString()} records`;
  return <DialogShell icon={<Trash2 size={18} />} eyebrow={EYEBROW} title={`${label}?`} className="record-dialog" danger busy={busy} focusClose onClose={close}
    actions={<button type="button" className="pr-merge-confirm worktree-discard" disabled={busy} onClick={confirm}>{busy ? 'Deleting…' : label}</button>}>
    <p className="worktree-summary">This permanently removes {one ? 'this record' : 'these records'} from <strong>{collection}</strong> for everyone who uses the factory.</p>
    <ul className="worktree-commits" tabIndex={ids.length > 8 ? 0 : undefined} aria-label="Records to delete">
      {ids.slice(0, LISTED).map((id) => <li key={id}>{id}</li>)}
      {ids.length > LISTED && <li className="worktree-more">and {(ids.length - LISTED).toLocaleString()} more</li>}
    </ul>
    {gone > 0 && <p className="worktree-summary">{gone.toLocaleString()} more you selected {gone === 1 ? 'was' : 'were'} already deleted.</p>}
    {last && <p className="worktree-summary">{one ? 'This is the last record' : 'These are all the records'} in <strong>{collection}</strong>, so the collection goes too.</p>}
    {!one && <p className="worktree-summary">A record that changes before you confirm is kept.</p>}
    <p className="worktree-warning">This can’t be undone.</p>
  </DialogShell>;
}
