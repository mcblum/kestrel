// The open pull or merge requests of the sessions a session brought in (Matt, 2026-11-24: "the top
// session doesn't say 3 PRs"). A workstream's lead, or any session that delegated, rolls them up on the workstream's top row and page and in its hover card. They only show:
// each request still notifies and raises its card on its own session, once (shared/notifications.ts,
// suggestions/request-kind.ts), never on the session that brought it in.
//
// Who counts: the sessions it started, by `delegate` links all the way down (tree.ts `subtreeIds`), and,
// for a workstream's lead, every other session of that workstream. A guest works in its host's worktree
// and shares its request, so each worktree is counted once, by its owner (working-tree.ts); a guest of
// the session itself shares the session's own request and is not counted. The open rollup filters
// out merged and closed requests, which are still available for the header group. What needs the user is the one rule the row
// mark uses (`requestAttention`), and those come first, then the rest worst first by status colour.
//
// Built once for every session per change of the workspace, the pushed lookups or the preferences
// (`broughtInByLead`); views read their session's entry, never compute it per row.
import { pullRequestStatus, type PullRequest, type PullRequestLookup } from '@kestrel/agent-contract/shared/details';
import { hostTerms, type HostKind } from '@kestrel/agent-contract/shared/host-terms';
import { DEFAULT_ATTENTION_PREFS, requestAttention, type AttentionPrefs, type AttentionReason } from '@kestrel/agent-contract/shared/request-attention';
import type { RequestTone } from './row-slot.ts';
import type { Sourced } from '@kestrel/agent-contract/shared/sourced';
import { leadOf } from '@kestrel/agent-contract/shared/workstreams';
import { worktreeOwnerId } from './working-tree.ts';
import { isChildLink, subtreeIds } from '@kestrel/agent-contract/tree';
import type { Link, Session, Workstream } from '@kestrel/agent-contract/model';

export interface BroughtInRequest {
  /** The session whose request it is: the worktree's owner. */
  sessionId: string;
  sessionTitle: string;
  host: HostKind;
  pr: PullRequest;
  /** What it says beside the request: what needs the user, else its status ("Checks running"). */
  label: string;
  tone: RequestTone;
  /** It needs the user (checks failed, conflicts, changes requested), by the row mark's own rule. */
  needsYou: boolean;
  /** Why it needs the user, when it does; empty otherwise. */
  reasons: readonly AttentionReason[];
}

export interface BroughtInRequests {
  /** Needs the user first, then by colour: red, amber, green, grey. Never empty. */
  requests: BroughtInRequest[];
  /** Whose words to use for the count ("PRs" or "MRs"): the first request's host. */
  host: HostKind;
  /** How many of them need the user. */
  needsYou: number;
}

export type BroughtInSession = Pick<Session, 'id'> & Partial<Pick<Session, 'title' | 'hostId'>>;
export interface BroughtInState {
  sessions: readonly BroughtInSession[];
  links: readonly Link[];
  workstreams: readonly Pick<Workstream, 'sessionIds'>[];
}
export type Lookup = Sourced<PullRequestLookup> | undefined | null;

/** Each reason in the status words the request pill uses, so a list stays short: "Checks failed · Merge conflicts". */
const REASON_WORDS: Readonly<Record<AttentionReason, string>> = { 'checks-failed': 'Checks failed', conflicts: 'Merge conflicts', 'changes-requested': 'Changes requested' };

const TONE_RANK: Readonly<Record<RequestTone, number>> = { red: 0, amber: 1, green: 2, purple: 3, muted: 4 };
const isOpen = (pr: PullRequest) => pr.state === 'open' || pr.state === 'draft';

/** The sessions a session brought in: its delegate subtree and, where it leads a workstream, that workstream's other sessions. Itself never. */
export function broughtInIds(sessionId: string, state: Pick<BroughtInState, 'links' | 'workstreams'>): string[] {
  const out = new Set(subtreeIds(sessionId, state.links));
  for (const w of state.workstreams) if (leadOf(w) === sessionId) for (const id of w.sessionIds) out.add(id);
  out.delete(sessionId);
  return [...out];
}

/** Assign each worktree to one in-scope session, preferring the selected session and then the owner. */
export function requestSessionOwners(self: BroughtInSession, ids: readonly string[], byId: ReadonlyMap<string, BroughtInSession>): ReadonlyMap<string, string> {
  const ownOwner = worktreeOwnerId(self);
  const sessionOf = new Map([[ownOwner, self.id]]);
  for (const id of ids) {
    const session = byId.get(id);
    if (!session) continue;
    const owner = worktreeOwnerId(session);
    if (owner !== ownOwner && (!sessionOf.has(owner) || id === owner)) sessionOf.set(owner, id);
  }
  return new Map([...sessionOf].map(([owner, id]) => [id, owner]));
}

