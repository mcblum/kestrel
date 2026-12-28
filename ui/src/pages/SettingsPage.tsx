import { VaultSettings } from './VaultSettings.tsx';
import { LockKeyhole } from 'lucide-react';
import { SessionTimeoutSetting } from '../components/SessionTimeoutSetting.tsx';
// Settings, in the main canvas: a list of sections on the left, the chosen one on the right. App-wide
// only: a project's own settings are on its page's Settings tab. Nothing opens in a panel from the side.
import { PlanUsageOverview } from '../components/controls/PlanUsage.tsx';
import type { SettingsSection } from '@kestrel/navigation';
import { SETTINGS_WIDTH } from '@kestrel/agent-contract/sidebar';
import { useContext, useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { guardLeave } from '../unsaved.ts';
import { WorkspaceSideContext } from '../workspaceSide.ts';
import { TicketsSettings } from '../components/TicketsSetting.tsx';
import { BearingsSettings } from '../bearings/BearingsSettings.tsx';
import { ResizeEdge } from '../components/ResizeEdge.tsx';
import { SaveBar } from '../components/SaveBar.tsx';
import { thisComputer } from '../platform.ts';
import { SettingHeading, SettingSection } from '../components/SettingHelp.tsx';
import { Factory, Globe, Compass, Archive, GitBranch, ListChecks, Plug, SlidersHorizontal, Workflow as Workflow2, FolderGit2, Keyboard, Layers, Palette, Bell, TerminalSquare, Shield, Server, Eye, SwatchBook, Ticket, Gauge, FlaskConical } from 'lucide-react';
import { ArchivedSettings } from './ArchivedSettings.tsx';
import { SetupSetting } from '../onboarding/SetupSetting.tsx';
import { CreateProjectPage } from './CreateProjectPage.tsx';
import { ComposerControls } from '../components/ComposerControls.tsx';
import { AgentSettingsSetting } from '../components/AgentSettings.tsx';
import { McpServersPage } from '../mcp/McpServers.tsx';
import { McpServerPage } from '../mcp/McpServerPage.tsx';
import { TagSuggestionSettings } from '../components/TagSuggestionSettings.tsx';
import { ProjectEditsSetting } from '../components/ProjectEditsSetting.tsx';
import { RunInstructionsSetting } from '../components/RunInstructionsSetting.tsx';
import { PRWorkflowSetting } from '../components/PRWorkflowCard.tsx';
import { CompletionSetting } from '../components/CompletionSetting.tsx';
import { LearningSetting } from '../factories/LearningSetting.tsx';
import { ComputersSetting } from '../factories/ComputersSetting.tsx';
import { ChecksSetting } from '../factories/ChecksSetting.tsx';
import { FactoriesOff } from '../factories/FactoriesOff.tsx';
import { ExperimentalSetting } from '../components/ExperimentalSetting.tsx';
import { useFactoriesOn } from '../factoriesSwitch.ts';
import { InputsSetting } from '../factories/InputsSetting.tsx';
import { KnowledgeSetting } from '../components/KnowledgeSetting.tsx';
import { RemoteStartsSetting } from '../components/RemoteStartsSetting.tsx';
import { CommandsKeptSetting } from '../components/CommandsKeptSetting.tsx';
import { AppearanceSetting } from '../components/AppearanceSetting.tsx';
import { ColoursSetting } from '../components/ColoursSetting.tsx';
import { ShortcutsSetting } from '../components/ShortcutsSetting.tsx';
import { PresetsSetting } from '../components/PresetsSetting.tsx';
import { CodeReviewsSettings } from '../components/ReviewRequestsSetting.tsx';
import { AutoRemovalSetting, FailedRunKeepSetting } from '../components/AutoRemovalSetting.tsx';
import { CleanupPolicySetting } from '../components/CleanupPolicySetting.tsx';
import { KeepAwakeSetting } from '../components/KeepAwakeSetting.tsx';
import { NotificationsPage, OtherComputerNotifications } from '../components/NotificationsSetting.tsx';
import { AccountChannels, ChannelPage } from '../components/AccountChannels.tsx';
import { GlobalEnvSetting } from '../components/EnvSetting.tsx';
import { OpenInSetting } from '../components/OpenInSetting.tsx';
import { SandboxAllowSetting } from '../components/SandboxAllowSetting.tsx';
import { LoadRoutingSetting } from '../load-routing/LoadRoutingSetting.tsx';
import { DelegationLimitsSetting } from '../components/DelegationLimitsSetting.tsx';
import { ReviewRoundsSetting } from '../components/ReviewRoundsSetting.tsx';
import { DesignReviewSetting } from '../components/DesignReviewSetting.tsx';
import { CommitSigningSetting } from '../components/CommitSigningSetting.tsx';
import { CrashReportsSetting } from '../components/CrashReportsSetting.tsx';
import { UpdateChannelSetting } from '../components/UpdateChannelSetting.tsx';
import { WhatsNewSetting } from '../components/WhatsNewSetting.tsx';
import { KestrelConnectSetting } from '../components/KestrelConnectSetting.tsx';
import { ConnectRecoveryPage } from '../components/ConnectRecoveryPage.tsx';
import { SetupThisComputerPage } from '../components/SetupThisComputerPage.tsx';
import { setupLeftText, setupRecordRefresh, useSetupLeft } from '../setupList.ts';
import { ValuesSentList } from '../components/SetupValueRequests.tsx';
import { LocalStorage } from '../components/StoragePage.tsx';
import { ComputerSwitcher } from '../components/ComputerSwitcher.tsx';
import { ALL_COMPUTERS } from '../components/ScopeMark.tsx';
import { AtThatComputer, OtherEnvironment, OtherGeneral, OtherPermissions, OtherStorage, useOtherComputer } from './OtherComputerSettings.tsx';
import { pickSettingsComputer, useSettingsComputers, type SettingsComputer } from '../settingsComputer.ts';
import { SessionOrderSetting } from '../components/SessionOrderSetting.tsx';
import { BranchPrefixSetting } from '../components/BranchPrefixSetting.tsx';
import { PullRequestsNeedYouSetting } from '../components/PullRequestsNeedYouSetting.tsx';
import { AutopilotSetting } from '../components/AutopilotSetting.tsx';
import { StartFromLatestSetting } from '../components/StartFromLatestSetting.tsx';
import { ConnectionList } from '../components/StatusArea.tsx';
import { useConnections } from '../components/useAgents.ts';
import { opener, openView, workerNodeId } from '../route.ts';
import { START_FROM, START_FROM_LABEL } from '@kestrel/agent-contract';
import { startingControls, startingFrom, tabActions, useTabs } from '../tabsStore.ts';

function General() {
  const defaults = useTabs(startingControls);
  const from = useTabs(startingFrom);
  return (
    <>
      <h1>General</h1>
      <SettingSection title="New sessions start with" help={<p className="settings-help">"{START_FROM_LABEL.last}" follows your choices: the agent, model and effort you last picked, here or in any session. "{START_FROM_LABEL.fixed}" starts every new session on the agent, model, effort and project set here (or with no project), whatever you used last; pick one of your presets from Preset, or set them one by one. With "{START_FROM_LABEL.last}" the project follows the last used too. Either way the mode follows the last used, a new session opened from a project or group uses that project or group, and you can still change any of it before you send.</p>}>
        <div className="settings-choices" role="radiogroup" aria-label="New sessions start with">
          {START_FROM.map((choice) => (
            <label key={choice} className="settings-choice">
              <input type="radio" name="start-from" checked={from === choice} onChange={() => tabActions.setStartFrom(choice)} />
              {START_FROM_LABEL[choice]}
            </label>
          ))}
        </div>
        <div className="settings-defaults">
          <ComposerControls value={defaults} mode="new" computers={false} onChange={tabActions.setDefaults} />
        </div>
      </SettingSection>
      <SessionOrderSetting />
      <OpenInSetting />
      <KeepAwakeSetting />
      <SetupSetting />
      <CrashReportsSetting />
      <UpdateChannelSetting />
      <WhatsNewSetting />
    </>
  );
}

/** How much of each agent account's plan is used: a section of its own (Matt, 2026-11-27), read from the store's `planUsage`. Nothing typed, so no Save bar. */
function Usage() {
  return (
    <>
      <SettingHeading level={1} title="Usage" help={<p className="settings-help">How much of each agent account's plan is used, as the agent itself reports it. Kestrel never asks a provider itself.</p>} />
      <SettingSection title="Plan usage" help={<p className="settings-help">Claude and Codex report their limit windows while a turn runs (and Codex once when it starts), so the figures are as of the last turn. OpenCode reports no plan limits; its cost and tokens are shown for each session. The same figures are under the message box.</p>}>
        <PlanUsageOverview />
      </SettingSection>
    </>
  );
}

/** How Kestrel names the branches of new sessions in git projects, and where they start. */
function Git() {
  return (
    <>
      <h1>Git</h1>
      <BranchPrefixSetting />
      <StartFromLatestSetting />
      <PullRequestsNeedYouSetting />
      <AutopilotSetting />
      <CleanupPolicySetting />
      <AutoRemovalSetting />
      <FailedRunKeepSetting />
    </>
  );
}

/** How Kestrel itself behaves around sessions: where changes are made, and what it suggests. One section, not one each. */
function Workflow() {
  return (
    <>
      <h1>Workflow</h1>
      <ProjectEditsSetting />
      <CompletionSetting />
      <SessionTimeoutSetting />
      <PRWorkflowSetting />
      <RunInstructionsSetting />
      <LoadRoutingSetting />
      <DelegationLimitsSetting />
      <ReviewRoundsSetting />
      <DesignReviewSetting />
      <CommandsKeptSetting />
      <TagSuggestionSettings />
      <KnowledgeSetting />
      <RemoteStartsSetting />
    </>
  );
}

function Connections({ other }: { other: SettingsComputer | null }) {
  const { rows } = useConnections();
  // Opening Connections writes this computer's set-up record again if it changed (onboarding.md, section 3).
  useEffect(() => setupRecordRefresh(), []);
  return (
    <>
      <SettingHeading level={1} title="Connections" help={<p className="settings-help">What Kestrel is connected to on {thisComputer()}.</p>} />
      {other && <p className="settings-help">These are {thisComputer()}’s connections. {other.name}’s update, restart and removal are on General with it picked.</p>}
      <KestrelConnectSetting />
      <section className="settings-section connections-services">
        <h2>Agents & services</h2>
        <ConnectionList rows={rows} />
      </section>
      <ValuesSentList />
    </>
  );
}

/** Sections that were renamed: an old link or an open tab still lands on the right one. */
/** Every section's name and icon. A Record over SETTINGS_SECTIONS (shared/routes.ts), so the list release notes may link to and this page cannot differ. */
const SECTION_NAV: Record<SettingsSection, { label: string; icon: React.ReactNode }> = {
  'general': { label: 'General', icon: <SlidersHorizontal aria-hidden /> },
  'appearance': { label: 'Appearance', icon: <Palette aria-hidden /> },
  'colours': { label: 'Colours', icon: <SwatchBook aria-hidden /> },
  'notifications': { label: 'Notifications', icon: <Bell aria-hidden /> },
  'shortcuts': { label: 'Keyboard shortcuts', icon: <Keyboard aria-hidden /> },
  'presets': { label: 'Models & roles', icon: <Layers aria-hidden /> },
  bearings: { label: 'Bearings', icon: <Compass aria-hidden /> },
  'workflow': { label: 'Workflow', icon: <Workflow2 aria-hidden /> },
  'factories': { label: 'Factories', icon: <Factory aria-hidden /> },
  'agent-setup': { label: 'MCP servers', icon: <Server aria-hidden /> },
  'usage': { label: 'Usage', icon: <Gauge aria-hidden /> },
  'environment': { label: 'Environment', icon: <TerminalSquare aria-hidden /> },
  'permissions': { label: 'Permissions', icon: <Shield aria-hidden /> },
  'git': { label: 'Git', icon: <GitBranch aria-hidden /> },
  'code-reviews': { label: 'Code reviews', icon: <Eye aria-hidden /> },
  'tickets': { label: 'Tickets', icon: <Ticket aria-hidden /> },
  'vault': { label: 'Vault', icon: <LockKeyhole aria-hidden /> },
  'connections': { label: 'Connections', icon: <Plug aria-hidden /> },
  'worktrees': { label: 'Storage', icon: <FolderGit2 aria-hidden /> },
  'experimental': { label: 'Experimental', icon: <FlaskConical aria-hidden /> },
  'archived': { label: 'Archived', icon: <Archive aria-hidden /> },
};

const RENAMED: Record<string, string> = { 'tag-suggestions': 'workflow' };

/**
 * Sections that are wholly the account's, the same whichever computer is picked (worker-nodes.md 18.6): marked "All
 * computers" in the list. A section with any row of a computer's own is not.
 */
const ACCOUNT_SECTIONS: ReadonlySet<SettingsSection> = new Set(['colours', 'presets', 'bearings', 'agent-setup', 'git', 'vault']);
/**
 * What a worker node has no window for: left out of the list when one is picked. Notifications stays: its account
 * channels are the account's on every computer (design/notify-channels/), and only its switches are a window's.
 */
const WINDOW_SECTIONS: ReadonlySet<string> = new Set(['appearance', 'shortcuts']);
/** Sections that follow the computer picked, drawn from its record when it is not this one. */
const COMPUTER_SECTIONS: ReadonlySet<string> = new Set(['general', 'environment', 'permissions', 'worktrees', 'usage', 'notifications', ...WINDOW_SECTIONS]);

/** The page of a section for another computer of the account, or null when the section is the same everywhere. */
function OtherComputerSection({ section, computer }: { section: string; computer: SettingsComputer }) {
  const other = useOtherComputer(computer);
  const page: Record<string, ReactNode> = {
    general: <OtherGeneral other={other} />,
    environment: <OtherEnvironment other={other} />,
    permissions: <OtherPermissions other={other} />,
    worktrees: <OtherStorage other={other} />,
    usage: <AtThatComputer title="Usage" other={other} />,
    appearance: <AtThatComputer title="Appearance" other={other} />,
    notifications: <OtherComputerNotifications name={computer.name} node={computer.kind === 'node'} />,
    shortcuts: <AtThatComputer title="Keyboard shortcuts" other={other} />,
  };
  return <>{page[section] ?? page.general}</>;
}

export function SettingsPage({ section: asked = 'general' }: { section?: string }) {
  const computers = useSettingsComputers();
  const side = useContext(WorkspaceSideContext);
  const [vaultVisit, setVaultVisit] = useState(0);
  const nodeId = workerNodeId(RENAMED[asked] ?? asked);
  // A node's old page (`#/settings/connections/nodes/<id>`) is Settings with that computer picked, on General.
  useEffect(() => {
    if (!nodeId) return;
    pickSettingsComputer(nodeId);
    openView({ kind: 'settings', section: 'general' }, false);
  }, [nodeId]);
  const picked = computers.picked;
  const other = picked && !picked.here ? picked : null;
  const askedSection = nodeId ? 'general' : RENAMED[asked] ?? asked;
  // A worker node has no window: a section only a window has falls back to General.
  const section = other?.kind === 'node' && WINDOW_SECTIONS.has(askedSection) ? 'general' : askedSection;
  const setupLeftCount = useSetupLeft();
  const factoriesOn = useFactoriesOn();
  const width = useTabs((v) => v.sidebar.settingsWidth);
  const item = (id: SettingsSection) => other?.kind === 'node' && WINDOW_SECTIONS.has(id) ? null : (
    <button key={id} className={`side-link${section.split('/')[0] === id ? ' active' : ''}`} aria-current={section.split('/')[0] === id ? 'page' : undefined} {...opener((newTab) => {
      if (id === 'vault' && section === 'vault' && !newTab) {
        guardLeave(() => setVaultVisit((visit) => visit + 1), side);
      } else {
        openView({ kind: 'settings', section: id }, newTab);
      }
    }, () => openView({ kind: 'settings', section: id }))}>
      {SECTION_NAV[id].icon}
      <span className="link-label" title={SECTION_NAV[id].label}>{SECTION_NAV[id].label}</span>
      {computers.picked && ACCOUNT_SECTIONS.has(id) && <span className="nav-scope" title={ALL_COMPUTERS} aria-label={ALL_COMPUTERS}><Globe aria-hidden /></span>}
    </button>
  );
  return (
    <div className="settings" style={width === undefined ? undefined : { '--settings-width': `${width}px` } as CSSProperties}>
      <div className="settings-side">
      <nav className="settings-nav" aria-label="Settings sections">
        <div className="settings-nav-title">Settings</div>
        <ComputerSwitcher computers={computers} onPick={(id) => { if (COMPUTER_SECTIONS.has(section)) guardLeave(() => pickSettingsComputer(id), side); else pickSettingsComputer(id); }} />
        {setupLeftCount > 0 && (
          <button className={`side-link${section === 'connections/setup' ? ' active' : ''}`} aria-current={section === 'connections/setup' ? 'page' : undefined} {...opener((newTab) => openView({ kind: 'settings', section: 'connections/setup' }, newTab))}>
            <ListChecks aria-hidden />
            <span className="link-label">Finish set up</span>
            <span className="setup-left" aria-label={setupLeftText(setupLeftCount)} title={setupLeftText(setupLeftCount)}>{setupLeftCount}</span>
          </button>
        )}
        <div className="settings-nav-group">Personal</div>
        {item('general')}
        {item('appearance')}
        {item('colours')}
        {item('notifications')}
        {item('shortcuts')}
        <div className="settings-nav-group">Agents</div>
        {item('presets')}
        {item('workflow')}
        {factoriesOn && item('factories')}
        {item('bearings')}
        {item('agent-setup')}
        {item('usage')}
        {item('environment')}
        {item('permissions')}
        <div className="settings-nav-group">Workspace</div>
        {item('git')}
        {item('code-reviews')}
        {item('tickets')}
        {item('connections')}
        {item('vault')}
        {item('worktrees')}
        {item('experimental')}
        {item('archived')}
      </nav>
      <ResizeEdge side="right" width={width ?? SETTINGS_WIDTH.initial} limits={SETTINGS_WIDTH} onResize={tabActions.setSettingsWidth} label="Resize the settings list" />
      </div>
      <div className="settings-main">
      <div className={`settings-body settings-${section.replaceAll('/', '-')}`} key={section}>
        {other && COMPUTER_SECTIONS.has(section) ? (
          <OtherComputerSection section={section} computer={other} />
        ) : section === 'appearance' ? (
          <AppearanceSetting page />
        ) : section === 'colours' ? (
          <ColoursSetting />
        ) : section === 'notifications' ? (
          <NotificationsPage />
        ) : /^(notifications|factories)\/channel\//.test(section) ? (
          <ChannelPage name={section.split('/').slice(2).join('/')} home={section.startsWith('factories') ? 'factories' : 'notifications'} />
        ) : section === 'environment' ? (
          <>
            <GlobalEnvSetting page />
            <AgentSettingsSetting />
          </>
        ) : section === 'permissions' ? (
          <>
            <h1>Permissions</h1>
            <SandboxAllowSetting />
            <CommitSigningSetting />
          </>
        ) : section === 'presets' ? (
          <PresetsSetting />
        ) : section === 'shortcuts' ? (
          <ShortcutsSetting />
        ) : section === 'agent-setup' ? (
          <McpServersPage />
        ) : section === 'usage' ? (
          <Usage />
        ) : section.startsWith('agent-setup/mcp/') ? (
          <McpServerPage name={section.split('/')[2] ?? 'new'} projectId={section.split('/')[3] ?? ''} />
        ) : section === 'git' ? (
          <Git />
        ) : section === 'code-reviews' ? (
          <CodeReviewsSettings />
        ) : section === 'tickets' ? (
          <TicketsSettings />
        ) : section === 'bearings' ? (
          <BearingsSettings />
        ) : section === 'workflow' ? (
          <Workflow />
        ) : section === 'vault' ? (
          <VaultSettings key={vaultVisit} />
        ) : section === 'experimental' ? (
          <ExperimentalSetting />
        ) : section === 'factories' && !factoriesOn ? (
          <FactoriesOff />
        ) : section === 'factories' ? (
          <>
            <h1>Factories</h1>
            <div className="settings-meta">Account settings · All computers</div>
            <LearningSetting />
            <ChecksSetting />
            <AccountChannels home="factories" />
            <InputsSetting />
            <ComputersSetting />
          </>
        ) : section === 'connections' ? (
          <Connections other={other} />
        ) : section === 'connections/recovery' ? (
          <ConnectRecoveryPage />
        ) : section === 'connections/setup' ? (
          <SetupThisComputerPage />
        ) : section === 'archived' ? (
          <ArchivedSettings />
        ) : section === 'worktrees' ? (
          <LocalStorage computer={picked ?? { name: thisComputer(), kind: 'desktop', here: true }} />
        ) : section === 'add-project' ? (
          <CreateProjectPage />
        ) : (
          <General />
        )}
      </div>
      <SaveBar watch={section} />
      </div>
    </div>
  );
}
