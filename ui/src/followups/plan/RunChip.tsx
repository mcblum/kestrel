// The way back from a session to the run it works for, first in its header: the run's page, at the step it does.
import { useMemo } from 'react';
import { ArrowUpRight, GitFork } from 'lucide-react';
import { layoutOf, trackName, type FollowupRow } from '@kestrel/factories';
import { opener, openView } from '../../route.ts';
import { useApp } from '../../store.ts';
import { focusStep } from './run-focus.ts';
import { partOfSession, placeOfSession, runOfSession } from './run-words.ts';
import { usePlanFacts } from './usePlan.ts';

export function RunChip({ sessionId }: { sessionId: string }) {
  const row = useApp((s) => runOfSession(s.followups?.rows, sessionId));
  return row ? <Chip row={row} sessionId={sessionId} /> : null;
}

/** The items named one by one; past this, their number. */
const NAMED_MAX = 3;

function Chip({ row, sessionId }: { row: FollowupRow; sessionId: string }) {
  const facts = usePlanFacts(row);
  const { part, place } = useMemo(() => {
    const layout = layoutOf(row.plan!, row, facts);
    return { part: partOfSession(row, layout, sessionId), place: placeOfSession(layout, sessionId) };
  }, [row, facts, sessionId]);
  const at = part?.kind === 'lead' ? 'Run progress' : part?.kind === 'combine' ? 'Finished work' : part?.kind === 'track' ? trackName(part.track) : place && [trackName(place.track), place.numbers.length > NAMED_MAX ? `${place.numbers.length} items` : place.numbers.map((n) => `#${n}`).join(', ')].filter(Boolean).join(' · ');
  const words = ['View run', at].filter(Boolean).join(' · ');
  return <button type="button" className="tag-chip family-chip run-chip" title={`${words} · ${row.title}`} aria-label={`${words}, ${row.title}`} {...opener((newTab) => {
    const to = part?.kind === 'combine' ? sessionId : part?.kind === 'track' ? part.track.boxes[0]?.id : part ? undefined : place?.box.id;
    if (to) focusStep(row.id, to);
    openView({ kind: 'followup', id: row.id }, newTab);
  })}><GitFork aria-hidden /><span className="family-chip-name">{words}</span><ArrowUpRight aria-hidden /></button>;
}
