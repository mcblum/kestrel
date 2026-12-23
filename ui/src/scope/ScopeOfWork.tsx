// The Scope of Work (design/scope-of-work/pane.md, approved by Matt 2026-12-17): what one orchestrator delegated and
// queued, and what was decided to be out of scope, as one list. One block for the session's right-hand column and the
// workstream page; its rows come from the one rule (`scopeView` in packages/agent-contract/src/delegation/scope-of-work.ts), so a phone
// draws the same. Started parts first (finished ones at the top), then a divider and the queue in run order, each
// queued part moved by dragging its grip or, with the grip focused, by the Up and Down arrows.
import { useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import { ArrowUpRight, Check, ChevronDown, ChevronRight, CircleAlert, GitBranch, GitCompareArrows, GitMerge, GripVertical, Hammer, PenTool, SearchCheck } from 'lucide-react';
import { rowDetail, scopeView, type QueuedRow, type ScopeRow, type ScopeView } from '@kestrel/agent-contract/delegation';
import { setApp, useApp } from '../store.ts';
import { openSession, wantsNewTab } from '../route.ts';
import { withScopeRow } from './column.ts';
import { moveQueued, removeQueued, saveOutOfScope } from './actions.ts';
import './scope-of-work.css';

/** The scope of one session as its rows draw it, from the store's one copy of the scopes, sessions and links. */
export function useScopeView(sessionId: string | null): ScopeView | null {
  const scopes = useApp((s) => s.scopes);
  const sessions = useApp((s) => s.workspace?.sessions);
  const links = useApp((s) => s.workspace?.links);
  return useMemo(() => {
    if (!sessionId || !sessions || !links) return null;
    return scopeView(sessionId, scopes?.scopes.find((d) => d.sessionId === sessionId), { sessions, links });
  }, [sessionId, scopes, sessions, links]);
}

/** Whether a session has anything to show in a scope: a part started or queued, or an out-of-scope line. */
export const scopeHasRows = (view: ScopeView | null): boolean =>
  !!view && (view.rows.length + view.queued.length + view.outOfScope.length > 0);

const ROLE_ICON = { Design: PenTool, Review: SearchCheck } as Record<string, typeof Hammer>;

/** A started row's icon: where it stands once it is finished or held at a merge, else what kind of part it is. */
function StateIcon({ row }: { row: ScopeRow }) {
  const Icon = row.state === 'handed-back' ? Check
    : row.state === 'merged' ? GitMerge
    : row.state === 'awaiting-merge' ? GitCompareArrows
    : row.state === 'conflict' ? CircleAlert
    : (row.role && ROLE_ICON[row.role]) || Hammer;
  return <Icon size={15} aria-hidden />;
}

function useOpenRows(sessionId: string): [ReadonlySet<string>, (id: string, open: boolean) => void] {
  const rows = useApp((s) => s.scopeColumn.rows[sessionId]);
  const column = useApp((s) => s.scopeColumn);
  const open = useMemo(() => new Set(rows ?? []), [rows]);
  return [open, (id, isOpen) => setApp({ scopeColumn: withScopeRow(column, sessionId, id, isOpen) })];
}

interface ToggleProps {
  title: string;
  line: string;
  open: boolean;
  toggle: () => void;
  icon?: ReactNode;
  /** What stands at the end until hover, focus or opening shows the chevron: the amber dot, a failure's mark. */
  mark?: ReactNode;
}

/** The row's one button: icon, title and its line, each on one line with the full text in a tooltip. */
function PartToggle({ title, line, open, toggle, icon, mark }: ToggleProps) {
  const Arrow = open ? ChevronDown : ChevronRight;
  return <button type="button" className="part-toggle" title={title} aria-label={`${title}, ${line}`} aria-expanded={open} onClick={toggle}>
    {icon}
    <span className="part-label"><strong>{title}</strong><small>{line}</small></span>
    <span className={`part-end${mark ? ' marked' : ''}`}>{mark}<Arrow size={14} aria-hidden /></span>
  </button>;
}

/** A started part: its state, title and line; opened, when, where it merged from and to, and a way to its session. */
function StartedRow({ row, branch, open, toggle }: { row: ScopeRow; branch: string | null; open: boolean; toggle: () => void }) {
  const mark = row.dot === 'amber' ? <i aria-label="Waiting on you" /> : null;
  return <div className="work-row" data-scope-row={row.id}>
    <PartToggle title={row.title} line={row.line} open={open} toggle={toggle} icon={<StateIcon row={row} />} mark={mark} />
    {open && <div className="part-detail">
      {row.state === 'merged' && row.branch ? <><p>From {row.branch}</p>{branch && <p>Merged into {branch}</p>}</> : <p>{rowDetail(row, Date.now())}</p>}
      {row.state !== 'merged' && row.branch && <p>{row.on ? `${row.branch} on ${row.on}` : row.branch}</p>}
      <button type="button" className="secondary-button small" onClick={(e) => openSession(row.id, wantsNewTab(e))}><ArrowUpRight aria-hidden />Open session</button>
    </div>}
  </div>;
}

/** Where a drag would drop: the gap before the queued row of this index (its length: after the last). */
type Gap = number;

/** The queued part's index the drop lands it at, from the gap it was dropped in, or null when it would not move. */
export function dropIndex(from: number, gap: Gap): number | null {
  const to = gap > from ? gap - 1 : gap;
  return to === from ? null : to;
}

const focusRow = (id: string, selector: string) => requestAnimationFrame(() => {
  const el = document.querySelector<HTMLElement>(`.plan [data-scope-row="${CSS.escape(id)}"] ${selector}`);
  el?.focus();
});

/** The queue after its divider: dimmer rows with a grip in the icon slot, opened to why each waits, its brief and Remove. */
function Queue({ view, open, toggle }: { view: ScopeView; open: ReadonlySet<string>; toggle: (id: string) => () => void }) {
  const [drag, setDrag] = useState<string | null>(null);
  const [gap, setGap] = useState<Gap>(-1);
  const [spoken, say] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const rows = view.queued;
  const from = drag ? rows.findIndex((q) => q.id === drag) : -1;
  const clear = () => { setDrag(null); setGap(-1); };

  /** Moves a part to an index, checked against the queue as it is now; says where it went and keeps focus on it. */
  const moveTo = async (id: string, to: number, keepFocus: boolean) => {
    const at = rows.findIndex((q) => q.id === id);
    if (at < 0 || to < 0 || to >= rows.length || to === at) return;
    const row = rows[at]!;
    if (await moveQueued(view.sessionId, id, to - at)) say(`${row.title}, position ${to + 1} of ${rows.length}`);
    if (keepFocus) focusRow(id, '.grip');
  };

  const over = (index: number) => (e: DragEvent<HTMLDivElement>) => {
    if (!drag) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const rect = e.currentTarget.getBoundingClientRect();
    const dest = index + Number(e.clientY > rect.top + rect.height / 2);
    setGap(from < 0 || dropIndex(from, dest) === null ? -1 : dest);
  };
  const drop = (e: DragEvent) => {
    e.preventDefault();
    const id = drag;
    const g = gap;
    clear();
    // The queue may have changed during the drag: the part is found again by its id.
    const at = id ? rows.findIndex((q) => q.id === id) : -1;
    const to = at >= 0 && g >= 0 ? dropIndex(at, g) : null;
    if (id && to !== null) void moveTo(id, to, false);
  };
  const keys = (row: QueuedRow) => (e: KeyboardEvent) => {
    if (e.key === 'Escape' && drag) { clear(); return; }
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    void moveTo(row.id, row.index + (e.key === 'ArrowUp' ? -1 : 1), true);
  };
  const remove = async (row: QueuedRow) => {
    const next = rows[row.index + 1] ?? rows[row.index - 1];
    await removeQueued(view.sessionId, [row]);
    if (next) focusRow(next.id, '.part-toggle');
  };

  if (rows.length === 0) return null;
  return <>
    <div className="spoken" role="status" aria-live="polite">{spoken}</div>
    <div ref={box} className="pending" onDrop={drop} onDragOver={(e) => drag && e.preventDefault()}
      onDragLeave={(e) => { if (!box.current?.contains(e.relatedTarget as Node | null)) setGap(-1); }}>
      {rows.map((q, i) => {
        const hint = `Reorder ${q.title}. Drag or use the up and down arrow keys.`;
        const target = gap === i ? 'before' : gap === rows.length && i === rows.length - 1 ? 'after' : undefined;
        return <div className="work-row" key={q.id} data-scope-row={q.id} data-target={target} data-drag={q.id === drag || undefined} onDragOver={over(i)}>
          <button type="button" className="grip" draggable aria-label={hint} onKeyDown={keys(q)} onDragEnd={clear}
            onDragStart={(e) => {
              e.dataTransfer.setData('text/plain', q.title);
              e.dataTransfer.effectAllowed = 'move';
              const rowEl = e.currentTarget.parentElement;
              if (rowEl) e.dataTransfer.setDragImage(rowEl, 16, 20);
              setDrag(q.id);
            }}><GripVertical size={15} aria-hidden /></button>
          <PartToggle title={q.title} line={q.line} open={open.has(q.id)} toggle={toggle(q.id)}
            mark={q.state === 'cannot-start' ? <CircleAlert className="cannot" size={14} aria-label="Cannot start" /> : null} />
          {open.has(q.id) && <div className="part-detail">
            <small>{q.status}</small>
            <p>{q.brief}</p>
            <button type="button" className="secondary-button small" onClick={() => void remove(q)}>Remove</button>
          </div>}
        </div>;
      })}
    </div>
  </>;
}

/**
 * What was decided to be out of scope, one a line; Edit types them, Save keeps them. The editor remembers the lines it
 * began from: when they changed elsewhere meanwhile, Save keeps nothing and the typed text, shows the lines as they are
 * now under it, and the next Save is made from those. Keyed by session where it is drawn, so a draft never follows the
 * user into another session's scope.
 */
function OutOfScope({ view }: { view: ScopeView }) {
  const [edit, setEdit] = useState<{ text: string; from: readonly string[]; changed: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (edit === null) return;
    setBusy(true);
    const result = await saveOutOfScope(view.sessionId, edit.text.split('\n'), edit.from);
    setBusy(false);
    if ('saved' in result) setEdit(null);
    else if ('changed' in result) setEdit((e) => e && { ...e, from: result.changed, changed: true });
  };
  return <footer>
    <div className="exclusions">Out of scope{edit === null && <button type="button" className="secondary-button small" onClick={() => setEdit({ text: view.outOfScope.join('\n'), from: view.outOfScope, changed: false })}>Edit</button>}</div>
    {edit !== null ? <div className="scope-out-edit">
      <textarea className="form-control" aria-label="Out of scope, one a line" rows={Math.max(3, edit.text.split('\n').length + 1)} value={edit.text} onChange={(e) => { const text = e.target.value; setEdit((d) => d && { ...d, text }); }} autoFocus />
      {edit.changed && <div className="scope-out-now" role="status">
        <small>Changed elsewhere. As they are now:</small>
        {edit.from.length ? <ul>{edit.from.map((line, i) => <li key={i}>{line}</li>)}</ul> : <small>Nothing set aside.</small>}
      </div>}
      <div className="commands">
        <button type="button" className="secondary-button small" disabled={busy} onClick={() => setEdit(null)}>Cancel</button>
        <button type="button" className="primary-button small" disabled={busy} onClick={() => void save()}>Save</button>
      </div>
    </div> : view.outOfScope.length ? <ul>{view.outOfScope.map((line, i) => <li key={i}>{line}</li>)}</ul> : <small>Nothing set aside yet.</small>}
  </footer>;
}

/** The block: the title and branch, the started parts, the queue, and what is out of scope. */
export function ScopeOfWork({ view, heading = true }: { view: ScopeView; heading?: boolean }) {
  const [open, setOpen] = useOpenRows(view.sessionId);
  const toggle = (id: string) => () => setOpen(id, !open.has(id));
  return <div className="plan sequence">
    {(heading || view.branch) && <div className="subject">
      {heading && <h2 className="rc-title" title={view.title} tabIndex={0}>{view.title}</h2>}
      {view.branch && <small title={`Shared worktree · ${view.branch}`} tabIndex={0}><GitBranch size={15} aria-hidden /><span>{view.branch}</span></small>}
    </div>}
    {view.rows.map((row) => <StartedRow key={row.id} row={row} branch={view.branch} open={open.has(row.id)} toggle={toggle(row.id)} />)}
    <Queue view={view} open={open} toggle={toggle} />
    <OutOfScope key={view.sessionId} view={view} />
  </div>;
}
