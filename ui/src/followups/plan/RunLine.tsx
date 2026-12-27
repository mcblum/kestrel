// The second line of a workstream's row in the sidebar when its lead runs a followup: the way to the run's page, and how
// far it is, or how many things need the user (docs/designs/kestrel.md, "The plan of a followup's run"). A workstream of
// no run keeps its own line.
import { useMemo, type DragEvent, type MouseEvent } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { isRunning, layoutOf, needsOf, type FollowupRow } from '@kestrel/factories';
import { opener, openView } from '../../route.ts';
import { useApp } from '../../store.ts';
import { needVerb, needWords, progressOf, runLedBy } from './run-words.ts';
import { usePlanFacts } from './usePlan.ts';
import './run-line.css';

/** The run a session leads, if it leads one. */
export const useRunLedBy = (session: string | null): FollowupRow | undefined => useApp((s) => runLedBy(s.followups?.rows, session));

const noDrag = (event: DragEvent) => (event.preventDefault(), event.stopPropagation());

export function RunLine({ row, isComplete }: { row: FollowupRow; isComplete: boolean }) {
  const plan = row.plan!;
  const facts = usePlanFacts(row);
  const isGoing = plan.state === 'ready' && isRunning(plan);
  const { done, total, needs } = useMemo(() => ({ ...progressOf(layoutOf(plan, row, facts)), needs: isGoing ? needsOf(plan, row, facts).needs.length : 0 }), [plan, row, facts, isGoing]);
  const handlers = opener((newTab) => openView({ kind: 'followup', id: row.id }, newTab));
  // Its own target in the row: a press here never opens the lead's conversation too.
  const alone = (handle: (event: MouseEvent) => void) => (event: MouseEvent) => { event.stopPropagation(); handle(event); };
  const label = isGoing ? 'View run' : 'View plan';
  const says = !isGoing ? '' : needs ? needWords(needs) : `${done} of ${total} items checked`;
  return <span className="tree-where run-line">
    <button type="button" className="run-line-open" title={`${label}: ${row.title}`} aria-label={[label, says].filter(Boolean).join(', ')} draggable={false} onDragStart={noDrag}
      onClick={alone(handlers.onClick)} onAuxClick={alone(handlers.onAuxClick)} onDoubleClick={(event) => event.stopPropagation()}>{label}<ArrowUpRight aria-hidden /></button>
    {isGoing && (needs ? <span className="run-line-needs" title={says} aria-hidden><i className="status-dot amber" />{needs}<span className="run-line-words"> {needVerb(needs)}</span></span>
      : <span className="run-line-count" title={says} aria-hidden>· {done}/{total}</span>)}
    {isComplete && <span className="run-line-count">· Complete</span>}
  </span>;
}
