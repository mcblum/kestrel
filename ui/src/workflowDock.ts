import { workflowMinimizedKey } from './workflowFindings.ts';
import { useCallback, useLayoutEffect, useRef } from 'react';
import type { DockWorkflow } from '@kestrel/server/pr-workflow';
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

/** Keep the largest rendered workflow until the dock closes. The card itself covers
 * live changes to the selected request. Its peers share a single invisible grid cell
 * so the browser measures the tallest complete request, including wrapping. */
export function useWorkflowHeight(sessionId: string, minimized: boolean, selected: DockWorkflow | undefined, several: boolean) {
  const cardRef = useRef<HTMLDivElement>(null);
  const sizesRef = useRef<HTMLDivElement>(null);
  const peak = useRef(0);
  const active = !!selected && !minimized;
  useLayoutEffect(() => {
    peak.current = 0;
  }, [sessionId, active]);
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card || !active) return;
    const sizes = sizesRef.current;
    const band = card.querySelector<HTMLElement>('.interaction-card-controls');
    const measure = () => {
      if (!card.clientWidth) return;
      const border = card.offsetHeight - card.clientHeight;
      if (sizes && band) sizes.style.setProperty('--workflow-band', band.offsetHeight + 'px');
      const other = sizes && band ? sizes.offsetHeight + band.offsetHeight + border : 0;
      peak.current = Math.max(peak.current, card.offsetHeight, other);
      card.style.setProperty('--workflow-height', peak.current + 'px');
    };
    measure();
    // Write outside the observer delivery so growing the card can't trigger a
    // second resize of that same card in the current layout pass.
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(card);
    if (sizes) observer.observe(sizes);
    if (band) observer.observe(band);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      card.style.removeProperty('--workflow-height');
    };
  }, [sessionId, active, several, selected?.ref, selected?.progress.awaitingStart]);
  return { cardRef, sizesRef };
}
