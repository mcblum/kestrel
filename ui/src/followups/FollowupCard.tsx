import { PageSection } from '../components/PageSection.tsx';
// A followup's checklist as a card (design/bearings-followups/): on the Bearings Followups tab, with its project, Pin
// and the session it came from; and under the reply it came from, labelled Followup. Every copy reads the one row in
// the store, so a check made in one shows in all of them.
import { memo, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, Pin } from 'lucide-react';
import { actionText, hasSubsteps, doneCount, itemNote, needsDecision, type FollowupRow } from '@kestrel/factories';
import type { Followup } from '@kestrel/agent-contract/core';
import { appStore, reportRefusal, setEditingFollowup, useApp } from '../store.ts';
import { archiveFollowup, checkItem, openSource, pinFollowup } from './actions.ts';
import { RunFollowup } from './RunFollowup.tsx';
import { FollowupList } from './FollowupList.tsx';
import { ItemDetails, ItemTitle, useOpenItems, type ItemsHost } from './ItemDetails.tsx';
import { DecisionItem, DecisionScope, DecisionsLeft } from './Decision.tsx';
import { SplitButton } from '../components/SplitButton.tsx';
import type { MenuItem } from '@kestrel/agent-contract/core';
import { contextMenu } from '../menuState.ts';
import { STATUS_DOT, STATUS_LABEL, statusOf } from '@kestrel/agent-contract/core';
import { actionClick, openSession, wantsNewTab } from '../route.ts';

