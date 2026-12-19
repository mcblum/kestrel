import { localOpener, showLocal } from '../route.ts';
// A project page's local tabs, Sessions · Instructions · Files · Settings: quiet underlined labels under the header,
// sections of this one project (not workspace tabs). Switching changes the path of the workspace tab
// in front and never opens another one; arrow keys, Home and End move between them. Each tab is left
// at its own scroll position and found there again.
import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { rememberScroll, scrollFor, tabForKey, type ScrollMemory } from '@kestrel/server/local-tabs';
import { PROJECT_TABS, projectTab, type ProjectTab } from '@kestrel/server/routes';

const TABS: readonly ProjectTab[] = PROJECT_TABS;
/** A project only another computer of the account has: its sessions, and its instructions and files as published there (no settings here). */
export const AWAY_TABS: readonly ProjectTab[] = ['sessions', 'instructions', 'files'];
const LABEL: Record<ProjectTab, string> = { sessions: 'Sessions', instructions: 'Instructions', files: 'Files', artifacts: 'Artifacts', agents: 'Agents', settings: 'Settings' };
export const tabId = (projectId: string, tab: ProjectTab) => `project-${projectId}-${tab}-tab`;
export const panelId = (projectId: string, tab: ProjectTab) => `project-${projectId}-${tab}-panel`;

/** The element the page scrolls in (the project page's main pane). */
const scroller = (el: HTMLElement | null) => el?.closest<HTMLElement>('.pane-main') ?? null;

export function ProjectTabs({ projectId, tab, tabs = TABS, agentCount }: { projectId: string; tab: ProjectTab; tabs?: readonly ProjectTab[]; agentCount?: number }) {
  const list = useRef<HTMLDivElement>(null);
  const memory = useRef<ScrollMemory>({});
  const shown = useRef(tab);
  shown.current = tab;

  // Where each tab is, kept as the page scrolls: however a tab is left (here, a link, a menu), the
  // position it was left at is known.
  useEffect(() => {
    const box = scroller(list.current);
    if (!box) return;
    const keep = () => (memory.current = rememberScroll(memory.current, shown.current, box.scrollTop));
    box.addEventListener('scroll', keep, { passive: true });
    return () => box.removeEventListener('scroll', keep);
  }, []);

  // A tab shown again is put back where it was left, before it paints.
  useLayoutEffect(() => {
    const box = scroller(list.current);
    if (box) box.scrollTop = scrollFor(memory.current, tab);
  }, [tab]);

  const go = (next: ProjectTab, focus = false) => {
    if (next !== tab) showLocal(projectTab(projectId, next));
    if (focus) list.current?.querySelector<HTMLElement>(`#${CSS.escape(tabId(projectId, next))}`)?.focus();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const next = tabForKey(tabs, tab, event.key);
    if (!next) return;
    event.preventDefault();
    go(next, true);
  };

  return (
    <div className="local-tabs" role="tablist" aria-label="Project" ref={list} onKeyDown={onKeyDown}>
      {tabs.map((t) => (
        <button
          key={t}
          type="button"
          role="tab"
          id={tabId(projectId, t)}
          aria-selected={t === tab}
          aria-controls={panelId(projectId, t)}
          tabIndex={t === tab ? 0 : -1}
          className={`local-tab${t === tab ? ' selected' : ''}`}
          {...localOpener(projectTab(projectId, t))}
        >
          {LABEL[t]}{t === 'agents' && agentCount !== undefined && <span className="local-tab-count"> {agentCount}</span>}
        </button>
      ))}
    </div>
  );
}

/** One local tab's content. Sessions stays mounted while hidden, so its filters and search live on. */
export function ProjectPanel({ projectId, tab, shown, children }: { projectId: string; tab: ProjectTab; shown: boolean; children: ReactNode }) {
  return (
    <div role="tabpanel" id={panelId(projectId, tab)} aria-labelledby={tabId(projectId, tab)} hidden={!shown} className="local-panel">
      {children}
    </div>
  );
}
