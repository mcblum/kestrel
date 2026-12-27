// Deleting records of a factory's store: exactly the ones named in the confirmation, each only as it was when it was
// read. What was not deleted is said, never counted as done.
import { useState, type ReactNode } from 'react';
import type { StoreDeleteAnswer } from '@kestrel/factories';
import { act, actions } from '../../store.ts';
import { DeleteDialog } from './RecordDialogs.tsx';
import { deleteRecords, revisionsOf, unreached, useCollections, type Revision } from './storeData.ts';

const were = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** What to say when some were left, or null when every one was deleted. */
export function deletionLeft(asked: number, { deleted, gone, changed, unreadable }: StoreDeleteAnswer): string | null {
  if (deleted === asked) return null;
  return [
    deleted ? `Deleted ${deleted.toLocaleString()} of ${asked.toLocaleString()} records.` : asked === 1 ? 'Record not deleted.' : 'No records deleted.',
    changed.length && `${were(changed.length, 'changed after you read it and was kept. Check it', 'changed after you read them and were kept. Check them')}, then delete again.`,
    gone.length && `${were(gone.length, 'was', 'were')} already deleted.`,
    unreadable.length && `${were(unreadable.length, 'was', 'were')} written by a newer version of Kestrel and can’t be deleted here. Update Kestrel on this computer.`,
  ].filter(Boolean).join(' ');
}

export function useDeletion(factory: string, collection: string, done: (answer: StoreDeleteAnswer, asked: readonly string[]) => void): {
  /** Confirms deleting these, as they were read. */
  ask: (records: readonly Revision[], gone?: number) => void;
  /** Reads these as they are now, then confirms those still `wanted` by then. */
  askFor: (ids: readonly string[], wanted: (id: string) => boolean) => Promise<void>;
  dialog: ReactNode;
} {
  const [asked, setAsked] = useState<{ records: readonly Revision[]; gone: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const { value: held } = useCollections(factory);
  // With records here that cannot be read, no count says that these are all of them.
  const count = held.state === 'ready' && held.value.notice === undefined ? held.value.collections.find(({ name }) => name === collection)?.count : undefined;
  const ask = (records: readonly Revision[], gone = 0) => setAsked({ records, gone });
  const confirm = async () => {
    if (!asked) return;
    setBusy(true);
    actions.clearError();
    const answer = await act(() => deleteRecords(factory, collection, asked.records).catch((error: unknown) => {
      // An answer that never came may be of a deletion that was done.
      throw unreached(error) ? new Error('Couldn’t reach the store, so Kestrel can’t say whether anything was deleted. Check the list, then try again.') : error;
    }));
    setBusy(false);
    setAsked(null);
    if (!answer) return;
    const left = deletionLeft(asked.records.length, answer);
    if (left) actions.showError(left);
    done(answer, asked.records.map(([id]) => id));
  };
  return {
    ask,
    askFor: async (ids, wanted) => {
      await act(async () => {
        const records = await revisionsOf(factory, collection, ids);
        if (records.length) {
          const kept = records.filter(([id]) => wanted(id));
          return kept.length ? ask(kept, ids.length - records.length) : undefined;
        }
        actions.showError(ids.length === 1 ? 'That record was already deleted.' : 'Those records were already deleted.');
        done({ deleted: 0, gone: [...ids], changed: [], unreadable: [] }, ids);
      });
    },
    dialog: asked && <DeleteDialog collection={collection} ids={asked.records.map(([id]) => id)} gone={asked.gone} last={count !== undefined && asked.records.length >= count} busy={busy} close={() => setAsked(null)} confirm={() => void confirm()} />,
  };
}
