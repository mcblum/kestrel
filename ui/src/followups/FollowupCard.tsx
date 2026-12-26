import { PageSection } from '../components/PageSection.tsx';
// A followup's checklist as a card (design/bearings-followups/): on the Bearings Followups tab, with its project, Pin
// and the session it came from; and under the reply it came from, labelled Followup. Every copy reads the one row in
// the store, so a check made in one shows in all of them.
import { memo, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, Ellipsis, Pin } from 'lucide-react';
import { hasSubsteps, doneCount, itemNote, type FollowupRow } from '@kestrel/factories';
import type { Followup } from '@kestrel/agent-contract/core';
import { appStore, reportRefusal, setEditingFollowup, useApp } from '../store.ts';
import { archiveFollowup, checkItem, openSource, pinFollowup } from './actions.ts';
import { RunFollowup } from './RunFollowup.tsx';
import { FollowupList } from './FollowupList.tsx';
import { menuOpenFrom, openFrom } from '../components/controls/anchor.ts';
import type { MenuItem } from '@kestrel/agent-contract/core';
import { contextMenu } from '../menuState.ts';
import { STATUS_DOT, STATUS_LABEL, statusOf } from '@kestrel/agent-contract/core';
import { actionClick, openSession, wantsNewTab } from '../route.ts';

/** "1 of 3 complete" and its bar. */
export function FollowupProgress({ followup, row, masonry = false }: { followup: Followup; row?: FollowupRow | null; masonry?: boolean }) {
  const done = doneCount(followup);
  const total = followup.items.length;
  return <>
    {followup.description && (masonry ? <CardDescription text={followup.description} />
      : <p className="fu-description">{followup.description}</p>)}
    <div className="fu-progress-heading">
      <small className="fu-count" aria-live="polite">{done} of {total} complete</small>
      {row && <div className="fu-run-actions"><RunFollowup row={row} /></div>}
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
  return <button type="button" className="fu-item-session" data-tone={STATUS_DOT[status]} title={`${STATUS_LABEL[status]} · ${session.title}`}
    {...actionClick(newTab => openSession(id, newTab))}>
    <span className="fu-item-session-state"><i aria-hidden />{STATUS_LABEL[status]}</span>
    <span aria-hidden className="fu-item-session-divider">·</span>
    <span className="fu-item-session-title">{session.title}</span><ArrowUpRight size={12} aria-hidden />
  </button>;
});

/** An item's own menu: what the caller offers for it (the pinned followup's Open or Start session, Ask a question), then Copy text. */
export interface ItemMenuOf {
  items: MenuItem[];
  onPick: (picked: MenuItem) => void;
}
const COPY_TEXT: MenuItem = { id: 'copy-text', label: 'Copy text' };

/** The one menu an item has, from its ··· and a right-click alike: the caller's items, then Copy text. */
function itemMenu(text: string, own?: ItemMenuOf): ItemMenuOf {
  return {
    items: [...(own?.items ?? []), COPY_TEXT],
    onPick: (picked) => picked.id === COPY_TEXT.id ? void navigator.clipboard.writeText(text).catch(() => undefined) : own?.onPick(picked),
  };
}

/** The items as checkboxes; with `where`, a check is saved (else, a copy with no row yet, they are read only). */
export function FollowupItems({ followup, where, visible, trailing, menu, editing, className = 'fu-items' }: {
  followup: Followup;
  visible?: ReadonlySet<number>;
  /** What an item's menu offers besides Copy text (right-click, and the ··· that `trailing` draws). */
  menu?: (item: number, text: string) => ItemMenuOf;
  where: Pick<FollowupRow, 'id' | 'sessionId' | 'turn'> | null;
  /** Drawn after an item's label (the pinned followup's ··· menu, asked for when it opens). */
  trailing?: (text: string, menu: (button: HTMLElement) => ItemMenuOf) => ReactNode;
  editing?: {
    text: (index: number) => ReactNode;
    check: (index: number, checked: boolean) => void;
  };
  className?: string;
}) {
  const Label = editing ? 'div' : 'label';
  // Items shown whole where a long one is cut to two lines (followups.css), by their key.
  const [whole, setWhole] = useState<ReadonlySet<string>>(new Set());
  const keyOf = (item: number) => followup.items[item]?.key ?? String(item);
  function menuOf(item: number, text: string, within: HTMLElement): ItemMenuOf {
    const own = itemMenu(text, menu?.(item, text));
    const key = keyOf(item);
    const words = within.closest('.fu-item-row')?.querySelector('.fu-item-text');
    if (!whole.has(key) && !(words && words.scrollHeight > words.clientHeight + 1)) return own;
    return {
      items: [...own.items, { id: 'whole', label: whole.has(key) ? 'Show less' : 'Show full text' }],
      onPick: (picked) => picked.id === 'whole' ? setWhole((now) => now.has(key) ? new Set([...now].filter((k) => k !== key)) : new Set([...now, key])) : own.onPick(picked),
    };
  }
  return <FollowupList items={followup.items} visible={visible} className={className} renderItem={(entry, item) => <>
      <div className="fu-item-row" onContextMenu={editing ? undefined : (event) => {
        event.preventDefault();
        const { items, onPick } = menuOf(item, entry.text, event.currentTarget);
        contextMenu.open(event.clientX, event.clientY, items, { onPick });
      }}>
        <Label className="fu-item-label">
          <span className="fu-check"><input type="checkbox" checked={entry.checked} aria-label={entry.text || "New todo"} disabled={(!where && !editing) || Boolean(followup.runSessionId && hasSubsteps(followup, item))}
            onChange={(event) => { if (editing) editing.check(item, event.currentTarget.checked); else if (where) void checkItem(where, item, event.currentTarget.checked, followup.items); }} /></span>
          {editing ? editing.text(item) : <span className="fu-item-text" data-whole={whole.has(keyOf(item)) || undefined}>{entry.text}</span>}
        </Label>
        {trailing?.(entry.text, (button) => menuOf(item, entry.text, button))}
      </div>
      {!editing && itemNote(entry) && <small className="fu-count fu-item-note">{itemNote(entry)}</small>}
      {!editing && entry.launchedSessionId && <ItemSession id={entry.launchedSessionId} />}
    </>} />;
}