/** "1 of 3 complete" and its bar. */
export function FollowupProgress({ followup, row, masonry = false }: { followup: Followup; row?: FollowupRow | null; masonry?: boolean }) {
  const done = doneCount(followup);
  const total = followup.items.length;
  return <>
    <div className="fu-summary">
      {followup.description && (masonry ? <CardDescription text={followup.description} />
        : <p className="fu-description">{followup.description}</p>)}
      <div className="fu-progress-heading">
        <div className="fu-counts">
          {/* The column shows the short one where it is narrow. */}
          <small className="fu-count" aria-live="polite"><span className="fu-count-whole">{done} of {total} complete</span><span className="fu-count-short">{done}/{total} done</span></small>
          <DecisionsLeft followup={followup} row={row} />
        </div>
        {row && <div className="fu-run-actions"><RunFollowup row={row} /></div>}
      </div>
    </div>
    {row && <DecisionScope row={row} />}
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
export function FollowupItems({ followup, where, visible, lead, trailing, menu, editing, host = 'card', listId, className = 'fu-items' }: {
  followup: Followup & Pick<Partial<FollowupRow>, 'plan'>;
  visible?: ReadonlySet<number>;
  /** Drawn above an item. */
  lead?: (item: number) => ReactNode;
  /** What an item's menu offers besides Copy text (right-click, and the ··· that `trailing` draws). */
  menu?: (item: number, text: string) => ItemMenuOf;
  where: Pick<FollowupRow, 'id' | 'sessionId' | 'turn'> | null;
  /** Which place this list is drawn in, for what is open there. */
  host?: ItemsHost;
  /** The saved list's id, also where it is only read. */
  listId?: string;
  /** Drawn after an item's label (the pinned followup's ··· menu, asked for when it opens). */
  trailing?: (text: string, menu: (button: HTMLElement) => ItemMenuOf) => ReactNode;
  editing?: {
    text: (index: number) => ReactNode;
    check: (index: number, checked: boolean) => void;
    /** Whether the item is a question with no answer yet: it has no checkbox. */
    locked?: (index: number) => boolean;
    /** Drawn after the item's text, and what that opens under it. */
    toggle: (index: number) => ReactNode;
    details: (index: number) => ReactNode;
  };
  className?: string;
}) {
  const [open, toggleOpen] = useOpenItems(editing ? null : listId ?? where?.id ?? null, host, followup.items);
  const keyOf = (item: number) => followup.items[item]?.key ?? String(item);
  function menuOf(item: number, text: string, within: HTMLElement): ItemMenuOf {
    const { context, notes } = followup.items[item]!;
    const own = itemMenu([text, context, notes].filter(Boolean).join('\n\n'), menu?.(item, text));
    if (context || notes) return own;
    const key = keyOf(item);
    const words = within.closest('.fu-item-row')?.querySelector('.fu-item-text');
    if (!open.has(key) && !(words && words.scrollHeight > words.clientHeight + 1)) return own;
    return {
      items: [...own.items, { id: 'whole', label: open.has(key) ? 'Show less' : 'Show full text' }],
      onPick: (picked) => picked.id === 'whole' ? toggleOpen(key) : own.onPick(picked),
    };
  }
  /** An item with its checkbox; a question's, once its answer is taken up, names the chosen action. */
  const row = (entry: Followup['items'][number], item: number) => {
    const text = editing ? entry.text : actionText(entry, true);
    return <div className="fu-item-row" onContextMenu={editing ? undefined : (event) => {
        event.preventDefault();
        const { items, onPick } = menuOf(item, text, event.currentTarget);
        contextMenu.open(event.clientX, event.clientY, items, { onPick });
      }}>
        <div className="fu-item-label">
          {!editing?.locked?.(item) && <span className="fu-check"><input type="checkbox" checked={entry.checked} aria-label={`${entry.checked ? 'Reopen' : 'Complete'} ${text || 'new item'}`} disabled={(!where && !editing) || Boolean(followup.runSessionId && hasSubsteps(followup, item))}
            onChange={(event) => { if (editing) editing.check(item, event.currentTarget.checked); else if (where) void checkItem(where, item, event.currentTarget.checked, followup.items); }} /></span>}
          {editing ? editing.text(item) : <ItemTitle text={text} item={entry} expanded={open.has(keyOf(item))} onToggle={() => toggleOpen(keyOf(item))} />}
        </div>
        {editing?.toggle(item) ?? trailing?.(text, (button) => menuOf(item, text, button))}
      </div>;
  };
  const details = (entry: Followup['items'][number], item: number) => {
    if (editing) return editing.details(item);
    if (!open.has(keyOf(item))) return null;
    // A question's words are its own: only notes left on it from when it was an ordinary item are edited.
    const isEditable = where && !followup.followupArchived && (!entry.decision || entry.notes);
    return <ItemDetails item={entry} {...(isEditable ? { onEdit: () => setEditingFollowup(where.id, entry.key ?? null) } : {})} />;
  };
  const whole = (entry: Followup['items'][number], item: number) => <>{row(entry, item)}{details(entry, item)}</>;
  return <FollowupList items={followup.items} visible={visible} className={className} renderItem={(entry, item) => <>
      {lead?.(item)}
      {entry.decision && !editing ? <DecisionItem list={followup} where={where} listId={listId ?? where?.id ?? null} host={host} item={entry} settled={() => whole(entry, item)} /> : whole(entry, item)}
      {!editing && itemNote(entry) && <small className="fu-count fu-item-note">{itemNote(entry)}</small>}
      {!editing && entry.launchedSessionId && <ItemSession id={entry.launchedSessionId} />}
    </>} />;
}

/** Edit, with what else can be done to the list in its menu; an archived one is only restored. */
export function FollowupActions({ row }: { row: Pick<FollowupRow, 'id' | 'title' | 'followupArchived'> }) {
  return <div className="fu-actions interaction-card-actions">
    {row.followupArchived
      ? <button type="button" className="secondary-button small" aria-label={`Restore ${row.title}`} onClick={() => void archiveFollowup(row, false)}>Restore</button>
      : <SplitButton aria-label={`Edit ${row.title}`} onClick={() => setEditingFollowup(row.id)}
        menu={{ label: `More actions for ${row.title}`, items: [{ id: 'archive', label: 'Archive' }], onPick: () => void archiveFollowup(row, true) }}>Edit</SplitButton>}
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
  // A short list with a question in it is kept together.
  if (items.length <= (items.some((item) => item.decision) ? 5 : 3)) return undefined;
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
  const steps = useRef<HTMLDivElement>(null);
  function toggle() {
    setExpanded(!expanded);
    // Opened up to answer: the first question that was out of sight comes into view.
    const hidden = expanded ? undefined : row.items.find((item, index) => item.key && !preview?.has(index) && needsDecision(item, !!item.launchedSessionId));
    if (hidden) requestAnimationFrame(() => steps.current?.querySelector(`[data-decision="${CSS.escape(hidden.key!)}"]`)?.scrollIntoView({ block: 'nearest' }));
  }
  return <>
    <div id={id} ref={steps}>
      <FollowupItems followup={row} where={row.followupArchived ? null : row} listId={row.id} visible={expanded ? undefined : preview} />
    </div>
    {preview && <button className="fu-source fu-more" aria-expanded={expanded} aria-controls={id}
      onClick={toggle}>{expanded ? 'Show fewer steps' : `Show all ${row.items.length} steps`}</button>}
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
        if (e.target instanceof Element && !e.target.closest('button, input, label, a, dialog, .fu-items') && !window.getSelection()?.toString()) showInSidebar();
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
