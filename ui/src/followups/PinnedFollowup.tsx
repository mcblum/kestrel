import { WorkflowSplit } from './WorkflowSplit.tsx';
import { ProjectChoicePicker } from '../components/ProjectPicker.tsx';
import { Editor } from './EditFollowup.tsx';
// The followup column follows the active session unless its pin is pressed. The editor temporarily
// occupies the same column. Closing the column also clears the pin.
import { Children, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, Ellipsis, Pin, Plus, X } from 'lucide-react';
import { doneCount, type FollowupRow } from '@kestrel/factories';
import { appStore, NEW_FOLLOWUP, openNewFollowup, toggleFollowupLock, useApp } from '../store.ts';
import { FOLLOWUP_WIDTH } from '@kestrel/agent-contract/sidebar';
import { ResizeEdge } from '../components/ResizeEdge.tsx';
import { tabActions } from '../tabsStore.ts';
// The column's width is the window's own, kept with the other column widths (shared/sidebar.ts `followupWidth`).
import { menuOpenFrom, openFrom } from '../components/controls/anchor.ts';
import { openSession, wantsNewTab } from '../route.ts';
import { openSource, pinFollowup } from './actions.ts';
import { FollowupActions, FollowupProgress, ProjectName, type ItemMenuOf } from './FollowupCard.tsx';
import { runningFirst, type ListStatus } from './plan/list-status.ts';
import { useListStatuses } from './plan/usePlan.ts';
import { AddItem } from './AddItem.tsx';
import { PinnedItems } from './DecisionPages.tsx';
import { ItemDialog, type ItemAction } from './ItemDialog.tsx';

const blank: FollowupRow = { id: NEW_FOLLOWUP, sessionId: null, turn: '', replyId: null, at: 0,
  archived: false, projectId: null, sessionTitle: '', title: '', items: [{ text: '', checked: false }] };

/** Temporarily show the active editor in the same column as the saved pin. */
export const usePinnedFollowup = (): FollowupRow | null =>
  useApp(s => s.editingFollowup === NEW_FOLLOWUP ? blank : s.followups?.rows.find(row => row.id === (s.editingFollowup ?? s.followupShown)) ?? null);

export function PinnedFollowup({ row, width, children }: { row: FollowupRow; width: number; children?: React.ReactNode }) {
  const editing = useApp(s => s.editingFollowup === row.id);
  const body = useRef<HTMLElement>(null);
  const [action, setAction] = useState<ItemAction | null>(null);
  // One menu per item, from its ··· and a right-click alike (FollowupItems adds Copy text).
  const actionsOf = (item: number): ItemMenuOf => {
    const id = row.items[item]?.launchedSessionId;
    return itemActions(id, (kind) => {
      if (kind === 'start' && id) {
        const status = linkedSessionStatus(id);
        if (status === 'live') return openSession(id);
        if (status === 'missing') return;
      }
      setAction({ kind, item });
    });
  };
  return <aside className="fu-pinned" aria-label={row === blank ? "New Followup" : editing ? "Edit followup" : "Followup in the sidebar"}>
    {/* Like every side column: drag its left edge, double-click for the usual width, arrow keys when focused. */}
    <ResizeEdge width={width} limits={FOLLOWUP_WIDTH} onResize={tabActions.setFollowupWidth} label="Resize followup sidebar" />
    {editing ? <Editor row={row} header={(onClose, busy) => <PinnedHeader editing={row === blank ? "New Followup" : "Edit followup"} onClose={onClose} busy={busy} />} /> : <>
    <PinnedHeader onClose={() => void pinFollowup(null)} />
    <section ref={body} className="fu-railbody">
      <h2 className="rc-title"><FollowupPicker current={row} /></h2>
      <FollowupProgress followup={row} row={row} />
      <PinnedItems row={row} menu={actionsOf} trailing={(text, menu) => <ItemMenu text={text} menu={menu} />} />
    </section>
    {!row.followupArchived && <AddItem row={row} list={body} />}
    <footer className="fu-origin">
      {/* The project where the editor has it, and under it the session the list came from. */}
      <div className="fu-origin-lines">
        <span className="fu-origin-project"><ProjectName projectId={row.projectId} /></span>
        {row.sessionId && <button type="button" className="fu-source" title={row.sessionTitle} onClick={(e) => openSource(row, wantsNewTab(e))}>
          <span className="fu-source-title">{row.sessionTitle}</span><ArrowUpRight size={13} aria-hidden />
        </button>}
      </div>
      <FollowupActions row={row} />
    </footer>
    </>}
    {/* The two conditional panes can leave a truthy [false, false]. Only reserve space for open panes. */}
    {Children.toArray(children).length > 0 && <WorkflowSplit>{children}</WorkflowSplit>}
    {action && <ItemDialog row={row} action={action} onClose={() => setAction(null)} />}
  </aside>;
}

