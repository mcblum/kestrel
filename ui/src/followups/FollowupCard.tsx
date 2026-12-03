// A followup's checklist as a card (design/bearings-followups/): on the Bearings Followups tab, with its project, Pin
// and the session it came from; and under the reply it came from, labelled Followup. Every copy reads the one row in
// the store, so a check made in one shows in all of them.
import { memo, useId, type ReactNode } from 'react';
import { ArrowUpRight, Pin } from 'lucide-react';
import { doneCount, type FollowupRow } from '@kestrel/server/followups';
import type { Followup } from '@kestrel/server/model';
import { useApp } from '../store.ts';
import { checkItem, openSource, pinFollowup } from './actions.ts';
import { wantsNewTab } from '../route.ts';

/** "1 of 3 complete" and its bar. */
export function FollowupProgress({ followup }: { followup: Followup }) {
  const done = doneCount(followup);
  const total = followup.items.length;
  return <>
    <small className="fu-count" aria-live="polite">{done} of {total} complete</small>
    <div className="fu-progress" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} aria-label="Followup progress">
      <i style={{ width: `${total ? (100 * done) / total : 0}%` }} />
    </div>
  </>;
}

/** The items as checkboxes; with `where`, a check is saved (else, a copy with no row yet, they are read only). */
export function FollowupItems({ followup, where, trailing, className = 'fu-items' }: {
  followup: Followup;
  where: Pick<FollowupRow, 'id' | 'sessionId' | 'turn'> | null;
  /** Drawn after an item's label (the pinned followup's ··· menu). */
  trailing?: (item: number, text: string) => ReactNode;
  className?: string;
}) {
  return <ul className={className}>
    {followup.items.map((entry, item) => (
      <li key={item}>
        <label>
          <input type="checkbox" checked={entry.checked} disabled={!where}
            onChange={(event) => { if (where) void checkItem(where, item, event.currentTarget.checked); }} />
          <span>{entry.text}</span>
        </label>
        {trailing?.(item, entry.text)}
      </li>
    ))}
  </ul>;
}

export function PinButton({ row }: { row: Pick<FollowupRow, 'id' | 'title'> }) {
  const pinned = useApp((s) => s.followups?.pinned === row.id);
  return <button type="button" className={`fu-pin${pinned ? ' on' : ''}`} aria-pressed={pinned}
    aria-label={pinned ? `Unpin ${row.title}` : `Pin ${row.title}`} title={pinned ? 'Unpin' : 'Pin beside every page'}
    onClick={() => void pinFollowup(pinned ? null : row.id)}>
    <Pin size={14} aria-hidden />{pinned ? 'Pinned' : 'Pin'}
  </button>;
}

export const ProjectName = memo(function ProjectName({ projectId }: { projectId: string | null }) {
  const name = useApp((s) => projectId ? s.workspace?.projects.find((p) => p.id === projectId)?.name ?? s.workspace?.archived.projects.find((p) => p.id === projectId)?.name : undefined);
  return <>{name ?? 'No project'}</>;
});

/** The card on the Followups tab. */
export const FollowupCard = memo(function FollowupCard({ row }: { row: FollowupRow }) {
  const titleId = useId();
  return <article className="fu-card" data-followup-id={row.id} aria-labelledby={titleId} tabIndex={-1}>
    <div className="fu-meta"><span><ProjectName projectId={row.projectId} /></span><PinButton row={row} /></div>
    <h3 id={titleId}>{row.title}</h3>
    <FollowupProgress followup={row} />
    <FollowupItems followup={row} where={row} />
    <footer className="fu-foot">
      <button type="button" className="fu-source" onClick={(e) => openSource(row, wantsNewTab(e))}>
        {row.sessionTitle} <ArrowUpRight size={13} aria-hidden />
      </button>
    </footer>
  </article>;
});
