// One record of a factory's store being edited, or a new one made (docs/designs/factories.md, section 15, "Editing a
// record"). A draft is held here until Save sends the top-level fields it changed and no others, for the record as it
// was read; one that changed or was deleted meanwhile is the person's to decide, and the draft stays as it is.
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { STORE_NAME_MAX, STORE_NAMES_UNKNOWN, storeName, type StoreCollection } from '@kestrel/agent-contract/factories';
import { readStoreSource, rebaseStoreDraft, storeDraftOverlaps, storeDraftWrite, storeFieldChanges, storeSourceText, type StoreFieldChange, type StoreFields, type StoreRead } from '@kestrel/factories';
import { PageSection } from '../../components/PageSection.tsx';
import { SaveBar } from '../../components/SaveBar.tsx';
import { openView } from '../../route.ts';
import { actions, messageFor } from '../../store.ts';
import { useDraft } from '../../unsaved.ts';
import { ConflictDialog, DeletedDialog } from './RecordDialogs.tsx';
import { RecordDraft, type DraftText } from './RecordDraft.tsx';
import { BackToRecords, locked, RecordPage } from './RecordPage.tsx';
import { rereadCollections, rereadRecord, unreached, useStoreRecord, writeRecord } from './storeData.ts';
import type { OpenEdit } from './treeEditing.ts';
import './record-editor.css';

interface Place { factory: string; /** Undefined while a new one is named. */ collection: string | undefined; /** The prefix this collection's choices are remembered under. */ remembered: string }
/** The record a draft was begun from: its fields, and its revision (null: there is none yet). */
interface Base { fields: StoreFields; revision: string | null; /** When the record was made: one with its ID made at another time is another record. */ madeAt?: number }

const NAMES = `Use up to ${STORE_NAME_MAX} letters, digits, hyphens or underscores.`;
const KIND = { added: 'Added', changed: 'Changed', removed: 'Removed' };
/** How many times one press of Save follows a record that keeps changing in fields the draft leaves alone. */
const TRIES = 5;

/** What the bar says of the draft: each field by name, or how many when that would not fit. */
export function changesInWords(changes: readonly StoreFieldChange[]): string {
  const words = changes.map(({ name, kind }) => `${KIND[kind]} ${name}`).join(' · ');
  return changes.length > 3 || words.length > 64 ? `${changes.length} ${changes.length === 1 ? 'field' : 'fields'} changed` : words;
}

const waiting = ({ op, problem }: OpenEdit): string =>
  problem ?? (op === 'rename' ? 'Press Enter to apply the name, or Escape to cancel it.' : 'Apply this edit with ✓ or cancel it.');

const NOT_NAMING = { collections: [], namesUnknown: false };
const UNMADE = { collections: [], namesUnknown: true };

const written = (fields: StoreFields): DraftText => ({ text: storeSourceText(fields), read: { fields } });

export function NewRecord({ unmade, ...place }: Place & { /** The collection has no record here, and may have some that cannot be read. */ unmade: boolean }) {
  return <Editor {...place} naming={unmade ? UNMADE : NOT_NAMING} start={null} live={null} />;
}

/** A new collection: it is there while it has records, so it is made with its first one. */
export function NewCollection({ collections, namesUnknown, ...place }: Omit<Place, 'collection'> & { collections: readonly StoreCollection[]; /** Some records' collections are not known here. */ namesUnknown: boolean }) {
  return <Editor {...place} collection={undefined} naming={{ collections, namesUnknown }} start={null} live={null} />;
}

export function EditRecord({ id, ...place }: Place & { collection: string; id: string }) {
  const { value: held } = useStoreRecord(place.factory, place.collection, id);
  const read = held.state === 'ready' ? held.value.record : null;
  const live = read && !locked(read) ? read : null;
  // Once begun, the editor stays whatever becomes of the record: it holds what was typed.
  const [start, setStart] = useState(live);
  if (!start && live) setStart(live);
  const begun = start ?? live;
  return begun ? <Editor {...place} start={begun} live={live} /> : <RecordPage {...place} id={id} />;
}

