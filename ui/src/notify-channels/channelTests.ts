// What a Send test of an account channel came to (components/AccountChannels.tsx), for every kind. Each result is one
// toast, since its row may be far out of view in a long list (Matt, 2026-12-23). A failure is also kept here until its
// channel is tested again, saved or removed, so its reason is beside the channel in the list and on the channel's page
// while the user corrects it. Which channels are being tested is kept here too. View state, not server data, so a small store of its own, as the toasts are.
import { useSyncExternalStore } from 'react';
import { testHint, type ChannelRow, type ChannelTestResult } from '@kestrel/agent-contract/factories';
import { PAGER_KIND } from '@kestrel/agent-contract/workflows';
import { toasts } from '../toasts.ts';

export type ChannelFailures = ReadonlyMap<string, ChannelTestResult>;
/** One channel's test: null when the server refused it, which the window already says. */
export interface TestedChannel {
  name: string;
  kind: ChannelRow['kind'];
  result: ChannelTestResult | null;
}

/** The most of a channel's name a toast shows: it is one line, and what to check comes after the name. */
const TOAST_NAME_MAX = 28;
const short = (name: string): string => (name.length > TOAST_NAME_MAX ? `${name.slice(0, TOAST_NAME_MAX - 1).trimEnd()}…` : name);

let failures: ChannelFailures = new Map();
const listeners = new Set<() => void>();
const keyOf = (name: string): string => name.trim().toLowerCase();

/** Keeps a channel's failure, or with null takes it away. */
export function setChannelFailure(name: string, failure: ChannelTestResult | null): void {
  if (!failure && !failures.has(keyOf(name))) return;
  const others = [...failures].filter(([key]) => key !== keyOf(name));
  failures = new Map(failure ? [...others, [keyOf(name), failure] as const] : others);
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const useChannelFailures = (): ChannelFailures => useSyncExternalStore(subscribe, () => failures);
export const failureOf = (held: ChannelFailures, name: string): ChannelTestResult | null => held.get(keyOf(name)) ?? null;

// The channels being tested now, shared by the list and the channels' pages and known before the next draw, so neither a
// second press nor going from one to the other pages whoever is on call twice.
let testing: ReadonlySet<string> = new Set();
function setTesting(next: ReadonlySet<string>): void {
  testing = next;
  listeners.forEach((listener) => listener());
}
/** Marks channels as being tested; false, marking none, when one of them already is. */
export function startTests(names: readonly string[]): boolean {
  const keys = names.map(keyOf);
  if (keys.some((key) => testing.has(key))) return false;
  setTesting(new Set([...testing, ...keys]));
  return true;
}
export const endTest = (name: string): void => setTesting(new Set([...testing].filter((key) => key !== keyOf(name))));
export const useTesting = (): ReadonlySet<string> => useSyncExternalStore(subscribe, () => testing);
export const isTesting = (held: ReadonlySet<string>, name: string): boolean => held.has(keyOf(name));

/** The one toast for channels tested together, Kestrel's own included: its notification may be off here. Null when there is nothing to add. */
export function testToast(told: readonly TestedChannel[]): string | null {
  if (told.length > 1) {
    const failed = told.filter((t) => !t.result?.ok);
    if (failed.length) return `${failed.length} of ${told.length} channel tests failed: ${failed.map((t) => short(t.name)).join(', ')}`;
    return `${told.length} channels accepted the test.${told.some((t) => t.kind === PAGER_KIND) ? ` ${testHint(PAGER_KIND)}` : ''}`;
  }
  const [one] = told;
  if (!one?.result) return null;
  return `${short(one.name)}: ${one.result.ok ? [one.result.title, one.result.detail].filter(Boolean).join(' ') : `Test failed. ${one.result.title}`}`;
}

export function tellTests(tested: readonly TestedChannel[]): void {
  const message = testToast(tested);
  if (message) toasts.show(message);
}
