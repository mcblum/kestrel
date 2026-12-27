// Select all N on a factory's Data page: every record the filters shown find, drawn or not. It is offered only while the
// rows drawn are the answer to those filters, and until every one of those records is picked; records picked under
// another filter say nothing of that.
import { useEffect, useRef, useState } from 'react';
import type { StoreBrowseQuery, StorePageView } from '@kestrel/factories';
import { act } from '../../store.ts';
import { matchingIds } from './storeData.ts';

export function useSelectMatching({ factory, collection, query, mark, page, settled, shown, picked, select }: {
  factory: string;
  collection: string;
  query: StoreBrowseQuery;
  /** Moves whenever the store may hold something else. */
  mark: string;
  page: StorePageView | null;
  /** The page is the answer to the search and filters as they are shown. */
  settled: boolean;
  /** The rows drawn. */
  shown: readonly string[];
  picked: ReadonlySet<string>;
  select: (ids: readonly string[]) => void;
}): { count: number; run: () => void } | null {
  const now = JSON.stringify([query, mark]);
  const [found, setFound] = useState<{ at: string; ids: readonly string[] } | null>(null);
  const current = useRef<string | null>(null);
  const asked = settled ? JSON.stringify(query) : null;
  useEffect(() => { current.current = asked; }, [asked]);
  /** Moves whenever something picked is no longer: a Select all still on its way then would pick it again. */
  const dropped = useRef(0);
  const before = useRef(picked);
  useEffect(() => {
    if ([...before.current].some((id) => !picked.has(id))) dropped.current++;
    before.current = picked;
  }, [picked]);

  const more = settled && page !== null && shown.length > 0 && page.matched > shown.length && shown.every((id) => picked.has(id));
  // Fewer picked than match: some are not. Otherwise only their ids can tell.
  const unclear = more && picked.size >= page.matched && found?.at !== now;
  useEffect(() => {
    if (!unclear) return;
    let wanted = true;
    // Unanswered, Select all stays: pressing it again picks nothing new.
    void matchingIds(factory, collection, query).then((ids) => { if (wanted) setFound({ at: now, ids }); }, () => undefined);
    return () => { wanted = false; };
  }, [unclear, factory, collection, query, now]);

  if (!more || (found?.at === now && found.ids.every((id) => picked.has(id)))) return null;
  return {
    count: page.matched,
    run: () => void act(async () => {
      const since = dropped.current;
      const ids = await matchingIds(factory, collection, query);
      // Another search or filter is shown by now, or something was unpicked: these are not what is wanted any more.
      if (current.current !== asked || dropped.current !== since) return;
      setFound({ at: now, ids });
      select(ids);
    }),
  };
}
