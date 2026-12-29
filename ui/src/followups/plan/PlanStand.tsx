// Where work of a run stands, as the visualizer says it: a pulsing dot for working, a check for complete, amber for what
// waits on the user, a hollow dot for what has not started.
import { ArrowUpRight, CircleCheck } from 'lucide-react';
import { PLAN_STAND_LABEL, type PlanStand } from '@kestrel/factories';

const TONE: Partial<Record<PlanStand, string>> = { needs: 'amber', stopped: 'red' };

/** The mark in the checkbox's place. */
export function StandDot({ stand, label }: { stand: PlanStand; label?: string }) {
  const words = label ?? PLAN_STAND_LABEL[stand];
  return <span className="inbox-indicator plan-stand" role="img" aria-label={words} title={words} data-stand={stand}>
    {stand === 'done' ? <CircleCheck aria-hidden /> : stand === 'working' || stand === 'checking' ? <i className="working-pulse" aria-hidden /> : <i className={`status-dot ${TONE[stand] ?? 'idle'}`} aria-hidden />}
  </span>;
}

/** The words fit beside a box's name; the whole of them is in the tooltip. */
const SHORT: Partial<Record<PlanStand, string>> = { room: 'Waiting', computer: 'Waiting' };

/** Where a box stands, in words; a button where there is a place to go to for it. */
export function StandChip({ stand, open, openLabel }: { stand: PlanStand; open?: (newTab: boolean) => void; openLabel?: string }) {
  const words = SHORT[stand] ?? PLAN_STAND_LABEL[stand];
  if (!open) return <span className="canvas-state plan-chip" data-stand={stand} title={PLAN_STAND_LABEL[stand]}>{words}</span>;
  return <button type="button" className="canvas-state plan-chip" data-stand={stand} title={openLabel} aria-label={`${words}. ${openLabel}`}
    onClick={(e) => open(e.shiftKey || e.metaKey || e.ctrlKey)}>{words}<ArrowUpRight size={12} aria-hidden /></button>;
}