export function FollowupActions({ row }: { row: Pick<FollowupRow, 'id' | 'title' | 'followupArchived'> }) {
  const wasOpen = useRef(false);
  return <div className="fu-actions interaction-card-actions">
    {!row.followupArchived && <button type="button" className="secondary-button small" aria-label={`Edit ${row.title}`}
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
  const pinned = useApp((s) => s.followupShown === row.id);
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

function CardDescription({ text }: { text: string }) {
  const paragraph = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const id = useId();
  useLayoutEffect(() => {
    const element = paragraph.current!;
    const measure = () => setOverflows(element.scrollHeight > 2 * parseFloat(getComputedStyle(element).lineHeight) + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text]);
  return <div className="fu-card-description">
    <p id={id} ref={paragraph} className="fu-description" data-expanded={expanded && overflows}>{text}</p>
    {overflows && <button type="button" className="fu-source" aria-expanded={expanded} aria-controls={id}
      onClick={() => setExpanded(!expanded)}>{expanded ? 'Show less' : 'Show more'}</button>}
  </div>;
}

/** Preview the next three open steps with their parent labels. Keep indices in the full outline. */
function previewSteps(items: Followup['items']) {
  if (items.length <= 3) return undefined;
  const visible = new Set<number>();
  const parents: number[] = [];
  let remaining = 3;
  for (const [index, item] of items.entries()) {
    parents.length = item.depth ?? 0;
    if (!item.checked) {
      for (const parent of parents) visible.add(parent);
      visible.add(index);
      if (--remaining === 0) break;
    }
    parents.push(index);
  }
  if (!visible.size) return new Set([0, 1, 2]);
  return visible.size === items.length ? undefined : visible;
}

function CardPreview({ row }: { row: FollowupRow }) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const preview = previewSteps(row.items);
  return <>
    <div id={id}>
      <FollowupItems followup={row} where={row.followupArchived ? null : row} visible={expanded ? undefined : preview} />
    </div>
    {preview && <button className="fu-source fu-more" aria-expanded={expanded} aria-controls={id}
      onClick={() => setExpanded(!expanded)}>{expanded ? 'Show fewer steps' : `Show all ${row.items.length} steps`}</button>}
  </>;
}

/** The card on the Followups tab. */
export const FollowupCard = memo(function FollowupCard({ row }: { row: FollowupRow }) {
  const titleId = useId();
  const selected = useApp(s => (s.editingFollowup ?? s.followupShown) === row.id);
  function showInSidebar() {
    if (selected) return;
    if (appStore.get().editingFollowup) return reportRefusal('Save or close the current followup editor first.');
    void pinFollowup(row.id);
  }
  return <PageSection titleId={titleId}
      className={`fu-wall-card${row.followupArchived ? '' : ' fu-selectable'}${selected ? ' fu-selected' : ''}`}
      headingAction={<span className="fu-card-project"><ProjectName projectId={row.projectId} /></span>}
      title={row.followupArchived ? row.title : <button type="button" className="fu-select-title" aria-pressed={selected}
        onClick={showInSidebar}>{row.title}</button>}
      onClick={row.followupArchived ? undefined : e => {
        if (e.target instanceof Element && !e.target.closest('button, input, label, a, dialog') && !window.getSelection()?.toString()) showInSidebar();
      }}>
    <div className="fu-card" data-followup-id={row.id} tabIndex={-1}>
      <FollowupProgress followup={row} row={row} masonry />
      <CardPreview row={row} />
    </div>
    <div className="fu-foot">
      {row.sessionId && <button type="button" className="fu-source" title={row.sessionTitle} onClick={(e) => openSource(row, wantsNewTab(e))}>
        <span className="fu-source-title">{row.sessionTitle}</span><ArrowUpRight size={13} aria-hidden />
      </button>}
      <FollowupActions row={row} />
    </div>
  </PageSection>;
});
