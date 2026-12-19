import { memo, useMemo, type ReactNode } from 'react';
import type { Tab, TabsState, WorkspaceSide } from '@kestrel/agent-contract/shared/tabs';
import { workspaceViews } from '../tabsStore.ts';
import { DraftTab, useKeepTabMounted } from '../unsaved.ts';
import { WorkspaceViewContext } from '../workspaceSide.ts';

interface BodyProps {
  tab: Tab;
  side: WorkspaceSide;
  children: (tab: Tab) => ReactNode;
}

// Keep a background editor mounted while it owns the only copy of unsaved work.
const TabBody = memo(function TabBody({ tab, side, parked, children }: BodyProps & { parked: boolean }) {
  const keep = useKeepTabMounted(tab.id);
  const owner = useMemo(() => ({ tab: tab.id, parked }), [tab.id, parked]);
  const shown = !parked || keep;
  const content = useMemo(() => shown && children(tab), [shown, children, tab]);
  if (!shown) return null;
  return <DraftTab.Provider value={owner}>
    <WorkspaceViewContext.Provider value={workspaceViews.tab(tab.id, side)}>
      <div className="tab-body" hidden={parked} style={parked ? { display: 'none' } : undefined}>
        {content}
      </div>
    </WorkspaceViewContext.Provider>
  </DraftTab.Provider>;
});

export function TabBodies({ group, side, children }: Omit<BodyProps, 'tab'> & { group: TabsState }) {
  return group.tabs.map(tab => <TabBody key={tab.id} tab={tab} side={side} parked={tab.id !== group.activeId}>{children}</TabBody>);
}
