// The Scope of Work in the right-hand column beside the pull request workflows (design/scope-of-work/): a section of
// its own with its heading and ×, above the workflows when both are open. Closed until the user opens it from its
// button in the sidebar's head, left of Followups (Matt, 2026-12-20: "move the scope of work icon from the session icons
// to the left icons in the sidebar"), or from a Scope of Work card's Show. Then it stays open from session to session
// until × or the button closes it, showing the scope of the session in front, or of the one a part belongs to
// (scope/column.ts `scopeOwner`). While it shows a plan, the plan as it stands counts as seen on the account's record
// (`scopeSeenKey`), which clears the button's green dot.
import { useEffect, useMemo, useRef } from 'react';
import { X } from 'lucide-react';
import { scopeSeenKey } from '@kestrel/agent-contract/shared/account-seen';
import { scopeView } from '@kestrel/agent-contract/shared/scope-of-work';
import { act, appStore, call, setApp, useApp } from '../store.ts';
import { scopeOwner, withScopeColumnOpen } from './column.ts';
import { ScopeOfWork, scopeHasRows, useScopeView } from './ScopeOfWork.tsx';

/** Whose Scope of Work goes with the session in front (its own, or its lead's); null when none has one. */
export function useScopeOwner(sessionId: string | null): string | null {
  const scopes = useApp((s) => s.scopes);
  const sessions = useApp((s) => s.workspace?.sessions);
  const links = useApp((s) => s.workspace?.links);
  return useMemo(() => {
    if (!sessionId || !sessions || !links) return null;
    const has = (id: string) => scopeHasRows(scopeView(id, scopes?.scopes.find((d) => d.sessionId === id), { sessions, links }));
    return scopeOwner(sessionId, links, has);
  }, [sessionId, scopes, sessions, links]);
}

/** Whether the window's column is open (the user's choice). */
export const useScopeColumnOpen = (): boolean => useApp((s) => s.scopeColumn.open);

/** Whether the column shows: open, beside a session. */
export function useScopeColumnShown(sessionId: string | null): boolean {
  return useScopeColumnOpen() && !!sessionId;
}

/** When a session's plan last changed, and when the user last looked at it: the green dot's two numbers. */
export function useScopeChange(sessionId: string | null): { changedAt: number | undefined; seenAt: number | undefined } {
  const changedAt = useApp((s) => (sessionId ? s.scopes?.scopes.find((d) => d.sessionId === sessionId)?.changedAt : undefined));
  const seenAt = useApp((s) => (sessionId ? s.seen?.[scopeSeenKey(sessionId)] : undefined));
  return { changedAt, seenAt };
}

export function setScopeColumn(open: boolean): void {
  setApp({ scopeColumn: withScopeColumnOpen(appStore.get().scopeColumn, open) });
}

/**
 * What an explicit opening came from (the sidebar's button, a card's Show): the column's × gives focus back to it. A
 * column open on a reload, or open already, takes no focus.
 */
let opener: HTMLElement | null = null;

/** The user opens or closes the column from `from`: opening moves focus to its ×, closing leaves it where it is. */
export function toggleScopeColumn(open: boolean, from: HTMLElement | null): void {
  opener = open ? from : null;
  setScopeColumn(open);
}

/** The column beside the session in front (`sessionId`): the scope that goes with it, or a quiet line when none does. */
export function ScopeColumn({ sessionId }: { sessionId: string }) {
  const owner = useScopeOwner(sessionId);
  const view = useScopeView(owner);
  const close = useRef<HTMLButtonElement>(null);
  const { changedAt, seenAt } = useScopeChange(owner);
  useEffect(() => {
    if (opener) close.current?.focus();
  }, []);
  // Shown is seen: what changes while it is open counts as seen too.
  useEffect(() => {
    if (owner && changedAt && changedAt > (seenAt ?? 0)) void act(() => call('/api/seen', { method: 'POST', body: JSON.stringify({ scope: { sessionId: owner, changedAt } }) }));
  }, [owner, changedAt, seenAt]);
  const closeColumn = () => {
    const back = opener;
    opener = null;
    setScopeColumn(false);
    if (back?.isConnected) requestAnimationFrame(() => back.focus());
  };
  return <section className="scope-col" aria-label="Scope of Work">
    <header className="fu-railhead">
      <b>Scope of Work</b>
      <button ref={close} type="button" className="fu-close" aria-label="Close Scope of Work" onClick={closeColumn}>
        <X size={16} aria-hidden />
      </button>
    </header>
    <div className="pr-wfs-body">{view ? <ScopeOfWork view={view} /> : <p className="empty-quiet scope-none">This session has no Scope of Work.</p>}</div>
  </section>;
}
