// The Bearings Followups tab (design/bearings-followups/): every followup as a card, newest first, in two columns.
// A link from the Daily brief's Still open (`focus`) scrolls its card into view and moves the focus to it.
import { useEffect, useRef } from 'react';
import { useApp } from '../store.ts';
import { FollowupCard } from './FollowupCard.tsx';

export function FollowupsWall({ focus, onFocused }: { focus: string | null; onFocused: () => void }) {
  const wall = useRef<HTMLDivElement>(null);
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
      <p>Under a finished reply, Followup turns the steps it recommends into a checklist, listed here.</p>
    </div>;
  }
  return <div className="fu-wall" ref={wall}>{view.rows.map((row) => <FollowupCard key={row.id} row={row} />)}</div>;
}
