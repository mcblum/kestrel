import { InteractionCard } from '../components/InteractionCard.tsx';
// A followup's checklist as a card (design/bearings-followups/): on the Bearings Followups tab, with its project, Pin
// and the session it came from; and under the reply it came from, labelled Followup. Every copy reads the one row in
// the store, so a check made in one shows in all of them.
import { memo, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, Ellipsis, Pin } from 'lucide-react';
import { hasSubsteps, doneCount, type FollowupRow } from '@kestrel/server/followups';
import type { Followup } from '@kestrel/server/model';
import { setEditingFollowup, useApp } from '../store.ts';
import { archiveFollowup, checkItem, openSource, pinFollowup } from './actions.ts';
import { RunFollowup } from './RunFollowup.tsx';
import { FollowupList } from './FollowupList.tsx';
import { menuOpenFrom, openFrom } from '../components/controls/anchor.ts';
import { STATUS_DOT, STATUS_LABEL, statusOf } from '@kestrel/server/status';
import { actionClick, openSession, wantsNewTab } from '../route.ts';

/** "1 of 3 complete" and its bar. */
export function FollowupProgress({ followup, row }: { followup: Followup; row?: FollowupRow | null }) {
  const done = doneCount(followup);
  const total = followup.items.length;
  return <>
    <div className="fu-progress-heading">
      <small className="fu-count" aria-live="polite">{done} of {total} complete</small>
      {row && <RunFollowup row={row} />}
    </div>
    <div className="fu-progress" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} aria-label="Followup progress">
      <i style={{ width: `${total ? (100 * done) / total : 0}%` }} />
    </div>
  </>;
}

const ItemSession = memo(function ItemSession({ id }: { id: string }) {
  // Only a session still in sight: an archived one cannot be opened, and its item may be started again.
  const session = useApp(s => s.sessionsById.get(id));
  if (!session) return null;
  const status = statusOf(session);
  return <button type="button" className="fu-item-session" data-tone={STATUS_DOT[status]}
    {...actionClick(newTab => openSession(id, newTab))}>
    <span className="fu-item-session-state"><i aria-hidden />{STATUS_LABEL[status]}</span>
    <span aria-hidden className="fu-item-session-divider">·</span>
    <span className="fu-item-session-title">{session.title}</span><ArrowUpRight size={12} aria-hidden />
  </button>;
});

/** The items as checkboxes; with `where`, a check is saved (else, a copy with no row yet, they are read only). */
export function FollowupItems({ followup, where, trailing, editing, className = 'fu-items' }: {
  followup: Followup;
  where: Pick<FollowupRow, 'id' | 'sessionId' | 'turn'> | null;
  /** Drawn after an item's label (the pinned followup's ··· menu). */
  trailing?: (item: number, text: string) => ReactNode;
  editing?: {
    text: (index: number) => ReactNode;
    check: (index: number, checked: boolean) => void;
  };
  className?: string;
}) {
  const Label = editing ? 'div' : 'label';
  return <FollowupList items={followup.items} className={className} renderItem={(entry, item) => <>
      <div className="fu-item-row">
        <Label className="fu-item-label">
          <input type="checkbox" checked={entry.checked} aria-label={entry.text || "New todo"} disabled={(!where && !editing) || Boolean(followup.runSessionId && hasSubsteps(followup, item))}
            onChange={(event) => { if (editing) editing.check(item, event.currentTarget.checked); else if (where) void checkItem(where, item, event.currentTarget.checked, followup.items); }} />
          {editing ? editing.text(item) : <span>{entry.text}</span>}
        </Label>
        {trailing?.(item, entry.text)}
      </div>
      {!editing && entry.launchedSessionId && <ItemSession id={entry.launchedSessionId} />}
    </>} />;
}

export function FollowupActions({ row }: { row: Pick<FollowupRow, 'id' | 'title' | 'sessionId' | 'turn' | 'followupArchived'> }) {
  const wasOpen = useRef(false);
  return <div className="fu-actions interaction-card-actions">
    {!row.followupArchived && <button type="button" className="secondary-button" aria-label={`Edit ${row.title}`}
      onClick={() => setEditingFollowup(row.id)}>Edit</button>}
    <button type="button" className="fu-pin" aria-label={`More actions for ${row.title}`} title="More actions" aria-haspopup="menu"
      onPointerDown={event => { wasOpen.current = menuOpenFrom(event.currentTarget); }}
      onClick={event => {
        if (!wasOpen.current || event.detail === 0) {
          const action = row.followupArchived ? 'Restore' : 'Archive';
          openFrom(event.currentTarget, [{ id: action, label: action }], () => void archiveFollowup(row, !row.followupArchived));
        }
        wasOpen.current = false;
      }}><Ellipsis size={16} aria-hidden /></button>
  </div>;
}

export function PinButton({ row }: { row: Pick<FollowupRow, 'id' | 'title'> }) {
  const pinned = useApp((s) => s.followups?.pinned === row.id);
  return <button type="button" className={`fu-pin${pinned ? ' on' : ''}`} aria-pressed={pinned}
    aria-label={pinned ? `Hide ${row.title} from the sidebar` : `Show ${row.title} in the sidebar`} title={pinned ? 'Hide from the sidebar' : 'Show beside every page'}
    onClick={() => void pinFollowup(pinned ? null : row.id)}>
    <Pin size={14} aria-hidden />{pinned ? 'In sidebar' : 'Show in sidebar'}
  </button>;
}

export const ProjectName = memo(function ProjectName({ projectId }: { projectId: string | null }) {
  const name = useApp((s) => projectId ? s.workspace?.projects.find((p) => p.id === projectId)?.name ?? s.workspace?.archived.projects.find((p) => p.id === projectId)?.name : undefined);
  return <>{name ?? 'No project'}</>;
});

/** Measure the list itself so wrapping, font changes, and edits update the disclosure. */
function CardPreview({ row }: { row: FollowupRow }) {
  const content = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const id = useId();
  const limit = 240;
  useLayoutEffect(() => {
    const element = content.current!;
    const measure = () => setOverflows(element.offsetHeight > limit);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return <>
    <div id={id} className="fu-preview" style={{ maxHeight: expanded ? undefined : limit }}>
      <div ref={content}><FollowupItems followup={row} where={row.followupArchived ? null : row} /></div>
    </div>
    {overflows && <button className="fu-source fu-more" aria-expanded={expanded} aria-controls={id}
      onClick={() => setExpanded(!expanded)}>{expanded ? 'See less' : 'See more'}</button>}
  </>;
}

/** The card on the Followups tab. */
export const FollowupCard = memo(function FollowupCard({ row }: { row: FollowupRow }) {
  const titleId = useId();
  return <InteractionCard title={row.title} headingId={titleId}
      footer={<div className="fu-foot">
        {row.sessionId && <button type="button" className="fu-source" onClick={(e) => openSource(row, wantsNewTab(e))}>
        <span className="fu-source-title">{row.sessionTitle}</span><ArrowUpRight size={13} aria-hidden />
      </button>}
      <FollowupActions row={row} />
      </div>}><article className="fu-card" data-followup-id={row.id} aria-labelledby={titleId} tabIndex={-1}>
    <div className="fu-meta"><span><ProjectName projectId={row.projectId} /></span>{!row.followupArchived && <PinButton row={row} />}</div>
    <FollowupProgress followup={row} row={row} />
    <CardPreview row={row} />

  </article></InteractionCard>;
});
