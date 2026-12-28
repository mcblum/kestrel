// Which records of a collection are open in a list, by id: remembered with the page's other choices, the ones opened
// last. The table's rows and the collection's tree each keep their own.
import { useCallback, useRef, useState } from 'react';
import { useRemembered } from '../remembered.ts';

/** The most opened records remembered for one collection; any number are open while it is shown. */
const OPENED_KEPT = 300;

const idsIn = (saved: string): string[] => {
  try {
    const value: unknown = JSON.parse(saved);
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
};

export type SetOpen = (ids: readonly string[], open: boolean) => void;

/** `first`: what is open until the user opens or closes one. */
export function useOpenedRecords(key: string, first: readonly string[] = []): [ReadonlySet<string>, SetOpen] {
  const [saved, save] = useRemembered(key, JSON.stringify(first));
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set(idsIn(saved)));
  // Two presses before the next drawing each start from what the other left.
  const now = useRef(opened);
  const setOpen = useCallback<SetOpen>((which, open) => {
    const others = [...now.current].filter((id) => !which.includes(id));
    now.current = new Set(open ? [...others, ...which] : others);
    setOpened(now.current);
    save(JSON.stringify([...now.current].slice(-OPENED_KEPT)));
  }, [save]);
  return [opened, setOpen];
}
