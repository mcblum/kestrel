// What goes on in a followup now, for the lists that name followups (the finder in the sidebar): whether it is running,
// its mark and its words. A run with a plan is read as its page reads it; any other list by its sessions: an orchestrator
// from before plans, and those the user started for its items. Pure.
import { boxesOf, isRunning, layoutOf, needsOf, planItems, type FollowupRow, type PlanFacts, type RunWork } from '@kestrel/factories';
import { needWords, runSessions, stepStands } from './run-words.ts';

/** `waiting`: a run with work to do, none of it going on at this moment. */
export interface ListStatus {
  mark: 'needs' | 'working' | 'waiting';
  words: string;
}

const COMBINING: readonly RunWork['stage'][] = ['starting', 'combining', 'working'];

const said = (needs: number, working: number, otherwise: string, isBusy = working > 0): ListStatus => ({
  mark: needs ? 'needs' : isBusy ? 'working' : 'waiting',
  words: [...(needs ? [needWords(needs)] : []), ...(working ? [`${working} working`] : [])].join(' · ') || otherwise,
});

/** The sessions a followup's status is read from. */
export const statusSessions = (row: FollowupRow): string[] => (row.followupArchived ? [] : row.plan ? runSessions(row)
  : [...new Set([...(row.runSessionId ? [row.runSessionId] : []), ...openSessions(row)])]);
const openSessions = (row: FollowupRow): string[] => row.items.flatMap((i) => (!i.checked && i.launchedSessionId ? [i.launchedSessionId] : []));

/** Null for a followup that is not running: nothing of it was started, or all that was is over and asks nothing. */
export function listStatus(row: FollowupRow, facts: PlanFacts): ListStatus | null {
  if (row.followupArchived) return null;
  const { plan } = row;
  const statusAt = (id: string) => { const s = facts.sessionOf(id); return s && !s.archived ? s.status : null; };
  if (plan?.state === 'ready' && isRunning(plan)) {
    const layout = layoutOf(plan, row, facts);
    const needs = needsOf(plan, row, facts);
    const stands = [...stepStands(layout, needs, facts).values()];
    const working = stands.filter((s) => s === 'working').length + layout.outside.filter((i) => i.why === 'session' && i.session && statusAt(i.session) === 'working').length;
    // An orchestrator at work (the run's, or a track's) is the run itself, not one of its steps: busy, and not counted.
    const leads = [row.runSessionId, ...Object.values(plan.orchestrators ?? {}).map((o) => (o.state === 'refused' ? null : o.id))];
    const isBusy = working > 0 || leads.some((id) => id && statusAt(id) === 'working') || stands.includes('checking') || needs.work.some((w) => COMBINING.includes(w.stage));
    const isOpen = boxesOf(layout).some((b) => b.open !== null) || planItems(layout).some((i) => !i.checked && i.pick === 'go');
    return needs.needs.length || isBusy || isOpen ? said(needs.needs.length, working, 'Run in progress', isBusy) : null;
  }
  const own = [...new Set(openSessions(row))].map(statusAt);
  const lead = row.runSessionId ? statusAt(row.runSessionId) : null;
  const all = [...own, lead];
  const needs = all.filter((s) => s === 'needs-you' || s === 'failed').length;
  if (plan?.state === 'reviewing') return said(needs, 0, 'Reviewing the list', true);
  if (!needs && !all.includes('working')) return null;
  // An orchestrator at work is the run itself, not one of its steps.
  return said(needs, own.filter((s) => s === 'working').length, 'Run in progress', true);
}

/** The followups that are running first; both parts stay in the order they came. */
export const runningFirst = <T extends { status: ListStatus | null }>(rows: readonly T[]): T[] => [...rows.filter((r) => r.status), ...rows.filter((r) => !r.status)];
