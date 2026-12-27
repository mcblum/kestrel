// A session's top lines, always two. One: its title (and a warning when Kestrel's tools are
// missing), the pane icons on the right. Two, quieter: its group, its project, and a short git
// summary that opens the Details pane. Tags are edited in Details; activity state is the tab's dot.
// Beside the pane icons: the branch's pull request chip, and "Create PR" when it has no open one;
// its menu also removes the worktree ("Worktree" offers that alone otherwise). A session reviewing
// somebody else's request has "View PR #7" there instead, which opens it on its host (`requestButton`).
import { useMemo } from 'react';
import { SessionTicketChip } from './TicketChip.tsx';
import { useProjectTint } from '../colours.ts';
import { FamilyChip } from './FamilyChip.tsx';
import { RunChip } from '../followups/plan/RunChip.tsx';
import { useRunLedBy } from '../followups/plan/RunLine.tsx';
import { ExternalLink, Folder, Monitor, Plug, TriangleAlert, FolderGit2 } from 'lucide-react';
import { paneOnItsOwnScreen } from '@kestrel/agent-contract/computers';
import { useMachineName } from '../machines.ts';
import { serverStateText } from '@kestrel/agent-contract/connect';
import { fitsGroup } from '@kestrel/agent-contract/projects';
import { lookupHost, type GitStatus, type PullRequest } from '@kestrel/agent-contract/core';
import type { SessionDetail, SessionView } from '@kestrel/agent-contract/core';
import type { Sourced } from '@kestrel/agent-contract/core';
import type { Panes } from '../paneState.ts';
import { filingMark, projectName, UNSCOPED } from '../labels.ts';
import { FilingTag } from './FilingTag.tsx';
import { actions, appStore, useApp } from '../store.ts';
import { GitSummary } from './details/GitSummary.tsx';
import { CONVERSATION_ID, requestButton } from '@kestrel/code-review';
import { hostTerms } from '@kestrel/agent-contract/core';
import { changedFilesText, uncommittedCount } from '@kestrel/code-review';
import { PullRequestSummary, type PullRequestSource } from './PullRequestView.tsx';
import { CreatePullRequestButton } from './CreatePullRequestButton.tsx';
import { useWorktreeMenu } from './WorktreeConfirmations.tsx';
import { PaneToolbar } from './PaneToolbar.tsx';
import { OutputsButton } from './OutputsButton.tsx';
import { useRequestSide, useWorkingTree } from '../workingTree.ts';
import { PullRequestGroup } from './PullRequestGroup.tsx';
import { useAttentionPrefs } from '../attentionPrefs.ts';
import { sessionRequestTree, type SessionRequestNode } from '../sessionRequests.ts';
import { openPullRequest, selectSessionDocument } from '../sessionView.ts';
import { openSession } from '../route.ts';

const firstHost = (node: SessionRequestNode): SessionRequestNode['host'] => node.host ?? node.children.map(firstHost).find(Boolean);

function openRequestSession(id: string) {
  const existing = appStore.get().tabs.state.tabs.some((tab) => tab.kind === 'session' && tab.sessionId === id);
  openSession(id, !existing);
}

function GroupSelect({ session }: { session: SessionView }) {
  const all = useApp((s) => s.workspace?.groups) ?? [];
  // Only groups it may join: a project's group takes only that project's sessions.
  const groups = all.filter((g) => g.id === session.groupId || fitsGroup(g, session));
  // Its tooltip names the group in full, as the closed picker may cut it short (details.css).
  const current = groups.find((g) => g.id === session.groupId)?.name ?? 'No group';
  return (
    <>
      <span className="bar-item bar-group">
        <Folder aria-hidden />
        <select className="work-folder" aria-label="Group" title={current} value={session.groupId ?? ''} onChange={(e) => void actions.moveSession(session.id, e.target.value || null)}>
          <option value="">No group</option>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </select>
      </span>
      <span className="bar-sep">/</span>
    </>
  );
}

