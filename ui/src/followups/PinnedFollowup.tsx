import { Editor } from './EditFollowup.tsx';
// The pinned followup (design/bearings-followups/): a column at the right of the window, beside whatever page or
// session is open, until × closes it, which unpins it. Not a panel that slides over the page: it takes its own column
// of the window's grid (App.tsx), and its left edge drags to resize it like every side column. Each item has a ··· menu, from the keyboard too: Start session, Ask a question.
import { useRef, useState } from 'react';
import { ArrowUpRight, Ellipsis, Pin, X } from 'lucide-react';
import type { FollowupRow } from '@kestrel/server/followups';
import { useApp } from '../store.ts';
import { FOLLOWUP_WIDTH } from '@kestrel/server/sidebar';
import { ResizeEdge } from '../components/ResizeEdge.tsx';
import { tabActions } from '../tabsStore.ts';
// The column's width is the window's own, kept with the other column widths (shared/sidebar.ts `followupWidth`).
import { menuOpenFrom, openFrom } from '../components/controls/anchor.ts';
import { wantsNewTab } from '../route.ts';
import { openSource, pinFollowup } from './actions.ts';
import { FollowupActions, FollowupItems, FollowupProgress, ProjectName } from './FollowupCard.tsx';
import { ItemDialog, type ItemAction } from './ItemDialog.tsx';

/** Temporarily show the active editor in the same column as the saved pin. */
export const usePinnedFollowup = (): FollowupRow | null =>
  useApp(s => s.followups?.rows.find(row => row.id === (s.editingFollowup ?? s.followups?.pinned)) ?? null);

export function PinnedFollowup({ row, width }: { row: FollowupRow; width: number }) {
  const editing = useApp(s => s.editingFollowup === row.id);
  const [action, setAction] = useState<ItemAction | null>(null);
  return <aside className="fu-pinned" aria-label={editing ? "Edit followup" : "Pinned followup"}>
    {/* Like every side column: drag its left edge, double-click for the usual width, arrow keys when focused. */}
    <ResizeEdge width={width} limits={FOLLOWUP_WIDTH} onResize={tabActions.setFollowupWidth} label="Resize followup sidebar" />
    {editing ? <Editor row={row} header={(onClose, busy) => <PinnedHeader editing onClose={onClose} busy={busy} />} /> : <>
    <PinnedHeader onClose={() => void pinFollowup(null)} />
    <section className="fu-railbody">
      <div className="fu-meta"><span><ProjectName projectId={row.projectId} /></span></div>
      <h2>{row.title}</h2>
      <FollowupProgress followup={row} />
      <FollowupItems followup={row} where={row} className="fu-items fu-pin-items"
        trailing={(item, text) => <ItemMenu text={text} onPick={(kind) => setAction({ kind, item })} />} />
    </section>
    <footer className="fu-origin">
      <button type="button" className="fu-source" onClick={(e) => openSource(row, wantsNewTab(e))}>
        {row.sessionTitle} <ArrowUpRight size={13} aria-hidden />
      </button>
      <FollowupActions row={row} />
    </footer>
    </>}
    {action && <ItemDialog row={row} action={action} onClose={() => setAction(null)} />}
  </aside>;
}

function PinnedHeader({ onClose, busy = false, editing = false }: { onClose: () => void; busy?: boolean; editing?: boolean }) {
  return <header className="fu-railhead">
      <b>{editing ? 'Edit followup' : <><Pin size={14} aria-hidden /> Pinned followup</>}</b>
      <button type="button" className="fu-close" aria-label={editing ? 'Close editor' : 'Close pinned followup'} title={editing ? 'Close editor' : 'Close and unpin'} disabled={busy} onClick={onClose}>
        <X size={16} aria-hidden />
      </button>
    </header>;
}

function ItemMenu({ text, onPick }: { text: string; onPick: (kind: ItemAction['kind']) => void }) {
  const wasOpen = useRef(false);
  return <button type="button" className="fu-item-menu" aria-label={`Actions for ${text}`} title="Actions" aria-haspopup="menu"
    onPointerDown={(e) => { wasOpen.current = menuOpenFrom(e.currentTarget); }}
    onClick={(e) => {
      if (!wasOpen.current || e.detail === 0) openFrom(e.currentTarget, [
        { id: 'start', label: 'Start session' },
        { id: 'ask', label: 'Ask a question' },
      ], (picked) => onPick(picked.id === 'ask' ? 'ask' : 'start'));
      wasOpen.current = false;
    }}>
    <Ellipsis size={16} aria-hidden />
  </button>;
}
