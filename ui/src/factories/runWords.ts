// How a run's page and a workflow's Runs tab word times and a run's request (design/run-trace). Pure.
import type { Run } from '@kestrel/agent-contract/shared/workflow-run';
import { hostTerms, isHostKind, requestNumber } from '@kestrel/agent-contract/shared/host-terms';

/** "2:14 PM". */
export const clockOf = (at: number): string => new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
/** "Dec 14, 2026". */
export const dayOf = (at: number): string => new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
/** "Dec 14, 2:02 PM": a row's start, with the year only when it is not this year's. */
export const whenOf = (at: number): string => new Date(at).toLocaleString(undefined, {
  month: 'short', day: 'numeric', ...(new Date(at).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }), hour: 'numeric', minute: '2-digit',
});
export const sameDay = (a: number, b: number): boolean => new Date(a).toDateString() === new Date(b).toDateString();

/** When a row was last updated: its time today, else its date. */
export const updatedText = (at: number, now: number): string => (sameDay(at, now) ? clockOf(at) : dayOf(at));

/** The request a run opened ("!482", "#12"), when its data records one. */
export function runReference(run: Pick<Run, 'data'>): string {
  const request = (run.data.request ?? {}) as { number?: unknown; host?: unknown };
  const number = typeof request.number === 'number' ? request.number : typeof run.data.number === 'number' ? run.data.number : undefined;
  if (number === undefined) return '';
  return requestNumber(hostTerms(isHostKind(request.host) ? request.host : null), number);
}

/** Whether a run is open (its page says "Updated" rather than an end time). */
export const isOpenRun = (run: Pick<Run, 'state'>): boolean => run.state !== 'ended' && run.state !== 'stopped';

/** "Dec 14, 2026 · 2:02 PM – 2:14 PM", "… · 2:02 PM · Updated 2:14 PM", with the end's date when it is another day. */
export function runSpan(run: Pick<Run, 'state' | 'startedAt' | 'updatedAt' | 'endedAt'>): string {
  const at = run.endedAt ?? run.updatedAt;
  const end = sameDay(run.startedAt, at) ? clockOf(at) : `${dayOf(at)} · ${clockOf(at)}`;
  return `${dayOf(run.startedAt)} · ${clockOf(run.startedAt)}${isOpenRun(run) ? ` · Updated ${end}` : ` – ${end}`}`;
}

/** Whether a search matches a run: every word in its title, project or request number. */
export function runMatches(words: string, hay: readonly string[]): boolean {
  const wanted = words.toLowerCase().split(/\s+/).filter(Boolean);
  const text = hay.join(' ').toLowerCase();
  return wanted.every((w) => text.includes(w));
}