function ToolsMissing({ detail }: { detail: SessionDetail | undefined }) {
  if (detail?.kestrelTools !== 'missing') return null;
  return (
    <span className="bar-item tools-missing">
      <TriangleAlert aria-hidden />
      Kestrel tools missing{detail.kestrelMissing && detail.kestrelMissing.length > 0 ? `: ${detail.kestrelMissing.join(', ')}` : ''}
    </span>
  );
}

/**
 * Kestrel's own MCP servers this session was handed, as its agent reported them at start (shared/mcp-servers.ts):
 * the names, quiet when every one connected, marked when one did not or this agent cannot be handed it.
 */
function McpServersMark({ detail }: { detail: SessionDetail | undefined }) {
  const servers = detail?.mcpServers ?? [];
  if (servers.length === 0) return null;
  const trouble = servers.filter((s) => s.state !== 'connected');
  const title = servers.map(serverStateText).join('\n');
  return (
    <span className={`bar-item mcp-servers-mark${trouble.length ? ' tools-missing' : ''}`} title={title} aria-label={`MCP servers: ${title}`}>
      {trouble.length ? <TriangleAlert aria-hidden /> : <Plug aria-hidden />}
      {trouble.length ? `MCP: ${trouble.map((s) => (s.state === 'not-for-agent' ? `${s.name} not for this agent` : `${s.name} ${s.state === 'unknown' ? 'not reported' : s.state.replace(/-/g, ' ')}`)).join(', ')}` : `MCP: ${servers.map((s) => s.name).join(', ')}`}
    </span>
  );
}

/**
 * What of its project's instructions and files the agent was not given, and where it is ("Its files are on Mac
 * mini."; issue 92): the first line, the rest on hover.
 */
function ProjectMissingMark({ detail }: { detail: SessionDetail | undefined }) {
  const missing = detail?.projectMissing ?? [];
  if (missing.length === 0) return null;
  const title = missing.join('\n');
  return (
    <span className="bar-item tools-missing" title={title} aria-label={`Project material not here: ${title}`}>
      <TriangleAlert aria-hidden />
      {missing.length === 1 ? missing[0] : `${missing[0]} (and ${missing.length - 1} more)`}
    </span>
  );
}

interface Props {
  session: SessionView;
  detail: SessionDetail | undefined;
  panes: Panes;
  browserTitle: string | null | undefined;
  git: Sourced<GitStatus>;
  pullRequests: PullRequestSource;
  onOpenPullRequest: (pr: PullRequest) => void;
}

function Where({ session }: { session: SessionView }) {
  const projects = useApp((s) => s.workspace?.projects) ?? [];
  const mark = filingMark(session.filing.status, session.filing.discarded);
  const name = projectName(session, projects);
  // A pill in the project's colour, drawn like the workstream's chip beside it (Matt, 2026-11-22).
  const tint = useProjectTint(session.filing.projectId ?? '');
  if (name === UNSCOPED) return <span className="bar-item bar-project bar-none">No project</span>;
  return (
    <span className={`bar-item bar-project tag-chip project-chip${tint.className}`} style={tint.style}>
      <FolderGit2 aria-hidden />
      <span className="project-chip-name">{name}</span>
      <FilingTag mark={mark} />
    </span>
  );
}

