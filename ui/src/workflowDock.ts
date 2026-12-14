import { workflowMinimizedKey } from './workflowFindings.ts';
import { useCallback } from 'react';
import { saveCardMinimized, saveCardSetting, useCardSetting } from './cardMinimized.ts';

/**
 * Which workflow a session's dock has in front, kept with the card's other display choices.
 */
const selectedKey = (sessionId: string) => `pr-workflows.selected.${sessionId}`;

/** The workflow the user put in front of this session's dock, by its ref; null until one is chosen. */
export function useDockChoice(sessionId: string): readonly [string | null, (ref: string) => void] {
  const raw = useCardSetting(selectedKey(sessionId), '');
  const choose = useCallback((ref: string) => saveCardSetting(selectedKey(sessionId), ref), [sessionId]);
  return [raw || null, choose];
}


export function revealDockWorkflow(sessionId: string, ref: string): void {
  saveCardSetting(selectedKey(sessionId), ref);
  saveCardMinimized(workflowMinimizedKey(sessionId), false);
}
