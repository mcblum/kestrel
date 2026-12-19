// The Scope of Work's button (design/scope-of-work/updates.md, approved by Matt 2026-12-17): the clipboard at the end of
// the session bar's pane icons, after Simulator, only while the session has a scope. Pressed while its column is open;
// amber while a part waits on the user (`scopeWaitsOnYou`, which wins and stays until it is resolved), else green while
// the plan changed since the user last looked (`scopeChangedUnseen`, on the account's seen record). Its tooltip and
// spoken name say which (`scopeButtonLabel`).
import { ClipboardList } from 'lucide-react';
import { scopeButtonLabel, scopeChangedUnseen, scopeWaitsOnYou } from '@kestrel/agent-contract/shared/scope-of-work';
import { toggleScopeColumn, useScopeChange, useScopeColumnShown } from './ScopeColumn.tsx';
import { scopeHasRows, useScopeView } from './ScopeOfWork.tsx';

export function ScopeButton({ sessionId }: { sessionId: string }) {
  const view = useScopeView(sessionId);
  const open = useScopeColumnShown(sessionId);
  const { changedAt, seenAt } = useScopeChange(sessionId);
  if (!scopeHasRows(view)) return null;
  const waiting = scopeWaitsOnYou(view);
  const unseen = !open && scopeChangedUnseen({ changedAt }, seenAt);
  const label = scopeButtonLabel(view, open, unseen);
  return <button type="button" className="bar-button scope-trigger" aria-pressed={open} aria-label={label} title={label}
    onClick={(e) => toggleScopeColumn(sessionId, !open, e.currentTarget)}>
    <ClipboardList aria-hidden />
    {(waiting || unseen) && <span className={`status-dot ${waiting ? 'amber' : 'green'}`} aria-hidden />}
  </button>;
}
