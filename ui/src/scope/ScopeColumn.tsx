// The Scope of Work in the right-hand column beside the pull request workflows (design/scope-of-work/): a section of
// its own with its heading and ×, above the workflows when both are open. Closed until the user opens it, then open or
// closed per session as they left it (scope/column.ts); the session bar's Scope of Work button (scope/ScopeButton.tsx)
// and a Scope of Work card's Show (scope/ScopeReceiptCard.tsx) open and close it. While it is open, the plan as it
// stands counts as seen on the account's record (`scopeSeenKey`), which clears the button's green dot.
import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { scopeSeenKey } from '@kestrel/agent-contract/shared/account-seen';
import { act, appStore, call, setApp, useApp } from '../store.ts';
import { scopeColumnOpen, withScopeColumnOpen } from './column.ts';
import { ScopeOfWork, scopeHasRows, useScopeView } from './ScopeOfWork.tsx';

/** Whether the column shows for the session in front. */
export function useScopeColumnShown(sessionId: string | null): boolean {
  const view = useScopeView(sessionId);
  const column = useApp((s) => s.scopeColumn);
  return !!sessionId && scopeColumnOpen(column, sessionId, scopeHasRows(view));
}

/** When the session's plan last changed, and when the user last looked at it: the green dot's two numbers. */
export function useScopeChange(sessionId: string | null): { changedAt: number | undefined; seenAt: number | undefined } {
  const changedAt = useApp((s) => (sessionId ? s.scopes?.scopes.find((d) => d.sessionId === sessionId)?.changedAt : undefined));
  const seenAt = useApp((s) => (sessionId ? s.seen?.[scopeSeenKey(sessionId)] : undefined));
  return { changedAt, seenAt };
}

export function setScopeColumn(sessionId: string, open: boolean): void {
  setApp({ scopeColumn: withScopeColumnOpen(appStore.get().scopeColumn, sessionId, open) });
}

/**
 * What an explicit opening came from (the header button, a card's Show): the column's × gives focus back to it. A
 * column open on a reload, or open already, takes no focus.
 */
let opener: HTMLElement | null = null;

/** The user opens or closes the column from `from`: opening moves focus to its ×, closing leaves it where it is. */
export function toggleScopeColumn(sessionId: string, open: boolean, from: HTMLElement | null): void {
  opener = open ? from : null;
  setScopeColumn(sessionId, open);
}

export function ScopeColumn({ sessionId }: { sessionId: string }) {
  const view = useScopeView(sessionId);
  const close = useRef<HTMLButtonElement>(null);
  const { changedAt, seenAt } = useScopeChange(sessionId);
  useEffect(() => {
    if (opener) close.current?.focus();
  }, [sessionId]);
  // Shown is seen: what changes while it is open counts as seen too.
  useEffect(() => {
    if (changedAt && changedAt > (seenAt ?? 0)) void act(() => call('/api/seen', { method: 'POST', body: JSON.stringify({ scope: { sessionId, changedAt } }) }));
  }, [sessionId, changedAt, seenAt]);
  if (!view) return null;
  const closeColumn = () => {
    const back = opener;
    opener = null;
    setScopeColumn(sessionId, false);
    if (back?.isConnected) requestAnimationFrame(() => back.focus());
  };
  return <section className="scope-col" aria-label="Scope of Work">
    <header className="fu-railhead">
      <b>Scope of Work</b>
      <button ref={close} type="button" className="fu-close" aria-label="Close Scope of Work" onClick={closeColumn}>
        <X size={16} aria-hidden />
      </button>
    </header>
    <div className="pr-wfs-body"><ScopeOfWork view={view} /></div>
  </section>;
}
