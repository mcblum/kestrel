// The Overview's sections: which one each session is listed in, in what order, and what the intro
// line counts. Pure, shared with the UI. Every session the Overview lists is in exactly one section
// (but for the unread parts of an unread session), in this order, by what asks for the user first:
//   Needs you       waiting on the user (a question, an approval, a failure), or idle with a pull
//                   request that needs them (its checks failed: shared/request-attention.ts); longest
//                   waiting first
//   Unread          finished since the user last looked: the sidebar's green dot (unread.ts), so a
//                   session is unread here exactly when its dot is; opening it moves it on. One started by a session
//                   that is unread too is left to that one, where the user reads the whole piece of work
//   Working         an agent is running
//   Ready to review finished with its newest request open (status.ts), already looked at
//   Interrupted     the server restarted under it, already looked at
//   Recently done   finished with nothing waiting on review (no request, or it is merged, closed
//                   or a draft) and looked at, stopped ones included
// What the dashboard shows of each, and when a row may move, is overview-preview.ts.
import type { SessionView } from '@kestrel/agent-contract/core';
import { statusOf, type Statused } from '@kestrel/agent-contract/core';
import { sessionDot, type Seen } from '@kestrel/agent-contract/core';
import { keyOf, newestFirst } from '@kestrel/agent-contract/sidebar';
import { ancestorsOf, delegateParents, type DelegateLink } from './delegation.ts';

export type OverviewSection = 'needs-you' | 'unread' | 'working' | 'review' | 'interrupted' | 'done';
export const OVERVIEW_SECTIONS: readonly OverviewSection[] = ['needs-you', 'unread', 'working', 'review', 'interrupted', 'done'];

type Listed = Pick<SessionView, 'id' | 'updatedAt' | 'lastActivityAt'> & Statused;

/**
 * The one section a session is listed in. `requestNeedsYou`: its pull request needs the user
 * (`attentionBySession`, which already holds it back while the session works).
 */
export function overviewSection(session: Listed, seen: Seen | null, requestNeedsYou = false): OverviewSection {
  const status = statusOf(session);
  if (status === 'needs-you' || status === 'failed') return 'needs-you';
  if (status === 'working') return 'working';
  if (requestNeedsYou) return 'needs-you';
  if (sessionDot(session, seen) === 'unread') return 'unread';
  return status === 'stopped' ? 'done' : status;
}

export interface OverviewSections<T> {
  rows: Record<OverviewSection, T[]>;
  counts: Record<OverviewSection, number>;
}

const NONE: ReadonlyMap<string, unknown> = new Map();
const waitedLongest = (a: { updatedAt: number }, b: { updatedAt: number }) => a.updatedAt - b.updatedAt;
/** The most recent first, by the one rule (session-order.ts): working now ahead of the rest, then the latest activity. */
const newest = (a: Listed & { createdAt?: number }, b: Listed & { createdAt?: number }) => newestFirst(keyOf(a.id, () => ({ createdAt: 0, ...a })), keyOf(b.id, () => ({ createdAt: 0, ...b })));

/** The unread sessions without those a session above them, unread too, was started for: the one above is where the user reads on. */
function withoutParts<T extends Listed>(unread: readonly T[], links: readonly DelegateLink[]): T[] {
  const parents = delegateParents(links);
  const ids = new Set(unread.map((s) => s.id));
  // Links that lead round in a circle have no top, so nothing in one stands for the rest.
  const isPart = (id: string) => ancestorsOf(id, parents).some((above) => ids.has(above) && !ancestorsOf(above, parents).includes(id));
  return unread.filter((s) => !isPart(s.id));
}

/** The sessions sorted into sections: needs you waiting longest first, the rest most recent first (`newestFirst`). `attention`: the sessions whose pull request needs the user, by id. `links`: who started whom, so that Unread lists a piece of work once. */
export function overviewSections<T extends Listed>(sessions: readonly T[], seen: Seen | null, attention: ReadonlyMap<string, unknown> = NONE, links: readonly DelegateLink[] = []): OverviewSections<T> {
  const rows = Object.fromEntries(OVERVIEW_SECTIONS.map((k) => [k, [] as T[]])) as Record<OverviewSection, T[]>;
  for (const s of sessions) rows[overviewSection(s, seen, attention.has(s.id))].push(s);
  rows.unread = withoutParts(rows.unread, links);
  const counts = Object.fromEntries(OVERVIEW_SECTIONS.map((k) => [k, rows[k].length])) as Record<OverviewSection, number>;
  for (const k of OVERVIEW_SECTIONS) rows[k].sort(k === 'needs-you' ? waitedLongest : newest);
  return { rows, counts };
}

/** Local calendar dates: adding days (rather than milliseconds) also works across DST. */
export const activityDayKey = (date: Date): string => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

/** Thirty local calendar days ending today, and the busiest one's count. Count a session once, including archived sessions. */
export function activityGarden<T extends Pick<SessionView, 'id' | 'completedAt'>>(sessions: readonly T[], now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const start = new Date(today);
  start.setDate(start.getDate() - 29);
  const unique = [...new Map(sessions.map(s => [s.id, s])).values()];
  const completed = unique.filter(s => s.completedAt !== undefined && Number.isFinite(s.completedAt) && s.completedAt <= now.getTime());
  const byDay = new Map<string, T[]>();
  for (const s of completed) {
    const key = activityDayKey(new Date(s.completedAt!));
    const day = byDay.get(key);
    if (day) day.push(s);
    else byDay.set(key, [s]);
  }
  const days = Array.from({ length: 30 }, (_, i) => {
    const date = new Date(start);
    date.setDate(start.getDate() + i);
    const key = activityDayKey(date);
    const rows = (byDay.get(key) ?? []).sort((a, b) => b.completedAt! - a.completedAt!);
    return { key, date, sessions: rows };
  });
  return { days, total: days.reduce((sum, day) => sum + day.sessions.length, 0), peak: Math.max(...days.map((day) => day.sessions.length)) };
}
