// The request pill for a session with more than one pull or merge request: a grey "3 PRs ▾" button
// with a thin strip along its bottom, one equal segment per request in its status colour, and a
// popover listing each request (number, title, status) with the single pill's separate targets
// (PullRequestParts.tsx). Hover opens it, with a short close delay so the pointer can reach it; a
// click on the pill pins it until Escape, a press outside, or a second click. Enter or Space opens
// and pins it and moves focus in; Escape closes it and returns focus to the pill. While a Merge
// now confirmation is open the popover stays. Kept inside the window by usePopupPlacement, and no taller than
// its stylesheet allows: a long list scrolls in it. The tree of a session that brought many others in shows its
// open requests; the merged and closed ones are a count at its foot that shows them, remembered per session.
// `compact` is the pill's smaller size (pull-request-group.css), used for the requests of the sessions a
// session brought in (BroughtInRequests.tsx); `sessionOf` then names each request's session in its row.
import { useEffect, useId, useMemo, useRef, useState, type FocusEvent, type MouseEvent } from 'react';
import { ChevronDown, GitPullRequest } from 'lucide-react';
import { pullRequestStatus, type PullRequest } from '@kestrel/agent-contract/core';
import { hostTerms, requestNumber, type HostTerms } from '@kestrel/agent-contract/core';
import { groupDescription, groupLabel, groupOrder, stripSegments } from '@kestrel/code-review';
import { requestParts, useRequestMerge } from './PullRequestParts.tsx';
import { rectOf, usePopupPlacement } from './usePopupPlacement.ts';
import '../styles/pull-request-group.css';
import { finishedCount, openRequestTree, type SessionRequestNode } from '../sessionRequests.ts';
import { useCardSetting, saveCardSetting } from '../cardMinimized.ts';
import { DialogShell } from './DialogShell.tsx';
import { contextMenu } from '../menuState.ts';
import { refreshPullRequests } from './details/sources.ts';

/** How long the popover waits after the pointer leaves before closing, so it can travel into it. */
const HOVER_CLOSE_DELAY_MS = 220;
/** Space between the pill and the popover. */
const POPOVER_GAP = 4;
/** What a press inside the popover can focus first. */
const FOCUSABLE = 'button:not(:disabled), a[href]';

type Mode = 'closed' | 'hover' | 'pinned';

interface Props {
  pullRequests?: readonly PullRequest[];
  terms: HostTerms;
  onOpen: (pr: PullRequest) => void;
  sessionId?: string;
  onRefresh?: () => void;
  /** The smaller size of the pill. */
  compact?: boolean;
  /** The session a request belongs to, named in its row, where the requests are not all this session's. */
  sessionOf?: (pr: PullRequest) => string | undefined;
  /** What the popover is called; "Pull requests for this session" unless given. */
  popoverLabel?: string;
  tree?: SessionRequestNode;
  onOpenSession?: (sessionId: string) => void;
  onOpenSessionRequest?: (sessionId: string, pr: PullRequest) => void;
}

const NO_REQUESTS: readonly PullRequest[] = [];
const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();

function treeSegments(node: SessionRequestNode, hosts: Set<HostTerms>): ReturnType<typeof stripSegments> {
  const terms = hostTerms(node.host);
  if (node.requests.length > 0) hosts.add(terms);
  return [
    ...node.requests.map((pr) => {
      const { tone, label } = pullRequestStatus(pr);
      return { number: pr.number, tone, label: `${requestNumber(terms, pr.number)} ${label}` };
    }),
    ...node.children.flatMap((child) => treeSegments(child, hosts)),
  ];
}

/** One request in the popover: its number, title and status, each target separate. */
function GroupRow({ pr, terms, onOpen, onMerge, session }: { pr: PullRequest; terms: HostTerms; onOpen: (pr: PullRequest) => void; onMerge?: (pr: PullRequest, label: string) => void; session?: string }) {
  const parts = requestParts({ pr, terms, onOpen, onMerge });
  return (
    <li className="pr-group-row">
      {parts.number}
      <span className="pr-group-title" title={session ? `${pr.title} · ${session}` : pr.title}>
        {pr.title}
        {session && <span className="pr-group-session">{session}</span>}
      </span>
      {parts.external}
      <span className={`pr-group-status pr-tone-${pullRequestStatus(pr).tone}`}>{parts.status}</span>
    </li>
  );
}

