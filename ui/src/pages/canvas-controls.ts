import { primaryPullRequest, pullRequestStatus, type PullRequestLookup } from '@kestrel/agent-contract/shared/details';
import { hostTerms, requestNumber } from '@kestrel/agent-contract/shared/host-terms';
import { DEFAULT_ATTENTION_PREFS, type AttentionPrefs } from '@kestrel/agent-contract/shared/request-attention';
import { groupOrder } from '@kestrel/server/request-group';
import { requestIcon, type RequestTone } from '@kestrel/server/row-slot';
import type { Sourced } from '@kestrel/agent-contract/shared/sourced';

export const canvasSizes = ['compact', 'comfortable'] as const;
export type CanvasSize = typeof canvasSizes[number];
export type CanvasFocus = 'working' | 'attention' | 'checks' | 'failed' | 'ready' | 'merged';
export type CanvasCardState = ReturnType<typeof canvasCardState>;
/** What a card's pull request adds to the focus bar: its checks running or failed, ready to merge, or merged. */
export type CanvasRequestState = 'checks' | 'failed' | 'ready' | 'merged' | null;

const SIZE_KEY = 'kestrel.canvas-card-size';

export function readCanvasSize(): CanvasSize {
  try {
    if (localStorage.getItem(SIZE_KEY) === 'compact') return 'compact';
  } catch {
    // The canvas still works when storage is blocked.
  }
  return 'comfortable';
}

export function saveCanvasSize(size: CanvasSize): void {
  try {
    localStorage.setItem(SIZE_KEY, size);
  } catch {
    // The current view keeps its size when storage is blocked.
  }
}

export function canvasCardState(waiting: boolean, running: boolean, unread: boolean): 'attention' | 'working' | 'unread' | 'quiet' {
  return waiting ? 'attention' : running ? 'working' : unread ? 'unread' : 'quiet';
}

export function toggleCanvasFocus(current: CanvasFocus | null, selected: CanvasFocus | null): CanvasFocus | null {
  return current === selected ? null : selected;
}

/**
 * The session's primary request: open or a draft with checks running or failed, ready to merge (the request's own
 * status, `pullRequestStatus`), or merged (only when none is open). A closed request is never the one read, so a
 * newer closed request does not hide a merged one the card shows.
 */
export function canvasRequestState(lookup: Sourced<PullRequestLookup> | undefined): CanvasRequestState {
  if (lookup?.state !== 'ready') return null;
  const pr = primaryPullRequest(lookup.value.pullRequests.filter(p => p.state !== 'closed'));
  if (!pr) return null;
  if (pr.state === 'merged') return 'merged';
  const active = pr.state === 'open' || pr.state === 'draft';
  if (active && pr.checks === 'running') return 'checks';
  if (active && pr.checks === 'failing') return 'failed';
  return pullRequestStatus(pr).label === 'Ready to merge' ? 'ready' : null;
}

/** Whether a card stays lit under the focus: its state for Working and Need you, its request for the others. */
export function matchesCanvasFocus(focus: CanvasFocus, state: CanvasCardState, request: CanvasRequestState): boolean {
  return focus === 'working' || focus === 'attention' ? state === focus : request === focus;
}

/** One pull request mark on a card: its status colour, the needs-you cross, the wash while its checks run, and its name. */
export interface CanvasRequestMark {
  number: number;
  tone: RequestTone;
  alert: boolean;
  running: boolean;
  label: string;
}

/** How many marks a card draws before "+N". */
export const CANVAS_REQUEST_MARKS = 3;

/**
 * A card's request marks, in the group pill's order: every request but a closed one, each in its status colour
 * (pullRequestStatus). The primary one is the sidebar's mark (requestIcon), so it carries the needs-you cross.
 */
export function canvasRequestMarks(lookup: Sourced<PullRequestLookup> | undefined, prefs: AttentionPrefs = DEFAULT_ATTENTION_PREFS): CanvasRequestMark[] {
  if (lookup?.state !== 'ready') return [];
  const terms = hostTerms(lookup.value.host);
  const primary = primaryPullRequest(lookup.value.pullRequests);
  const icon = requestIcon(lookup, prefs);
  return groupOrder(lookup.value.pullRequests).filter(pr => pr.state !== 'closed').map(pr => {
    const running = (pr.state === 'open' || pr.state === 'draft') && pr.checks === 'running';
    if (pr === primary && icon) return { number: pr.number, tone: icon.tone, alert: icon.alert === true, running, label: icon.label };
    const status = pullRequestStatus(pr);
    return { number: pr.number, tone: status.tone, alert: false, running, label: `${terms.longTitle} ${requestNumber(terms, pr.number)} · ${status.label}` };
  });
}
