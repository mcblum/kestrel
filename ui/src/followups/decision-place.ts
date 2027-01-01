// Which question a pinned followup shows while it shows one at a time, by the question's key, remembered per account and
// list. Kept outside the column too: a run's plan sends the user to a question that may be on another page.
import { useSyncExternalStore } from 'react';
import { accountStorageKey } from '../account-storage.ts';
import { readChoice, rememberChoice } from '../factories/remembered.ts';

const places = new Map<string, string>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));
const nameOf = (list: string) => `followups.decision.${list}`;

export function placeDecision(list: string, key: string): void {
  // Held here as well, for where storage is unavailable.
  places.set(accountStorageKey(nameOf(list)), key);
  rememberChoice(nameOf(list), key);
  listeners.forEach((listener) => listener());
}

export const useDecisionPlace = (list: string): string =>
  useSyncExternalStore(subscribe, () => places.get(accountStorageKey(nameOf(list))) ?? readChoice(nameOf(list)));

/** The place of the question on show among the open ones; when the one last shown is settled, the next after it. */
export function pageOf(questions: readonly number[], shown: number): number {
  const after = questions.findIndex((index) => index >= shown);
  return after === -1 ? questions.length - 1 : after;
}
