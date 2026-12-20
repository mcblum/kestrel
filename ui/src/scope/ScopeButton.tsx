// The Scope of Work's button: the clipboard in the sidebar's head and on the folded rail, left of Followups (Matt,
// 2026-12-20: "move the scope of work icon from the right icons (session icons) to the left icons in the sidebar. Place
// it to the left of the followups icon"). It opens or closes the window's column, which then stays open from session
// to session (scope/ScopeColumn.tsx). Pressed while the column is open; amber while a part of the scope that goes with
// the session in front waits on the user (`scopeWaitsOnYou`, which wins and stays until it is resolved), else green
// while that plan changed since the user last looked (`scopeChangedUnseen`). Its tooltip and spoken name say which.
import { ClipboardList } from 'lucide-react';
import { scopeButtonLabel, scopeChangedUnseen, scopeWaitsOnYou } from '@kestrel/agent-contract/shared/scope-of-work';
import { toggleScopeColumn, useScopeChange, useScopeColumnOpen, useScopeOwner } from './ScopeColumn.tsx';
import { useScopeView } from './ScopeOfWork.tsx';

export function ScopeButton({ sessionId, className }: { sessionId: string | null; className: string }) {
  const view = useScopeView(useScopeOwner(sessionId));
  const open = useScopeColumnOpen();
  const { changedAt, seenAt } = useScopeChange(view?.sessionId ?? null);
  const waiting = scopeWaitsOnYou(view);
  const unseen = !open && !!view && scopeChangedUnseen({ changedAt }, seenAt);
  const label = scopeButtonLabel(view, open, unseen);
  return <button type="button" className={`${className} side-column-button scope-trigger${open ? ' active' : ''}`} aria-pressed={open} aria-label={label} title={label}
    onClick={(e) => toggleScopeColumn(!open, e.currentTarget)}>
    <ClipboardList aria-hidden />
    {(waiting || unseen) && <span className={`status-dot rail-dot ${waiting ? 'amber' : 'green'}`} aria-hidden />}
  </button>;
}
