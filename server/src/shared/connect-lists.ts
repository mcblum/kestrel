import type { JobsView } from '../jobs/service.ts';
// What a phone reads of the Code reviews and Tickets pages (kestrel-connect.md, "The Code reviews and
// Tickets pages on a phone"): the views the window's pushes carry, or off in the desk's words. One
// definition for the dispatcher's reads, its pushes and the held records. Pure.
import type { PhoneScope } from '@kestrel/agent-contract/shared/scope-of-work';
import type { SidebarOrders } from './account-arrangement.ts';
import type { ColourSettings } from './colours.ts';
import type { AccountArchiveView } from './archive-refusal.ts';
import { broughtInByLead, type BroughtInRequests, type BroughtInState } from './brought-in-requests.ts';
import type { SessionView, WorkspaceState } from '@kestrel/agent-contract/model';
import type { PullRequestLookup } from '@kestrel/agent-contract/shared/details';
import { attentionBySession, type AttentionPrefs, type AttentionSession, type RequestAttention } from '@kestrel/agent-contract/shared/request-attention';
import type { Sourced } from '@kestrel/agent-contract/shared/sourced';
import { REVIEWS_OFF_REASON, type ReviewMode } from '@kestrel/agent-contract/shared/review-settings';
import type { ReviewRequestsView } from '@kestrel/agent-contract/shared/review-requests';
import type { Seen } from '@kestrel/agent-contract/shared/unread';
import type { PhoneWorkflows } from './phone-workflows.ts';
import type { PhoneArtifact } from './phone-artifacts.ts';
import { ticketsOn, ticketSourcesOff, TICKETS_OFF_REASON, type TicketsView } from '@kestrel/agent-contract/shared/tickets';

export type ReviewsAnswer = { on: false; reason: string } | { on: true; view: ReviewRequestsView };
export type TicketsAnswer = { on: false; reason: string } | { on: true; view: TicketsView; sourcesOff: string[] };

/**
 * What `state.read` answers and a `state` push carries: the workspace state the window gets, and the one seen
 * record (session id -> the activity time looked at; the same map as GET /api/seen), so a phone draws the same
 * unread dots. `seen` is optional for a phone's sake: a desk older than it sends none.
 */
export type StateAnswer = WorkspaceState & {
  seen?: Seen;
  jobs?: JobsView;
  /**
   * The sidebar's orders, the account's (arrangement-store.ts): groups and top-level sessions (`order`), projects,
   * tags, workstreams, the top menu, and whether sessions go by most recent or the dragged order. Absent from a desk
   * older than them.
   */
  orders?: SidebarOrders;
  /** Settings → Colours, the account's. Absent from a desk older than them. */
  colours?: ColourSettings;
  /** The account's archives of other computers' sessions and every set-back held (issue 123). Absent from a desk older than them. */
  accountArchive?: AccountArchiveView;
  /** The workflows and their runs as a phone reads them (`phoneWorkflowsOf`), bounded. Absent from a desk older than them. */
  workflows?: PhoneWorkflows;
  /** The Scopes of Work as a phone draws them (`phoneScopesOf`): bounded, each brief only its first part. Absent from a desk older than them. */
  scopes?: PhoneScope[];
  /** The artifacts as a phone lists them (`phoneArtifactsOf`): bounded and read only. Absent when there are none, and from a desk older than them. */
  artifacts?: PhoneArtifact[];
};

export function reviewsAnswer(view: ReviewRequestsView, mode: ReviewMode): ReviewsAnswer {
  return mode === 'off' ? { on: false, reason: REVIEWS_OFF_REASON } : { on: true, view };
}

export function ticketsAnswer(view: TicketsView): TicketsAnswer {
  if (!ticketsOn(view)) return { on: false, reason: TICKETS_OFF_REASON };
  const withoutLabels = <T extends { labels?: string[] }>({ labels: _labels, ...ticket }: T) => ticket;
  const { tickets, dismissed, closed, attached } = view;
  return {
    on: true, sourcesOff: ticketSourcesOff(view.settings),
    view: { ...view, tickets: tickets.map(withoutLabels), dismissed: dismissed.map(withoutLabels), closed: closed.map(withoutLabels), attached: attached.map(withoutLabels) },
  };
}