/** In place of a running followup's letter: amber when it needs the user, pulsing while something works. Its words are beside it. */
const ListMark = ({ mark }: Pick<ListStatus, 'mark'>) => <i className={mark === 'working' ? 'working-pulse' : `status-dot ${mark === 'needs' ? 'amber' : 'idle'}`} />;

/** The followup's name at the top of the column: a finder, like the project picker, to show another (Matt, 2026-12-06). Those running come first. */
function FollowupPicker({ current }: { current: FollowupRow }) {
  const rows = useApp(s => s.followups?.rows);
  const projects = useApp(s => s.workspace?.projects);
  const listed = useMemo(() => (rows ?? []).filter(row => !row.followupArchived || row.id === current.id), [rows, current.id]);
  const statuses = useListStatuses(listed);
  const choices = runningFirst(listed.map(row => ({ row, status: statuses.get(row.id) ?? null }))).map(({ row, status }) => {
    const project = projects?.find(p => p.id === row.projectId)?.name;
    return { value: row.id, label: row.title || 'Untitled followup', mark: status ? <ListMark mark={status.mark} /> : undefined,
      detail: <small>{[status?.words, project, `${doneCount(row)} of ${row.items.length} done`].filter(Boolean).join(' · ')}</small> };
  });
  return <div className="rc-select"><ProjectChoicePicker label="Followup" dialogLabel="Choose a followup" noun="followup" value={current.id} choices={choices} onSelect={id => void pinFollowup(id)}
    create={{ label: 'New followup', run: openNewFollowup }} /></div>;
}

function PinnedHeader({ onClose, busy = false, editing }: { onClose: () => void; busy?: boolean; editing?: string }) {
  const locked = useApp(s => s.followupLocked);
  const tip = locked ? 'Unpin and follow the active session' : 'Pin this followup while switching sessions';
  return <header className="fu-railhead">
      <b>{editing ?? 'Followups'}</b>
      {!editing && <button type="button" className="fu-close fu-new" aria-label="New followup" title="New followup" onClick={openNewFollowup}><Plus size={16} aria-hidden /></button>}
      {!editing && <button type="button" className="fu-close fu-lock" aria-pressed={locked} aria-label={tip} title={tip} onClick={toggleFollowupLock}>
        <Pin size={14} aria-hidden />
      </button>}
      <button type="button" className="fu-close" aria-label={editing ? 'Close editor' : 'Close followups'} title={editing ? 'Close editor' : 'Close'} disabled={busy} onClick={onClose}>
        <X size={16} aria-hidden />
      </button>
    </header>;
}

function linkedSessionStatus(id: string) {
  const { sessionsById, workspace } = appStore.get();
  if (sessionsById.has(id)) return 'live';
  return workspace?.archived.sessions.some(session => session.id === id) ? 'archived' : 'missing';
}

/** What an item of the pinned followup offers: its session (open it, or start one), or a question about it. */
function itemActions(sessionId: string | undefined, onPick: (kind: ItemAction['kind']) => void): ItemMenuOf {
  const status = sessionId && linkedSessionStatus(sessionId);
  return {
    items: [
      status === 'missing' ? { id: 'start', label: 'Session unavailable here', disabled: true }
        : { id: 'start', label: status === 'live' ? 'Open session' : 'Start session' },
      { id: 'ask', label: 'Ask a question' },
    ],
    onPick: (picked) => onPick(picked.id === 'ask' ? 'ask' : 'start'),
  };
}

function ItemMenu({ text, menu }: { text: string; menu: (button: HTMLElement) => ItemMenuOf }) {
  const wasOpen = useRef(false);
  return <button type="button" className="fu-item-menu" aria-label={`Actions for ${text}`} title="Actions" aria-haspopup="menu"
    onPointerDown={(e) => { wasOpen.current = menuOpenFrom(e.currentTarget); }}
    onClick={(e) => {
      if (!wasOpen.current || e.detail === 0) {
        const { items, onPick } = menu(e.currentTarget);
        openFrom(e.currentTarget, items, onPick);
      }
      wasOpen.current = false;
    }}>
    <Ellipsis size={16} aria-hidden />
  </button>;
}
