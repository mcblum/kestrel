import { useUpdateNavigation } from './cliUpdates.ts';
import { openDestinationMenu } from './splitNavigation.ts';
import { useAskDraftSweep } from './components/askDrafts.ts';
import { TabBodies } from './components/TabBodies.tsx';
import { UnsavedDialog } from './components/SaveBar.tsx';
import { FOLLOWUP_WIDTH, SIDEBAR_WIDTH } from '@kestrel/agent-contract/sidebar';
import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import { paneTabs, sideOf, type WorkspaceSide } from '@kestrel/agent-contract/sidebar';
import { WorkspaceSideContext, WorkspaceViewContext } from './workspaceSide.ts';
import { BrowserLayer } from './components/BrowserLayer.tsx';
import { LaunchScreen, useLaunchPhase } from './components/LaunchScreen.tsx';
import { ContextMenuHost } from './components/ContextMenu.tsx';
import { ToastHost } from './components/ToastHost.tsx';
import { ValueRequestCards } from './components/SetupValueRequests.tsx';
import { JoinRequestOverlay } from './components/JoinRequestOverlay.tsx';
import { NewSessionTab } from './components/NewSessionTab.tsx';
import { SearchPanel } from './components/Panels.tsx';
import { Tooltips } from './components/Tooltips.tsx';
import { SessionWorkspace } from './components/SessionWorkspace.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { SidebarFloat } from './components/SidebarFloat.tsx';
import { SidebarRail } from './components/SidebarRail.tsx';
import { SidebarToggle, useFullScreen } from './components/SidebarToggle.tsx';
import { TabStrip } from './components/TabStrip.tsx';
import { UpdateNotice } from './components/UpdateNotice.tsx';
import { WorkspacePage } from './pages/WorkspacePage.tsx';
import { useResource } from './data/resources.ts';
import { asSetup, isSetupOpen, SETUP_PATH } from './onboarding/data.ts';
import { OnboardingWizard } from './onboarding/OnboardingWizard.tsx';
import './onboarding/onboarding.css';
import { commandForKey, onArrowNavKey, runCommand, setSwitcherOpener } from './commands.ts';
import { openFoldersInCreateProject } from './openedFolders.ts';
import { openAppLink } from './artifacts/openedLinks.ts';
import { useConnect } from './connectStore.ts';
import { AccountSetupWizard } from './onboarding/AccountSetupWizard.tsx';
import { openView, tabRoute } from './route.ts';
import { useCrashReporting } from './components/CrashReportsSetting.tsx';
import { RAIL_WIDTH } from '@kestrel/navigation';
import { setSidebarFloating, useRightColumnWidth, useSidebarFloating, useSidebarMode } from './sidebarRail.ts';
import { actions, useApp } from './store.ts';
import { prefetchCapabilities } from './components/controls/useCapabilities.ts';
import { useAgentStatus } from './components/useAgents.ts';
import { workspaceViews, activeTab, tabActions, useTabs } from './tabsStore.ts';
import { WorkflowSidebar } from './components/PRWorkflowCard.tsx';
import { ScopeColumn, useScopeColumnShown } from './scope/ScopeColumn.tsx';
import { ResizeEdge } from './components/ResizeEdge.tsx';
import { DiscussionArea, DiscussionProvider } from './followups/DiscussionPane.tsx';
import { PinnedFollowup, usePinnedFollowup } from './followups/PinnedFollowup.tsx';
import './followups/followups.css';
// Opens What's new after an update, once the restored tabs are known (whatsNew.ts).
import './whatsNew.ts';

