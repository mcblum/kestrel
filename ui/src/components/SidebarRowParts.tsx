// What every container row in the sidebar (group, project, tag) shares, so they cannot drift:
// - `foldClick`: a click anywhere on the row's name folds its list open or shut; Shift or Cmd-click,
//   or a middle click, opens the container's page in a new tab instead. The page itself is reached
//   from the row's menu ("Open … page").
// - `FoldChevron`: the chevron after the name, which only shows the state (it is not a button).
// - `useFold`, `FoldToggle`, `RollupDots`: a row that opens a conversation and also folds the rows under
//   it (a workstream's lead, a session with sessions under it): the remembered fold, the chevron after
//   the title that folds it, and, folded, one dot per kind of state among what is under it.
// - `RowOpen`: the arrow shown on hover or focus left of the …, which opens the container's page
//   (in a new tab with Shift or Cmd, as everywhere).
// - `RowMore`: the … shown on hover or focus just left of the + (or at the far right where there is
//   no +), which opens the same menu as a right-click on the row, under the button.
import type { DragEvent, MouseEvent } from 'react';
import { ArrowUpRight, ChevronDown, ChevronRight, Ellipsis } from 'lucide-react';
import { opener, openView, type View } from '../route.ts';
import { openRowMenu, type RowKind } from './sidebarMenuTarget.ts';
import { tabActions, useTabs } from '../tabsStore.ts';
import { rollupLabel } from './useRowDot.ts';

/** The click handlers of a container row's name: fold it, or open its page in a new tab. */
export function foldClick(view: View, toggle: () => void) {
  const handlers = opener(newTab => openView(view, newTab));
  return { ...handlers, onClick: (event: MouseEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) handlers.onClick(event);
    else toggle();
  } };
}

/** Let the marks receive pointer hover. Clicks anywhere on this row open it, including
 * native keyboard activation of its named button. Disclosure and editing own their gestures. */
export function rowOpener(open: (newTab: boolean) => void) {
  const handlers = opener(open);
  const rowOnly = (handle: (event: MouseEvent) => void) => (event: MouseEvent) => {
    if (!(event.target instanceof Element) || !event.target.closest('.fold-toggle, .inline-input')) handle(event);
  };
  return {
    onClick: rowOnly(handlers.onClick),
    onAuxClick: rowOnly(handlers.onAuxClick),
    onContextMenuCapture: rowOnly(handlers.onContextMenuCapture),
  };
}

export function FoldChevron({ open }: { open: boolean }) {
  return open ? <ChevronDown className="fold-chevron" aria-hidden /> : <ChevronRight className="fold-chevron" aria-hidden />;
}

/**
 * Whether the rows under a row are shown, and the way to fold them: remembered with the sidebar's other
 * folds (`collapsed`, by `key`), open until folded. A workstream's lead row and a session row with
 * sessions under it (issue 75) both use it.
 */
export function useFold(key: string): { open: boolean; toggle: () => void } {
  const open = useTabs((v) => !v.sidebar.collapsed.includes(key));
  return { open, toggle: () => tabActions.toggleCollapsed(key) };
}

/**
 * The chevron right after the title of a row that opens a conversation (a workstream's lead, a session
 * with sessions under it): the row itself opens the conversation, so this folds what is under it.
 */
export function FoldToggle({ open, toggle, label }: { open: boolean; toggle: () => void; /** What it shows or hides, after "Show" or "Hide". */ label: string }) {
  return (
    <button
      type="button"
      className="fold-toggle"
      aria-expanded={open}
      aria-label={`${open ? 'Hide' : 'Show'} ${label}`}
      draggable={false}
      onDragStart={noDrag}
      onClick={(event) => (event.stopPropagation(), toggle())}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <FoldChevron open={open} />
    </button>
  );
}

/** The dots of a row that stands for the sessions under it too (status.ts, `workstreamDots`): folded, one per kind of state among them, each saying so. */
export function RollupDots({ dots, folded }: { dots: readonly string[]; folded: boolean }) {
  if (dots.length === 0) return null;
  return (
    <span className="row-dots row-dot">
      {dots.map((dot) => (
        <span key={dot} className={`status-dot ${dot}`} role={folded ? 'img' : undefined} aria-label={folded ? rollupLabel(dot) : undefined} title={folded ? rollupLabel(dot) : undefined} />
      ))}
    </span>
  );
}

/** A button inside a draggable row: pressing it must never start dragging the row. */
const noDrag = (event: DragEvent) => (event.preventDefault(), event.stopPropagation());

/** Below the button, its left edge level with the button's. */
const MENU_GAP = 2;

/** Opens the page of the row's group, project, tag or workstream: the one thing a click on the name (which folds) does not do. */
export function RowOpen({ view, name, what }: { view: View; name: string; what?: 'group' | 'project' | 'tag' | 'workstream' | 'run' }) {
  const label = what ? `Open the ${name} ${what} page` : `Open the ${name} page`;
  return (
    <button
      type="button"
      className="icon-button row-more row-open"
      aria-label={label}
      title={label}
      draggable={false}
      onDragStart={noDrag}
      {...opener(newTab => openView(view, newTab))}
      onClick={(event) => {
        event.stopPropagation();
        opener(newTab => openView(view, newTab)).onClick(event);
      }}
    >
      <ArrowUpRight aria-hidden />
    </button>
  );
}

export function RowMore({ kind, id, name }: { kind: RowKind; id: string; name: string }) {
  const label = `More for ${name}`;
  return (
    <button
      type="button"
      className="icon-button row-more"
      aria-label={label}
      title={label}
      aria-haspopup="menu"
      draggable={false}
      onDragStart={noDrag}
      onClick={(event) => {
        event.stopPropagation();
        openRowMenu(kind, id, { from: event.currentTarget, gap: MENU_GAP });
      }}
    >
      <Ellipsis aria-hidden />
    </button>
  );
}
