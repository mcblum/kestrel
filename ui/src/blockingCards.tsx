// A waiting session whose blocking card is already drawn above this message box is not named a second time in the
// Needs you card: the card it waits on carries the amber trace instead (Matt, 2026-12-10: "it doesn't make sense to
// display a second 'Needs you' card if the thing that you need to do is already a card of the screen. Instead, just
// highlight the blocking card in the yellow trace."). The pull request
// workflow card never has it: it holds nothing up (Matt, the same day). Each dock says which session its card in front is the answer
// for; the Needs you card leaves those out. View state only: nothing here is server data.
import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import type { SessionView } from '@kestrel/agent-contract/model';
import { waitsOnCard } from './waitsOnCard.ts';

export { waitsOnCard };

interface Covered {
  sessions: ReadonlySet<string>;
  set: (slot: string, sessionId: string | null) => void;
}

const NONE: ReadonlySet<string> = new Set();
const CoveredContext = createContext<Covered | null>(null);

/** Around everything drawn above one message box: the docks inside say what they cover, the Needs you card reads it. */
export function BlockingCards({ children }: { children: ReactNode }) {
  const [slots, setSlots] = useState<Readonly<Record<string, string>>>({});
  const set = useCallback((slot: string, sessionId: string | null) => setSlots((before) => {
    if ((before[slot] ?? null) === sessionId) return before;
    const { [slot]: _gone, ...rest } = before;
    return sessionId ? { ...rest, [slot]: sessionId } : rest;
  }), []);
  const value = useMemo(() => ({ sessions: new Set(Object.values(slots)), set }), [slots, set]);
  return <CoveredContext.Provider value={value}>{children}</CoveredContext.Provider>;
}

/**
 * A dock's card in front is what `owner` waits on (`blocking`): while it is, that session is covered. Returns whether
 * the card draws the trace, which is `blocking` itself: a card that needs the user says so wherever it is.
 */
export function useBlockingCard(slot: string, owner: Pick<SessionView, 'id' | 'state' | 'pendingInputIds'> | undefined, blocking: boolean): boolean {
  const set = useContext(CoveredContext)?.set;
  const covered = blocking && waitsOnCard(owner) ? owner!.id : null;
  // Update coverage before paint, so the generic summary never flashes beside the real card.
  useLayoutEffect(() => {
    set?.(slot, covered);
    return () => set?.(slot, null);
  }, [set, slot, covered]);
  return blocking;
}

/** The waiting sessions whose blocking card is drawn here already. */
export const useCoveredSessions = (): ReadonlySet<string> => useContext(CoveredContext)?.sessions ?? NONE;
