// The Bearings Followups tab (design/bearings-followups/): every followup as a card, newest first, in two columns.
// A link from the Daily brief's Still open (`focus`) scrolls its card into view and moves the focus to it.
import { useEffect, useRef } from 'react';
import { useApp } from '../store.ts';
import { useShowsLists } from './discussion.ts';
import { FollowupCard } from './FollowupCard.tsx';

export function FollowupsWall({ focus, onFocused }: { focus: string | null; onFocused: () => void }) {
  const wall = useRef<HTMLDivElement>(null);
  useShowsLists();
  const view = useApp((s) => s.followups);
  useEffect(() => {
    if (!focus || !view) return;
    const card = wall.current?.querySelector<HTMLElement>(`[data-followup-id="${CSS.escape(focus)}"]`);
    if (card) {
      card.scrollIntoView({ block: 'nearest' });
      card.focus();
    }
    onFocused();
  }, [focus, view, onFocused]);
  if (!view) return <p className="br-muted">Loading…</p>;
  if (!view.rows.length) {
    return <div className="empty">
      <h2>No followups yet.</h2>
      <p>Choose New Followup to write a checklist, or use Followup under a finished reply to save its next steps.</p>
    </div>;
  }
  const active = view.rows.filter(row => !row.followupArchived);
  const archived = view.rows.filter(row => row.followupArchived);
  return <div ref={wall}>
    {active.length ? <div className="fu-wall">{active.map(row => <FollowupCard key={row.id} row={row} />)}</div>
      : <p className="br-muted">No active followups.</p>}
    {archived.length > 0 && <details className="fu-archive">
      <summary>Archived followups ({archived.length})</summary>
      <div className="fu-wall">{archived.map(row => <FollowupCard key={row.id} row={row} />)}</div>
    </details>}
  </div>;
}
