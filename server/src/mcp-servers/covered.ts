// The entries of other apps' files that a server of Kestrel's list stands for on this computer (docs/designs/mcp-servers.md,
// section 8), beside the one it was brought in from (`importedFrom`). In a setting of its own, never the account's: which
// files are here is this computer's, and an older Kestrel over this folder leaves it alone.
//
// `{ [record]: { [source key]: seal } }`. It counts while the record is in the list and the entry is as it was then
// (`isAsSealed`): a removed server or a changed entry leaves the entry as it was before anybody covered it.
import { successorOf, type DiscoveredServer } from '@kestrel/agent-contract/connect';
import type { Fields } from '@kestrel/agent-contract/sidebar';
import { isAsSealed, sealOf } from './found-same.ts';

export const COVERED_KEY = 'mcp-servers.covered';
export type Covered = Readonly<Record<string, Readonly<Record<string, string>>>>;

export function parseCovered(raw: string | null): Covered {
  try {
    const parsed: unknown = JSON.parse(raw ?? '{}');
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).flatMap(([id, sources]) => (typeof sources === 'object' && sources !== null ? [[id, Object.fromEntries(Object.entries(sources).filter((e): e is [string, string] => typeof e[1] === 'string'))]] : [])));
  } catch {
    return {};
  }
}

/** The record an entry is covered by, of those that are `live`; null when it is not, or changed since. */
export function coveredBy(covered: Covered, book: Fields, live: ReadonlySet<string>, key: string, server: DiscoveredServer): string | null {
  for (const [id, sources] of Object.entries(covered)) {
    const now = successorOf(book, id);
    if (now !== null && live.has(now) && sources[key] !== undefined && isAsSealed(server, sources[key])) return now;
  }
  return null;
}

/** With these entries covered by one record and no other, and nothing of records that are gone. */
export function withCovered(covered: Covered, book: Fields, live: ReadonlySet<string>, id: string, entries: readonly { key: string; server: DiscoveredServer }[]): Covered {
  const keys = new Set(entries.map((e) => e.key));
  const left = Object.entries(covered).flatMap(([was, sources]) => {
    const now = successorOf(book, was);
    return now !== null && live.has(now) ? [[now, Object.fromEntries(Object.entries(sources).filter(([key]) => !keys.has(key)))] as const] : [];
  });
  const merged = left.reduce<Record<string, Record<string, string>>>((all, [now, sources]) => ({ ...all, [now]: { ...all[now], ...sources } }), {});
  const next = { ...merged, [id]: { ...merged[id], ...Object.fromEntries(entries.map(({ key, server }) => [key, sealOf(server)])) } };
  return Object.fromEntries(Object.entries(next).filter(([, sources]) => Object.keys(sources).length));
}