/**
 * The answers as held while the desk is away: no ticket `details` (a cache of the pages the desk opened),
 * and nothing of a project kept off Kestrel Connect. The `none` entry covers requests and links with no project.
 */
export function heldLists(reviews: ReviewsAnswer, tickets: TicketsAnswer, keptOff: readonly string[], sessionProject: (sessionId: string) => string | null): { reviews: ReviewsAnswer; tickets: TicketsAnswer } {
  const off = new Set(keptOff);
  const kept = (projectId: string | null) => !off.has(projectId ?? 'none');
  let heldReviews = reviews;
  if (reviews.on) {
    const requests = reviews.view.requests.filter((r) => kept(r.projectId));
    const dismissed = reviews.view.dismissed.filter((r) => kept(r.projectId));
    const approved = reviews.view.approved.filter((r) => kept(r.projectId));
    const keys = new Set([...requests, ...approved, ...dismissed].map((r) => r.key));
    heldReviews = {
      on: true,
      view: { ...reviews.view, requests, approved, dismissed, unread: reviews.view.unread.filter((key) => keys.has(key)), order: reviews.view.order.filter((key) => keys.has(key)) },
    };
  }
  const heldTickets: TicketsAnswer = tickets.on
    ? { ...tickets, view: { ...tickets.view, details: {}, links: tickets.view.links.filter((l) => l.attachedTo !== 'session' || kept(sessionProject(l.id))) } }
    : tickets;
  return { reviews: heldReviews, tickets: heldTickets };
}

/** A session's pull request as a phone reads it (2026-11-24): the PR store's answers as the window's push has them, the desk's one fact of what needs the user, and the Settings → Git choices that fact was worked out with. */
export interface PullRequestsAnswer {
  pullRequests: Record<string, Sourced<PullRequestLookup>>;
  attention: Record<string, RequestAttention>;
  prefs: AttentionPrefs;
  /**
   * Added 2026-11-24: by session, the open requests of the sessions it brought in (a workstream's lead, or
   * one that delegated), worked out on the desk by the one rule (shared/brought-in-requests.ts), so the
   * phone draws the same "3 PRs" count and menu. Absent from a desk older than that: draw nothing.
   */
  broughtIn?: Record<string, BroughtInRequests>;
}

type PullRequestSession = AttentionSession & Partial<Pick<SessionView, 'aside' | 'title'>>;

/**
 * The answer from what the store holds: no sidebar (it has no request of its own and is listed nowhere), and
 * `attention` by the one rule (`attentionBySession`), so a phone never works the fact out itself. `sessions` are
 * the workspace's; a lookup for a session not among them (deleted, archived) is left out too.
 */
export function pullRequestsAnswer(sessions: readonly PullRequestSession[], all: Readonly<Record<string, Sourced<PullRequestLookup> | undefined>>, prefs: AttentionPrefs, shape: Pick<BroughtInState, 'links' | 'workstreams'> = { links: [], workstreams: [] }): PullRequestsAnswer {
  const shown = sessions.filter((s) => !s.aside);
  const pullRequests: Record<string, Sourced<PullRequestLookup>> = {};
  for (const s of shown) {
    const lookup = all[s.id];
    if (lookup) pullRequests[s.id] = lookup;
  }
  const attention = Object.fromEntries(attentionBySession(shown, (id) => all[id], prefs));
  const broughtIn = Object.fromEntries(broughtInByLead({ sessions: shown, ...shape }, (id) => pullRequests[id], prefs));
  return { pullRequests, attention, prefs, broughtIn };
}

/** The pull-request answer as held while the desk is away: only the sessions the held index holds. */
export function heldPullRequests(answer: PullRequestsAnswer, held: ReadonlySet<string>): PullRequestsAnswer {
  const keep = <T>(record: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(record).filter(([id]) => held.has(id)));
  // A lead's count keeps only the requests of sessions held too, so it never names one the phone cannot open.
  const broughtIn: Record<string, BroughtInRequests> = {};
  for (const [id, rollup] of Object.entries(keep(answer.broughtIn ?? {}))) {
    const requests = rollup.requests.filter((r) => held.has(r.sessionId));
    if (requests.length > 0) broughtIn[id] = { requests, host: requests[0]!.host, needsYou: requests.filter((r) => r.needsYou).length };
  }
  return { ...answer, pullRequests: keep(answer.pullRequests), attention: keep(answer.attention), broughtIn };
}