/** One worktree owner's requests with their status and attention. */
export function requestsOf(owner: string, title: string, lookup: Lookup, prefs: AttentionPrefs = DEFAULT_ATTENTION_PREFS): BroughtInRequest[] {
  if (!lookup || lookup.state !== 'ready') return [];
  const needs = requestAttention(lookup, prefs);
  return lookup.value.pullRequests.map((pr) => {
    const status = pullRequestStatus(pr);
    const needsYou = needs !== null && needs.number === pr.number;
    const reasons = needsYou ? needs.reasons.map((d) => d.reason) : [];
    return { sessionId: owner, sessionTitle: title, host: lookup.value.host, pr, label: needsYou ? reasons.map((r) => REASON_WORDS[r]).join(' · ') : status.label, tone: needsYou ? 'red' : status.tone, needsYou, reasons };
  });
}

/** One worktree owner's open and draft requests. */
export function openRequestsOf(owner: string, title: string, lookup: Lookup, prefs: AttentionPrefs = DEFAULT_ATTENTION_PREFS): BroughtInRequest[] {
  return requestsOf(owner, title, lookup, prefs).filter(({ pr }) => isOpen(pr));
}

/** Needs the user first, then open work by colour, then finished requests. */
export function compareRequests(a: BroughtInRequest, b: BroughtInRequest): number {
  return Number(b.needsYou) - Number(a.needsYou) || Number(isOpen(b.pr)) - Number(isOpen(a.pr)) || TONE_RANK[a.tone] - TONE_RANK[b.tone];
}

export function rankRequests(requests: readonly BroughtInRequest[]): BroughtInRequest[] {
  return [...requests].sort(compareRequests);
}

/** One session's roll-up; null when nothing it brought in has an open request. Pure. */
export function broughtInRequests(sessionId: string, state: BroughtInState, lookupOf: (sessionId: string) => Lookup, prefs: AttentionPrefs = DEFAULT_ATTENTION_PREFS, byId: ReadonlyMap<string, BroughtInSession> = new Map(state.sessions.map((s) => [s.id, s]))): BroughtInRequests | null {
  const owners = requestSessionOwners(byId.get(sessionId) ?? { id: sessionId }, broughtInIds(sessionId, state), byId);
  const requests = [...owners].flatMap(([id, owner]) => id === sessionId ? [] : openRequestsOf(owner, byId.get(owner)?.title ?? byId.get(id)?.title ?? '', lookupOf(owner), prefs));
  if (requests.length === 0) return null;
  // Stable: within one rank, the order the sessions were brought in.
  const ranked = rankRequests(requests);
  return { requests: ranked, host: ranked[0]!.host, needsYou: ranked.filter((r) => r.needsYou).length };
}

/** Which sessions brought others in: those with a delegate child, and every workstream's lead. */
function bringers(state: Pick<BroughtInState, 'links' | 'workstreams'>): Set<string> {
  const out = new Set<string>();
  for (const l of state.links) if (isChildLink(l)) out.add(l.parentId);
  for (const w of state.workstreams) {
    const lead = leadOf(w);
    if (lead !== null && w.sessionIds.length > 1) out.add(lead);
  }
  return out;
}

/** Every session's roll-up, by session id; only those with one are in it. Pure. */
export function broughtInByLead(state: BroughtInState, lookupOf: (sessionId: string) => Lookup, prefs: AttentionPrefs = DEFAULT_ATTENTION_PREFS): ReadonlyMap<string, BroughtInRequests> {
  const byId = new Map(state.sessions.map((s) => [s.id, s]));
  const out = new Map<string, BroughtInRequests>();
  for (const id of bringers(state)) {
    if (!byId.has(id)) continue;
    const found = broughtInRequests(id, state, lookupOf, prefs, byId);
    if (found) out.set(id, found);
  }
  return out;
}

/** "3 pull requests from the sessions it brought in, 1 needs you": the count's tooltip and accessible name. */
export function broughtInDescription(rollup: BroughtInRequests): string {
  const terms = hostTerms(rollup.host);
  const n = rollup.requests.length;
  const what = `${n} open ${n === 1 ? terms.long : terms.plural} from the sessions it brought in`;
  return rollup.needsYou > 0 ? `${what}, ${rollup.needsYou} ${rollup.needsYou === 1 ? 'needs' : 'need'} you` : what;
}

/** "3 pull requests in this workstream's sessions, 1 needs you": the sidebar mark's tooltip and accessible name, where it shows only the icon and the number. */
export function workstreamRequestsDescription(rollup: BroughtInRequests): string {
  const terms = hostTerms(rollup.host);
  const n = rollup.requests.length;
  const what = `${n} open ${n === 1 ? terms.long : terms.plural} in this workstream’s sessions`;
  return rollup.needsYou > 0 ? `${what}, ${rollup.needsYou} ${rollup.needsYou === 1 ? 'needs' : 'need'} you` : what;
}