function Editor({ factory, collection: given, naming = NOT_NAMING, remembered, start, live }: Place & { naming?: { collections: readonly StoreCollection[]; namesUnknown: boolean }; start: StoreRead | null; /** The record as it is now, while it can be read. */ live: StoreRead | null }) {
  const [id, setId] = useState(start?.id ?? '');
  const [name, setName] = useState('');
  /** The collection already there that the record is to go to after all. */
  const [joined, setJoined] = useState<string | null>(null);
  /** A name the store said is taken, while the list it was not in is still the one held. */
  const [inUse, setInUse] = useState<{ name: string; list: readonly StoreCollection[] } | null>(null);
  const [base, setBase] = useState<Base>(start ?? { fields: {}, revision: null });
  /** The base came with a write's answer, so what was read here before may be older: it is not followed until read again. */
  const [behind, setBehind] = useState(false);
  const rebased = useRef(0);
  const [draft, setDraft] = useState(() => written(base.fields));
  const [open, setOpen] = useState<OpenEdit | null>(null);
  const [saving, setSaving] = useState(false);
  const [taken, setTaken] = useState<string | null>(null);
  const [conflict, setConflict] = useState<StoreRead | null>(null);
  const [deleted, setDeleted] = useState<'gone' | 'replaced' | null>(null);
  const [finished, setFinished] = useState(false);
  /** A write whose answer never came: it may have been stored. */
  const [unsure, setUnsure] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const idField = useRef<HTMLInputElement>(null);
  const statusId = useId();

  const collection = given ?? name;
  const key = `${collection}/${id}`;
  const held = given === undefined ? naming.collections.find((each) => each.name === name) : undefined;
  const there = held !== undefined || (inUse !== null && inUse.name === name && inUse.list === naming.collections);
  const joining = there && joined === name;
  /** It is there, and may not be this draft's own doing: nothing goes to it unless asked to. */
  const exists = there && !joining && !saving && unsure !== key;
  const making = given === undefined && !joining;
  const title = start ? 'Edit record' : making ? 'New collection' : 'New record';
  const what = making ? (name ? `New collection ${name}` : 'New collection') : `New record in ${collection}`;

  const fields = 'fields' in draft.read ? draft.read.fields : null;
  const changes = fields ? storeFieldChanges(base.fields, fields) : [];
  const dirty = open !== null || !fields || changes.length > 0 || (!start && (id !== '' || name !== ''));
  const nameProblem = given !== undefined ? (naming.namesUnknown ? STORE_NAMES_UNKNOWN : null) : joining ? null : !name ? 'Enter a collection name.' : !storeName(name) ? `Invalid collection name. ${NAMES}`
    : exists ? `${name} already exists. Choose another name, or add this record to it.` : naming.namesUnknown ? STORE_NAMES_UNKNOWN : null;
  const idProblem = start ? null : !id ? 'Enter a record ID.' : !storeName(id) ? `Invalid record ID. ${NAMES}`
    : taken === key ? `That ID already exists in ${collection}. Choose a different ID.` : null;
  const problem = open ? waiting(open) : 'problem' in draft.read ? draft.read.problem
    : changes.some(({ name, kind }) => kind !== 'removed' && !storeName(name)) ? `Invalid top-level field name. ${NAMES}` : nameProblem ?? idProblem;

  // Nothing is typed yet: what is edited is the record as it is now.
  if (!dirty && live && !behind && base.revision !== null && live.revision !== base.revision) {
    setBase(live);
    setDraft(written(live.fields));
  }

  const reader = { kind: 'factories' as const, factory, section: 'data' as const, item: collection };
  const read = () => openView({ ...reader, record: id });

  const rebase = (next: Base) => {
    setBase(next);
    setBehind(true);
    const at = ++rebased.current;
    void rereadRecord(factory, collection, id).then(() => { if (at === rebased.current) setBehind(false); });
  };

  /** Writes `mine`, made over `from`; true once the store has it. What stops it is shown, and the draft kept. */
  const write = async (from: Base, mine: StoreFields): Promise<boolean> => {
    const same = (stored: StoreRead) => !storeFieldChanges(stored.fields, mine).length;
    let before = from;
    let next = mine;
    for (let tries = 0; tries < TRIES; tries++) {
      const change = storeDraftWrite(before.fields, next);
      // The store came to say what the draft does, by this draft's own unanswered write or by another's.
      if (start && !Object.keys(change.fields).length && !change.remove.length) return true;
      const answer = await writeRecord(factory, collection, id, { ...change, expect: before.revision, ...(making ? { newCollection: true as const } : {}) }).catch((error: unknown) => {
        if (unreached(error)) setUnsure(key);
        actions.showError(unreached(error) ? 'Couldn’t reach the store. Your edits are still here. Try saving again.' : `Record not saved. ${messageFor(error)}`);
        return null;
      });
      if (!answer) return false;
      if ('saved' in answer) return true;
      if ('exists' in answer) {
        if (answer.exists && unsure === key && same(answer.exists)) return true;
        setUnsure(null);
        setInUse({ name, list: naming.collections });
        return false;
      }
      const latest = answer.changed;
      if (!start) {
        if (latest && unsure === key && same(latest)) return true;
        setTaken(key);
        return false;
      }
      if (!latest || latest.madeAt !== before.madeAt) {
        setDeleted(latest ? 'replaced' : 'gone');
        return false;
      }
      if (storeDraftOverlaps(before.fields, latest.fields, next).length) {
        rebase(before);
        setDraft(written(next));
        setConflict(latest);
        return false;
      }
      next = rebaseStoreDraft(before.fields, latest.fields, next, 'mine');
      before = latest;
    }
    actions.showError('Record not saved. It keeps changing while it is being saved. Try saving again.');
    return false;
  };
  const save = async (from: Base, mine: StoreFields): Promise<boolean> => {
    actions.clearError();
    setSaving(true);
    try {
      const saved = await write(from, mine);
      if (saved) await Promise.all([rereadRecord(factory, collection, id), ...(start ? [] : [rereadCollections(factory)])]);
      return saved;
    } finally {
      setSaving(false);
    }
  };

  const anchor = useDraft({
    what: start ? 'this record' : making ? 'the new collection' : 'the new record', changed: dirty && !finished, problem, save: async () => fields !== null && save(base, fields),
    saved: read, discard: actions.clearError,
  });
  // Saved from the conflict's own question, not the bar: left once the draft above is no longer unsaved.
  useEffect(() => {
    if (finished) read();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finished]);

  useLayoutEffect(() => {
    (root.current?.querySelector<HTMLElement>('input') ?? root.current)?.focus({ preventScroll: true });
  }, []);

  /** The draft made again over the record as it is now. */
  const settle = (latest: StoreRead, kept: 'mine' | 'latest'): StoreFields => {
    const next = rebaseStoreDraft(base.fields, latest.fields, fields ?? {}, kept);
    rebase(latest);
    setDraft(written(next));
    return next;
  };
  const saveMine = async () => {
    if (!conflict) return;
    const next = settle(conflict, 'mine');
    const saved = await save(conflict, next);
    // Changed again meanwhile: `write` put the newer version in its place.
    setConflict((shown) => (shown === conflict ? null : shown));
    if (saved) setFinished(true);
  };

  return <div className="record-editor" ref={root} tabIndex={-1} role="group" aria-label={start ? `Edit ${start.id}` : what}>
    <span ref={anchor} className="draft-anchor" />
    <BackToRecords factory={factory} collection={given} />
    <div className="record-draft" inert={saving}>
      <PageSection title={title}>
        {given === undefined && <div className="record-new-id">
          <label>Collection name
            <input className="form-control" autoComplete="off" autoCapitalize="off" spellCheck={false} value={name} aria-invalid={name !== '' && nameProblem !== null} aria-describedby={`${statusId} ${statusId}-name`} onChange={(event) => setName(event.target.value)} />
          </label>
          <small id={`${statusId}-name`}>{joining ? `This record will be added to ${name}, which is already there.`
            : exists ? (held ? `${name} already has ${held.count.toLocaleString()} ${held.count === 1 ? 'record' : 'records'}.` : `${name} was made while you were typing.`) : `${NAMES} A collection exists only while it has records.`}</small>
          {exists && <button type="button" className="link-button" onClick={() => { setJoined(name); idField.current?.focus(); }}>Add this record to {name}</button>}
        </div>}
        {start ? <dl className="record-facts"><dt>Record ID</dt><dd>{start.id}</dd></dl>
          : <div className="record-new-id">
            <label>Record ID
              <input ref={idField} className="form-control" autoComplete="off" autoCapitalize="off" spellCheck={false} value={id} aria-invalid={id !== '' && idProblem !== null} aria-describedby={statusId} onChange={(event) => setId(event.target.value)} />
            </label>
            <small>{NAMES} You can’t change the ID later.</small>
          </div>}
      </PageSection>
      <RecordDraft draft={draft} setText={(text) => setDraft({ text, read: readStoreSource(text) })} setFields={(next) => setDraft(written(next))} open={open} setOpen={setOpen}
        remembered={`${remembered}${start ? 'edit' : 'new'}.view`} statusId={statusId} />
    </div>
    <SaveBar sticky status={start ? changesInWords(changes) : what} own={{
      label: 'Save record', submit: start ? 'Save changes' : making ? 'Create collection' : 'Create record', idle: start ? 'No changes to save.' : what,
      open: open !== null && open.problem === null, statusId, cancel: () => openView(start ? { ...reader, record: start.id } : given === undefined ? { kind: 'factories', factory, section: 'data' } : reader),
    }} />
    {conflict && fields && <ConflictDialog latest={conflict} draft={fields} names={storeDraftOverlaps(base.fields, conflict.fields, fields)} busy={saving} close={() => setConflict(null)}
      useLatest={() => { settle(conflict, 'latest'); setConflict(null); }} saveMine={() => void saveMine()} />}
    {deleted && start && <DeletedDialog id={start.id} collection={collection} replaced={deleted === 'replaced'} close={() => setDeleted(null)} />}
  </div>;
}
