// Which branches of a record's JSON are folded, remembered per record of a collection. Only the records folded last are
// kept: a collection can hold thousands.
import { useState } from 'react';
import { storeChildPath, storeEntries } from '@kestrel/factories';
import type { StoreValue } from '@kestrel/agent-contract/factories';
import { readChoice, rememberChoice } from '../remembered.ts';

export type JsonPath = readonly (string | number)[];
/** `all`: what Expand all or Collapse all last said of every branch; `at`: branches folded or opened since, by path. */
export interface Folds { all?: boolean; at: Readonly<Record<string, boolean>> }

const NONE: Folds = { at: {} };
const RECORDS_KEPT = 50;

export const pathKey = (path: JsonPath): string => path.reduce<string>((at, key) => storeChildPath(at, String(key)), '');

export const isFolded = (folds: Folds, path: JsonPath, openDepth: number): boolean => folds.at[pathKey(path)] ?? folds.all ?? path.length >= openDepth;

/** Every list and object with something in it under `value`, itself first. */
export function branchPaths(value: StoreValue | undefined, at = ''): string[] {
  const inside = storeEntries(value);
  return inside.length ? [at, ...inside.flatMap(([key, inner]) => branchPaths(inner, storeChildPath(at, key)))] : [];
}

function saved(store: string): Record<string, Folds> {
  try {
    const value: unknown = JSON.parse(readChoice(store, '{}'));
    return value && typeof value === 'object' ? value as Record<string, Folds> : {};
  } catch {
    return {};
  }
}

/**
 * One record's folds. Several trees of one collection are open at once, so each write starts from what is stored now.
 * A draft's are only held (`keep` false): they name the keys typed in it.
 */
export function useFolds(store: string, record: string, keep: boolean): [Folds, (next: Folds) => void] {
  const [folds, setFolds] = useState<Folds>(() => {
    const held = saved(store)[record];
    return held?.at && typeof held.at === 'object' ? held : NONE;
  });
  return [folds, (next) => {
    setFolds(next);
    if (!keep) return;
    const others = Object.entries(saved(store)).filter(([key]) => key !== record);
    rememberChoice(store, JSON.stringify(Object.fromEntries([...others, [record, next]].slice(-RECORDS_KEPT))));
  }];
}
