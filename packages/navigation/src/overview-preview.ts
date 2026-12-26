// The Overview dashboard's previews: which sections take the page's two columns, how many sessions each shows and pages
// through, and when a row may change place. Pure, shared with the UI. Which session belongs to which section, and in
// what order, is overview.ts.
import type { SessionView } from '@kestrel/agent-contract/core';
import type { OverviewSection } from './overview.ts';

/** The sections drawn as a preview on the dashboard. Interrupted is a link at its foot. */
export type OverviewPreview = Exclude<OverviewSection, 'interrupted'>;

/** How many sessions a preview shows at once. The section's own page lists them all. */
export const OVERVIEW_LIMITS: Readonly<Record<OverviewPreview, number>> = { 'needs-you': 3, unread: 2, working: 6, review: 2, done: 2 };

export interface OverviewLayout {
  /** The wide column: what asks for the user, else what finished last. */
  main: OverviewPreview[];
  side: OverviewPreview[];
  /** The sections that are links at the foot. */
  links: OverviewSection[];
}

/** Where each section with sessions goes. With nothing waiting and nothing unread, Recently done takes the main place. */
export function overviewLayout(counts: Readonly<Record<OverviewSection, number>>): OverviewLayout {
  const having = <K extends OverviewSection>(...keys: K[]): K[] => keys.filter((key) => counts[key] > 0);
  const asking = having('needs-you', 'unread');
  const main: OverviewPreview[] = asking.length > 0 ? asking : having('done');
  return { main, side: having('working', 'review'), links: having('done', 'interrupted').filter((key) => !(main as OverviewSection[]).includes(key)) };
}

export interface PreviewPage<T> {
  rows: T[];
  /** The page shown, from 0: the one asked for, or the last there is. */
  page: number;
  pages: number;
  /** "1–2 of 5" while there is more than one page; null when everything fits. */
  range: string | null;
}

/** One page of a preview. A page that is gone falls back to the last one. */
export function previewPage<T>(rows: readonly T[], limit: number, asked: number): PreviewPage<T> {
  const pages = Math.max(1, Math.ceil(rows.length / limit));
  const page = Math.min(Math.max(0, Math.trunc(asked) || 0), pages - 1);
  const start = page * limit;
  const shown = rows.slice(start, start + limit);
  const end = start + shown.length;
  const span = shown.length === 1 ? String(end) : `${start + 1}–${end}`;
  return { rows: shown, page, pages, range: pages > 1 ? `${span} of ${rows.length.toLocaleString()}` : null };
}

/**
 * How firmly a preview keeps its rows in place:
 *   live   as `overviewSections` orders them
 *   order  the user is on a later page: what is listed keeps its order, what left is gone, what is new comes last
 *   still  the pointer or the keyboard is on the section, or an answer given in it is on its way: nothing moves. A
 *          session that left the section keeps its place until the user leaves too; what is new comes last
 */
export type PreviewHold = 'live' | 'order' | 'still';

export const previewHold = ({ engaged, page }: { engaged: boolean; page: number }): PreviewHold => (engaged ? 'still' : page > 0 ? 'order' : 'live');

/**
 * The ids a preview lists, in order. `held`: as it listed them last; `next`: as the section has them now. `gone` says
 * a session may leave whatever the hold: it no longer exists, or the user answered it here.
 */
export function heldOrder(held: readonly string[], next: readonly string[], hold: PreviewHold, gone: (id: string) => boolean = () => false): string[] {
  if (hold === 'live' || held.length === 0) return [...next];
  const now = new Set(next);
  const kept = held.filter((id) => now.has(id) || (hold === 'still' && !gone(id)));
  const listed = new Set(kept);
  return [...kept, ...next.filter((id) => !listed.has(id))];
}

export interface ComputerGroup<T> {
  /** The computer they run on; undefined for the one in front of the user. */
  computer: string | undefined;
  sessions: T[];
}

/** Sessions by the computer they run on, computers and sessions both in the order given. */
export function byComputer<T extends Pick<SessionView, 'runsOn'>>(sessions: readonly T[]): ComputerGroup<T>[] {
  const groups = new Map<string | undefined, T[]>();
  for (const s of sessions) groups.set(s.runsOn, [...(groups.get(s.runsOn) ?? []), s]);
  return [...groups].map(([computer, list]) => ({ computer, sessions: list }));
}
