import { createHash } from 'node:crypto';
import { Refused } from '@kestrel/agent-contract/core';
import { storeName, type StoreValue } from '@kestrel/agent-contract/factories';
import { arrivalHoldsKey, type Arrival } from '@kestrel/agent-contract/workflows';

const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const encoded = (key: string) => {
  const hash = digest(key);
  return `arrival-${hash.slice(0, 16)}-${hash.slice(16, 32)}-${hash.slice(32, 48)}-${hash.slice(48)}`;
};
/** Some input keys contain separators or are longer than a store id. Keep their stable identity. */
export const collectedId = (key: string): string => storeName(key) && !key.startsWith('arrival-') ? key : encoded(key);
export const collectionRevision = (arrival: Arrival): string => digest(JSON.stringify([
  arrival.text, Object.entries(arrival.data).sort(([a], [b]) => a.localeCompare(b)),
])).match(/.{16}/g)!.join(' ');

/** As much of an arrival's text as its record keeps. */
const COLLECTED_TEXT_MAX = 2_000;

const RESERVED = new Set(['seen', 'text', 'from', 'arrivedAt', 'arrivalInput', 'arrivalKey', 'arrivalRevision', 'arrivalMachine']);

export function collectedFields(arrival: Arrival, at: number, machine: string, revision: string): Record<string, StoreValue> {
  if (arrivalHoldsKey(arrival)) throw new Refused('This arrival looks like it holds a key. Remove the key before sending it.');
  const fields = Object.fromEntries(Object.entries(arrival.data).map(([name, value]) =>
    [RESERVED.has(name) || !storeName(name) ? encoded(name) : name, value]));
  return {
    ...fields,
    text: [...arrival.text].slice(0, COLLECTED_TEXT_MAX).join(''),
    from: arrival.from.label,
    arrivedAt: at,
    arrivalInput: arrival.input,
    arrivalKey: arrival.key,
    arrivalRevision: revision,
    arrivalMachine: machine,
  };
}