export function App() {
  const connection = useApp((s) => s.connection);
  const loaded = useApp((s) => s.workspace !== null);
  const error = useApp((s) => s.error);
  // Setup progress, asked for once the workspace has arrived (the server is reachable then).
  const setup = useResource(loaded ? SETUP_PATH : null, asSetup).value;
  // Kestrel's own failures are reported only when the server says this copy reports (crashReports.ts).
  useCrashReporting(loaded);
  // Settings → Colours: the review and workstream colours, on the page's root (colours.ts).
  const tabsLoaded = useTabs((v) => v.loaded);
  const sidebarWidth = useTabs((v) => v.sidebar.width ?? SIDEBAR_WIDTH.initial);
  // Full, a narrow rail when the window cannot fit it (sidebarRail.ts), or hidden (⌘B).
  // A workflow card's draft goes once its card is no longer asked (components/askDrafts.ts).
  useAskDraftSweep();
  const sidebarMode = useSidebarMode();
  useUpdateNavigation();
  const sidebarHidden = sidebarMode === 'hidden';
  const floatOpen = useSidebarFloating() && sidebarMode === 'rail';
  const fullScreen = useFullScreen();
  const state = useTabs(v => v.state);
  const pinned = usePinnedFollowup();
  const workflowSidebar = useApp(s => s.workflowSidebar);
  const followupWidth = useTabs((v) => v.sidebar.followupWidth ?? FOLLOWUP_WIDTH.initial);
  const tab = useTabs(activeTab);
  const route = tabRoute(tab);
  const activeId = tab.kind === 'session' ? tab.sessionId : null;
  // The Scope of Work of the session in front, in the same right-hand column (scope/ScopeColumn.tsx).
  const scopeShown = useScopeColumnShown(activeId);
  const sideColumn = workflowSidebar || scopeShown;
  const hasColumn = pinned !== null || sideColumn;
  const sidebarDrawn = sidebarMode === 'full' ? sidebarWidth : sidebarMode === 'rail' ? RAIL_WIDTH : 0;
  // Narrower than the user made it only while a question's sidebar would not fit beside it.
  const columnDrawn = useRightColumnWidth(followupWidth, sidebarDrawn);
  const connect = useConnect();
  const account = connect?.account.state === 'signed-in' ? connect.account : null;
  const accountKey = account && (connect?.accounts?.find(({ active }) => active)?.id ?? account.email);
  const [submittingAccount, setSubmittingAccount] = useState<string | null>(null);
  const [completeAccount, setCompleteAccount] = useState<string | null>(null);
  const accountComplete = accountKey !== null && completeAccount === accountKey;
  const accountSetup = account !== null && (connect?.setupFinished === false || submittingAccount === accountKey || accountComplete);
  const [switcher, setSwitcher] = useState(false);
  const close = useCallback(() => setSwitcher(false), []);
  // The floating sidebar belongs to the rail: gone once the full sidebar fits again.
  useEffect(() => {
    if (sidebarMode !== 'rail') setSidebarFloating(false);
  }, [sidebarMode]);

  useEffect(() => {
    setSwitcherOpener(() => setSwitcher(true));
    // The same commands whether they come from the keyboard or from Electron's app menu.
    const onKey = (event: KeyboardEvent) => {
      const command = commandForKey(event);
      if (!command) return;
      event.preventDefault();
      if (!accountSetup) runCommand(command);
    };
    // In Electron the app menu owns these shortcuts; handling the key here as well would run each twice.
    if (!window.kestrelShell) window.addEventListener('keydown', onKey);
    // Cmd with an arrow is the page's in both, since only the page knows whether a text field has the focus.
    if (!accountSetup) window.addEventListener('keydown', onArrowNavKey);
    const offShell = window.kestrelShell?.onCommand((command) => { if (!accountSetup) runCommand(command); });
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keydown', onArrowNavKey);
      offShell?.();
    };
  }, [accountSetup]);

  // Not ready until setup progress is known: a new install goes from the launch screen straight to
  // setup, never through a glimpse of the empty app.
  const ready = loaded && tabsLoaded && setup.state !== 'loading' && (!window.kestrelShell?.accounts || connect !== null);
  const setupOpen = !connect?.accountSetupRequired && isSetupOpen(setup);
  // Folders dropped on the Dock icon go to Create project, once the tabs exist to show it in and setup
  // is finished (its window has no tabs). The shell holds them until this asks, so a cold launch with
  // a folder, or one dropped during setup, loses nothing.
  const takesFolders = ready && !setupOpen && !accountSetup;
  useEffect(() => (takesFolders ? window.kestrelShell?.onOpenFolders?.(openFoldersInCreateProject) : undefined), [takesFolders]);
  useEffect(() => (takesFolders ? window.kestrelShell?.onOpenLink?.((link) => void openAppLink(link)) : undefined), [takesFolders]);
  // What each connected agent offers is asked once at start, so a draft draws its model as itself at once.
  const agents = useAgentStatus(ready)?.available;
  useEffect(() => void (agents && prefetchCapabilities(agents)), [agents]);
  const bootFailed = connection === 'no-server' || (!loaded && connection === 'offline');
  const launch = useLaunchPhase(ready || bootFailed);
  if (launch === 'showing') return <LaunchScreen />;
  // Fading: the app is already drawn underneath.
  const veil = launch === 'leaving' ? <LaunchScreen leaving /> : null;

  if (bootFailed) {
    return (
      <div className="kestrel">
        <div className="boot-message">
          <h1>Kestrel’s server is not running</h1>
          <p>
            Start it with <code>pnpm dev:server</code>, then reload this page. The page gets its access token from the server’s launch file, so it has to start first.
          </p>
        </div>
        {veil}
      </div>
    );
  }

  if (accountSetup) {
    return <div className={`kestrel${window.kestrelShell?.platform === 'darwin' ? ' mac-chrome' : ''}`}>
      <AccountSetupWizard key={accountKey} complete={accountComplete} onSubmitting={(saving) => setSubmittingAccount(saving ? accountKey : null)} onComplete={() => setCompleteAccount(accountKey)} onOverview={() => {
        openView({ kind: 'overview' });
        setCompleteAccount(null);
      }} />
      <ToastHost />
      {veil}
    </div>;
  }

  // First-install setup takes the whole window until it is finished or skipped.
  if (setupOpen && isSetupOpen(setup)) {
    return (
      <div className={`kestrel setup-open${window.kestrelShell?.platform === 'darwin' ? ' mac-chrome' : ''}`}>
        <div className="setup-screen">
          <OnboardingWizard step={setup.value.step} />
        </div>
        <ContextMenuHost />
        <Tooltips />
        {veil}
      </div>
    );
  }

  return (
    <div onContextMenu={event => { if (!event.defaultPrevented) openDestinationMenu(event); }} className={`kestrel${route ? '' : ' session-open'}${window.kestrelShell?.platform === 'darwin' ? ' mac-chrome' : ''}${fullScreen ? ' full-screen' : ''}${sidebarHidden ? ' sidebar-hidden' : ''}${sidebarMode === 'rail' ? ' sidebar-rail' : ''}`} style={{ '--rail-width': `${RAIL_WIDTH}px` } as CSSProperties}>
      <div className="studio-shell" style={{ gridTemplateColumns: `${sidebarHidden ? '' : `${sidebarDrawn}px `}minmax(0, 1fr)${hasColumn ? ` ${columnDrawn}px` : ''}` }}>
        {sidebarMode === 'full' && <Sidebar route={route} activeId={activeId} onSwitch={() => setSwitcher(true)} />}
        {sidebarMode === 'rail' && <SidebarRail route={route} activeId={activeId} onSwitch={() => setSwitcher(true)} />}
        {/* A question of a followup, on the Followups tab or pinned, opens its sidebar at the workspace's right edge. */}
        <DiscussionProvider>
        <main className="studio-main">
          <ValueRequestCards />
          <JoinRequestOverlay route={route} />
          <DiscussionArea column={hasColumn ? followupWidth : 0}>
          <div className="workspace-panes" data-split={!!state.split}>
            {((state.split ? ['left', 'right'] : ['left']) as WorkspaceSide[]).map(side => {
              const group = paneTabs(state, side);
              const selected = group.tabs.find(t => t.id === group.activeId)!;
              const focus = () => tabActions.focusPane(side);
              return <WorkspaceSideContext.Provider key={workspaceViews.pane(side)} value={side}>
                <WorkspaceViewContext.Provider value={workspaceViews.tab(selected.id, side)}>
                  <section className="workspace-pane" data-workspace-side={side} data-focused={sideOf(state) === side}
                    tabIndex={-1} aria-label={state.split ? `${side} workspace${sideOf(state) === side ? ' (active)' : ''}` : 'Workspace'}
                    onPointerDownCapture={focus} onFocusCapture={focus} onClickCapture={focus}>
                    <TabStrip group={group} side={side} split={!!state.split} total={state.tabs.length} />
                    <TabBodies group={group} side={side}>{t => {
                      const page = tabRoute(t);
                      return t.kind === 'session' ? <SessionWorkspace id={t.sessionId} />
                        : t.kind === 'new' ? <NewSessionTab tab={t} />
                        : page && <WorkspacePage view={page.view} />;
                    }}</TabBodies>
                  </section>
                </WorkspaceViewContext.Provider>
              </WorkspaceSideContext.Provider>;
            })}
          </div>
          </DiscussionArea>
        </main>
        {/* The pinned followup: a column of its own beside every page and session, until × closes it (followups/). */}
        {pinned ? <PinnedFollowup key={pinned.id} row={pinned} width={followupWidth}>
          {scopeShown && activeId && <ScopeColumn sessionId={activeId} />}
          {workflowSidebar && <WorkflowSidebar activeId={activeId} />}
        </PinnedFollowup> : sideColumn && <aside className="fu-pinned" aria-label={workflowSidebar ? 'Pull request workflow sidebar' : 'Scope of Work sidebar'}>
          <ResizeEdge width={followupWidth} limits={FOLLOWUP_WIDTH} onResize={tabActions.setFollowupWidth} label="Resize workflow sidebar" />
          {scopeShown && activeId && <ScopeColumn sessionId={activeId} />}
          {workflowSidebar && <WorkflowSidebar activeId={activeId} />}
        </aside>}
        </DiscussionProvider>
      </div>
      {floatOpen && (
        <SidebarFloat width={sidebarWidth}>
          <Sidebar route={route} activeId={activeId} onSwitch={() => (setSidebarFloating(false), setSwitcher(true))} />
        </SidebarFloat>
      )}
      <BrowserLayer />
      {/* After the shell on purpose: window drag regions are applied in document order, so this button's no-drag area must come after the sidebar's drag strip or a click on it drags the window. */}
      <SidebarToggle />
      <ToastHost />
      {/* With the sidebar hidden or a rail, the update toast that sits above Settings floats at the bottom-left instead. */}
      {(sidebarHidden || (sidebarMode === 'rail' && !floatOpen)) && <UpdateNotice floating />}
      {switcher && <SearchPanel onClose={close} />}
      <Tooltips />
      <ContextMenuHost />
      <UnsavedDialog />
      {veil}
    </div>
  );
}
