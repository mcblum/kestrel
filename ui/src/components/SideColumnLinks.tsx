// The Followups and PR workflows buttons, before Search in the sidebar's head and on the folded rail (Matt,
// 2026-12-06): the right-hand columns are the window's, not a session's, so they open from the window's own chrome.
// The Scope of Work's button sits left of Followups (scope/ScopeButton.tsx).
// Each opens or closes its column, and shows pressed while it is open.
import { GitPullRequestArrow, ListChecks } from 'lucide-react';
import type { FollowupRow } from '@kestrel/server/followups';
import { pinFollowup } from '../followups/actions.ts';
import { useApp, appStore, openNewFollowup, sessionFollowup, setEditingFollowup } from '../store.ts';
import { setWorkflowSidebar } from './PRWorkflowCard.tsx';
import { sessionWorkflows } from '@kestrel/agent-contract/shared/pr-workflow';

/** The followup a closed column opens on: the first still open, else the first saved. */
export function followupToShow(rows: readonly FollowupRow[]): FollowupRow | null {
  const saved = rows.filter(row => !row.followupArchived);
  return saved.find(row => row.items.some(item => !item.checked)) ?? saved[0] ?? null;
}

/** Open the followup column, or close it. With no followup saved, it opens on a new one. */
export function toggleFollowupColumn(): void {
  const { followups, editingFollowup } = appStore.get();
  if (editingFollowup) return setEditingFollowup(null);
  if (followups?.pinned) return void pinFollowup(null);
  const row = followupToShow(followups?.rows ?? []);
  if (row && followups) void pinFollowup(sessionFollowup(followups) ?? row.id);
  else openNewFollowup();
}

const useFollowupsOpen = () => useApp(s => !!s.followups?.pinned || !!s.editingFollowup);
const useWorkflowsOpen = () => useApp(s => s.workflowSidebar);
/** Workflows that wait on the user: an amber dot, as on the Code reviews rail button. */
const useWorkflowsWaiting = () => useApp(s => s.workspace?.sessions.some(session => sessionWorkflows(session).some(flow => flow.awaitingStart || flow.status !== 'working')) ?? false);

export function FollowupsButton({ className }: { className: string }) {
  const open = useFollowupsOpen();
  const tip = open ? 'Hide followups' : 'Show followups';
  return <button type="button" className={`${className} side-column-button${open ? ' active' : ''}`} aria-pressed={open} aria-label={tip} title={tip} onClick={toggleFollowupColumn}>
    <ListChecks aria-hidden />
  </button>;
}

export function WorkflowsButton({ className }: { className: string }) {
  const open = useWorkflowsOpen();
  const waiting = useWorkflowsWaiting();
  const tip = `${open ? 'Hide' : 'Show'} pull request workflows${waiting ? ' · one waits on you' : ''}`;
  return <button type="button" className={`${className} side-column-button${open ? ' active' : ''}`} aria-pressed={open} aria-label={tip} title={tip} onClick={() => setWorkflowSidebar()}>
    <GitPullRequestArrow aria-hidden />
    {waiting && <span className="status-dot rail-dot amber" aria-hidden />}
  </button>;
}
