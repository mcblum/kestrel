// A sidebar section heading (SESSIONS, PROJECTS, TAGS, PINNED) that folds its section. The fold is
// remembered with the rest of the sidebar (`collapsed`). `add`, when given, is the "+" beside it.
import { ChevronDown, ChevronRight, Plus } from 'lucide-react';
import type { ReactNode } from 'react';
import type { MenuItem } from '@kestrel/agent-contract/shared/menu';
import { runMenuAction } from '../commands.ts';
import { viewTitle } from '../pages/viewTitle.ts';
import { RowOpen } from './SidebarRowParts.tsx';
import { actionClick, type View } from '../route.ts';
import { tabActions, useTabs } from '../tabsStore.ts';

export function Heading({ title, id, add, menuKind, end, view }: { view?: View; title: string; id: string; add?: MenuItem; /** Something of the section's own at the heading's far right (WORKSTREAMS' completed switch). */ end?: ReactNode; /** The right-click menu this heading has of its own (sidebarMenu), when it has one. */ menuKind?: string }) {
  const open = useTabs((v) => !v.sidebar.collapsed.includes(id));
  return (
    <div className="side-heading" data-menu-kind={menuKind} data-no-menu={add || menuKind ? undefined : true}>
      <button className="heading-toggle" aria-expanded={open} onClick={() => tabActions.toggleCollapsed(id)}>
        {open ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
        {title}
      </button>
      {view && <RowOpen view={view} name={viewTitle(view, null)} />}
      {/* The + comes before the section's own switch, so the switch ends at the same right edge in every heading. */}
      {add && (
        <button className="icon-button" aria-label={add.label} title={add.label} {...actionClick((newTab) => add.action && void runMenuAction(add.action, newTab))}>
          <Plus />
        </button>
      )}
      {end}
    </div>
  );
}

/** Whether a section is open, for the lists under the headings. */
export const useSectionOpen = (id: string): boolean => useTabs((v) => !v.sidebar.collapsed.includes(id));

export function CompletedSwitch({ count, shown, noun, toggle }: { count: number; shown: boolean; noun: string; toggle: () => void }) {
  if (!count) return null;
  return <button type="button" className="heading-switch" aria-pressed={shown} title={`${shown ? 'Hide' : 'Show'} the ${count} completed ${noun}${count === 1 ? '' : 's'}`} onClick={toggle}>
    {shown ? 'Hide completed' : `${count} completed`}
  </button>;
}