/** Open, pinned or closed, with the hover close delay. */
function usePopoverMode() {
  const [mode, setMode] = useState<Mode>('closed');
  const timer = useRef<number | undefined>(undefined);
  const cancelClose = () => window.clearTimeout(timer.current);
  useEffect(() => cancelClose, []);
  return {
    mode,
    setMode,
    cancelClose,
    hoverIn: () => { cancelClose(); setMode((m) => (m === 'closed' ? 'hover' : m)); },
    hoverOut: () => { cancelClose(); timer.current = window.setTimeout(() => setMode((m) => (m === 'hover' ? 'closed' : m)), HOVER_CLOSE_DELAY_MS); },
  };
}

export function PullRequestGroup({ pullRequests = NO_REQUESTS, terms, onOpen, sessionId, onRefresh, compact = false, sessionOf, popoverLabel, tree, onOpenSession, onOpenSessionRequest }: Props) {
  const popover = usePopoverMode();
  const { mode, setMode } = popover;
  const merge = useRequestMerge();
  const [statusDetail, setStatusDetail] = useState<{ pr: PullRequest; terms: HostTerms; repository: string }>();
  const modalOpen = merge.open || !!statusDetail;
  const wrap = useRef<HTMLSpanElement>(null);
  const pill = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const focusOnOpen = useRef(false);
  const popId = useId();
  const ordered = useMemo(() => groupOrder(pullRequests), [pullRequests]);
  const { segments, mixedHosts } = useMemo(() => {
    const hosts = new Set<HostTerms>();
    const segments = tree ? treeSegments(tree, hosts) : stripSegments(terms, pullRequests);
    return { segments, mixedHosts: hosts.size > 1 };
  }, [tree, terms, pullRequests]);
  const isOpen = mode !== 'closed' || modalOpen;
  const finishedKey = `pr-group.finished.${tree?.sessionId ?? ''}`;
  const showsFinished = useCardSetting(finishedKey, '') === '1';
  const finished = tree ? finishedCount(tree) : 0;
  // With nothing open there is nothing to fold them behind.
  const folds = finished > 0 && finished < segments.length;
  const shownTree = useMemo(() => (tree && folds && !showsFinished ? openRequestTree(tree) : tree), [tree, folds, showsFinished]);

  usePopupPlacement(box, () => (pill.current ? { anchor: rectOf(pill.current), side: 'below', align: 'end', gap: POPOVER_GAP } : null), [isOpen]);

  const checksMenuOpen = () => {
    const anchor = contextMenu.current()?.returnFocus;
    return !!anchor && !!wrap.current?.contains(anchor);
  };

  const close = (returnFocus: boolean) => {
    if (checksMenuOpen()) contextMenu.close();
    popover.cancelClose();
    setMode('closed');
    if (returnFocus) pill.current?.focus();
  };

  // Escape and a press outside close it; neither while the merge confirmation is open (it is outside, and has its own Escape).
  useEffect(() => {
    if (!isOpen || modalOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !checksMenuOpen()) close(true); };
    const onPress = (e: PointerEvent) => { if (!checksMenuOpen() && !(e.target instanceof Node && wrap.current?.contains(e.target))) close(false); };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPress, true);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPress, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `close` only uses refs and setters.
  }, [isOpen, modalOpen]);

  // Opened from the keyboard: focus its first target.
  useEffect(() => {
    if (mode !== 'pinned' || !focusOnOpen.current) return;
    focusOnOpen.current = false;
    box.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus({ preventScroll: true });
  }, [mode]);

  const onPillClick = (e: MouseEvent) => {
    stop(e);
    popover.cancelClose();
    if (mode === 'pinned') return close(false);
    focusOnOpen.current = e.detail === 0; // Enter or Space
    setMode('pinned');
  };
  // Tabbing out of it closes it; focus moving into the merge confirmation does not.
  const onBlur = (e: FocusEvent) => {
    const next = e.relatedTarget;
    if (next instanceof Node && !wrap.current?.contains(next) && !modalOpen && !checksMenuOpen()) close(false);
  };
  const openRequest = (pr: PullRequest) => { close(false); onOpen(pr); };
  const mergeFor = (id: string | undefined, refresh?: () => void) => id ? (pr: PullRequest, label: string) => {
    setMode('pinned');
    merge.start(id, pr, label, refresh);
  } : undefined;
  const renderNode = (node: SessionRequestNode) => {
    const own = node === shownTree;
    const open = own ? openRequest : (pr: PullRequest) => {
      close(false);
      onOpenSessionRequest?.(node.sessionId, pr);
    };
    const onMerge = own ? mergeFor(sessionId, onRefresh) : mergeFor(node.sessionId, () => refreshPullRequests(node.ownerId ?? node.sessionId));
    const terms = hostTerms(node.host);
    const sessionButton = <button type="button" className="pr-group-owner" title={`Go to ${node.title}`} onClick={() => {
      close(false);
      onOpenSession?.(node.sessionId);
    }}>{node.title}</button>;
    return <li key={node.sessionId}>
      {node.requests.length === 0 ? sessionButton : node.requests.map((pr) => {
        const path = URL.canParse(pr.url) ? new URL(pr.url).pathname : '';
        const repository = /^\/(.+?)\/(?:-\/merge_requests|pull)\/\d+(?:\/|$)/.exec(path)?.[1] ?? terms.service;
        const parts = requestParts({ pr, terms, onOpen: open, onMerge, repository, onStatus: () => {
          popover.cancelClose();
          setMode('pinned');
          setStatusDetail({ pr, terms, repository });
        } });
        return <div className="pr-group-card" key={pr.number}>
          {sessionButton}
          <div className="pr-group-meta">
            <GitPullRequest aria-hidden />
            {parts.number}
            {parts.external && <>· {parts.external}</>}
          </div>
          <span className={`pr-group-status pr-tone-${pullRequestStatus(pr).tone}`}>{parts.status}</span>
        </div>;
      })}
      {node.children.length > 0 && <ul className="pr-group-list pr-group-children">{node.children.map(renderNode)}</ul>}
    </li>;
  };
  const countLabel = mixedHosts ? `${segments.length} requests` : groupLabel(terms, segments.length);
  const description = tree
    ? `${countLabel}: ${segments.map((segment) => segment.label).join(', ')}`
    : groupDescription(terms, pullRequests);

  return (
    <span ref={wrap} className="pr-group" onMouseEnter={popover.hoverIn} onMouseLeave={popover.hoverOut} onBlur={onBlur} onClick={stop} onAuxClick={stop} onClickCapture={(event) => {
      if (event.target instanceof Element && event.target.closest('.pr-status-button[aria-haspopup="menu"]')) setMode('pinned');
    }}>
      <button ref={pill} type="button" className={`pr-group-pill${compact ? ' compact' : ''}`} aria-haspopup="dialog" aria-expanded={isOpen} aria-controls={isOpen ? popId : undefined} aria-label={description} title={description} onClick={onPillClick}>
        <GitPullRequest aria-hidden />
        {countLabel}
        <ChevronDown aria-hidden className="pr-group-chevron" />
        <span className="pr-group-strip" aria-hidden>
          {segments.map((s, i) => <span key={`${i}:${s.number}`} className={`pr-tone-${s.tone}`} />)}
        </span>
      </button>
      {isOpen && (
        <div ref={box} id={popId} className={`pr-group-popover${tree ? ' pr-group-tree' : ''}`} role="dialog" aria-label={popoverLabel ?? (mixedHosts ? 'Requests for this session' : `${terms.longTitle}s for this session`)}>
          <ul className="pr-group-list">
            {shownTree ? renderNode(shownTree) : ordered.map((pr, i) => <GroupRow key={`${i}:${pr.number}`} pr={pr} terms={terms} onOpen={openRequest} onMerge={mergeFor(sessionId, onRefresh)} session={sessionOf?.(pr)} />)}
          </ul>
          {folds && <button type="button" className="link-button pr-group-finished" aria-expanded={showsFinished}
            onClick={() => { popover.cancelClose(); setMode('pinned'); saveCardSetting(finishedKey, showsFinished ? '' : '1'); }}>
            {showsFinished ? `Hide ${finished} merged or closed` : `Show ${finished} merged or closed`}
          </button>}
        </div>
      )}
      {merge.confirmation}
      {statusDetail && <DialogShell
        icon={<GitPullRequest size={20} aria-hidden />}
        eyebrow={statusDetail.terms.longTitle}
        title={statusDetail.pr.title}
        busy={false}
        onClose={() => setStatusDetail(undefined)}
        closeLabel="Close"
        actions={null}
      >
        <p>{requestNumber(statusDetail.terms, statusDetail.pr.number)} · {statusDetail.repository} · {pullRequestStatus(statusDetail.pr).label}</p>
      </DialogShell>}
    </span>
  );
}