export function SessionBar({ session, detail, panes, browserTitle, git, pullRequests, onOpenPullRequest }: Props) {
  const files = detail?.files ?? [];
  const runningCommands = useApp((s) => s.live.get(session.id)?.commands.filter((c) => c.status === 'running').length ?? 0);
  const worktree = useWorktreeMenu(session);
  // A guest works on its host's branch, in its host's worktree (@kestrel/code-review).
  const tree = useWorkingTree(session);
  const side = useRequestSide(session);
  const links = useApp((s) => s.workspace?.links);
  const sessions = useApp((s) => s.sessionsById);
  const lookups = useApp((s) => s.pullRequests);
  const workstreams = useApp((s) => s.workspace?.workstreams);
  const prefs = useAttentionPrefs();
  const requestTree = useMemo(() => sessionRequestTree(session, links ?? [], sessions, lookups, workstreams, prefs), [session, links, sessions, lookups, workstreams, prefs]);
  const leadsRun = useRunLedBy(session.id) !== undefined;
  const descendantRequests = requestTree.children.length > 0;

  const branch = tree.tree?.branch ?? null;
  // A session on another computer: its terminal opens here like any other; its browser and simulator are that
  // computer's own screen, and their icons say so.
  const machine = useMachineName(session.runsOn);
  const there = machine ? { browser: paneOnItsOwnScreen('browser', machine), simulator: paneOnItsOwnScreen('simulator', machine) } : undefined;
  const button = requestButton({ ...(session.review ? { review: session.review } : {}), branch, worktreeDiscarded: !tree.tree }, pullRequests.value, git);
  return (
    <header className="session-bar session-head">
      {/* Line one: the title, and the pane icons. */}
      <div className="bar-line bar-line-title">
        <span className="bar-title" title={session.title}>
          {session.title}{leadsRun && ' · Run orchestrator'}
        </span>
        <ToolsMissing detail={detail} />
        <McpServersMark detail={detail} />
        <ProjectMissingMark detail={detail} />
        {(descendantRequests || side.branch || button) && (
          <span className="bar-pr">
            {descendantRequests ? (
              <PullRequestGroup key={session.id} tree={requestTree} terms={hostTerms(firstHost(requestTree))}
                sessionId={session.id} onRefresh={pullRequests.refresh} onOpen={onOpenPullRequest} onOpenSession={(id) => {
                  selectSessionDocument(id, CONVERSATION_ID);
                  openRequestSession(id);
                }} onOpenSessionRequest={(id, pr) => {
                  openPullRequest(id, pr);
                  openRequestSession(id);
                }} />
            ) : side.branch && <PullRequestSummary sessionId={session.id} onRefresh={pullRequests.refresh} value={pullRequests.value} onOpen={onOpenPullRequest} />}
            {button?.kind === 'create' && <CreatePullRequestButton sessionId={session.id} terms={hostTerms(lookupHost(pullRequests.value))} git={git} worktree={worktree} />}
            {button?.kind === 'view' && (
              <button type="button" className="pr-create-button" title={button.title} onClick={() => window.open(button.url, '_blank', 'noreferrer')}>
                <ExternalLink aria-hidden />
                {button.label}
              </button>
            )}
          </span>
        )}
        <PaneToolbar
          open={panes.state.open}
          onToggle={panes.toggle}
          extras={{
            counts: { changes: files.length, commands: runningCommands },
            countLabels: { commands: `${runningCommands} running` },
            attention: { changes: uncommittedCount(git) > 0 },
            titles: { changes: changedFilesText(files.length, uncommittedCount(git)) ?? 'Changes', browser: browserTitle ? `Browser · ${browserTitle}` : 'Browser', context: 'Details', commands: runningCommands > 0 ? `Commands · ${runningCommands} running` : 'Commands' },
            labels: { context: 'Session details' },
            ...(there ? { disabled: there } : {}),
          }}
          onBlocked={actions.showError}
          after={<OutputsButton sessionId={session.id} />}
        />
      </div>
      {/* Line two, quieter: the run it works for, where it works, the work it is part of (its workstream, or the sessions it started) with their requests, and its git state. Tags are in Details. */}
      <div className="bar-line bar-line-where">
        <RunChip sessionId={session.id} />
        {machine && (
          <span className="bar-item" title={`This session runs on ${machine}. Its files, shells and agent are there; its terminal opens here`}>
            <Monitor aria-hidden />
            Runs on {machine}
          </span>
        )}
        {session.groupId && <GroupSelect session={session} />}
        <Where session={session} />
        <FamilyChip sessionId={session.id} />
        <SessionTicketChip sessionId={session.id} />
        {branch && <GitSummary branch={branch} files={files} git={git} host={tree.tree?.host ?? null} onOpen={() => panes.show('context')} />}
      </div>
    </header>
  );
}
