// A session's family, for the chip in its header's second line (Matt, 2026-11-24): the sessions
// working on the same thing, and what their requests say, in words that read without colour.
//
// Two kinds:
//   - a workstream of more than one session: the same family, and the same chip, on every session of
//     it. Its lead is the session the work was asked in (`leadOf`).
//   - otherwise a session that delegated: itself and every session under it by `delegate` links
//     (tree.ts `subtreeIds`), shown on that session only. It is the lead.
//
// The chip counts sessions. The separate request pill supplies the header's request total.
import { DEFAULT_HOST, type HostKind } from '@kestrel/agent-contract/shared/host-terms';
import { DEFAULT_ATTENTION_PREFS, type AttentionPrefs } from '@kestrel/agent-contract/shared/request-attention';
import { broughtInIds, openRequestsOf, rankRequests, requestSessionOwners, type BroughtInRequest, type BroughtInSession, type Lookup } from './brought-in-requests.ts';
import { leadOf, workstreamOf, workstreamRows } from '@kestrel/agent-contract/shared/workstreams';
import { statusOf } from '@kestrel/agent-contract/shared/status';
import type { Link, Session, Workstream } from '@kestrel/agent-contract/model';

export type FamilySession = BroughtInSession & Pick<Session, 'id' | 'title' | 'state' | 'note' | 'updatedAt' | 'lastActivityAt'>;
export interface FamilyState<S extends FamilySession = FamilySession> {
  sessions: readonly S[];
  links: readonly Link[];
  workstreams: readonly Pick<Workstream, 'id' | 'name' | 'sessionIds'>[];
}

export interface FamilyMember<S> {
  session: S;
  /** The lead is the one row not indented. */
  isLead: boolean;
  /** Its worktree’s highest-ranked open request, shown once per family. */
  request: BroughtInRequest | null;
}

export interface Family<S> {
  /** The workstream it is, or null for a session's own delegates. */
  workstream: { id: string; name: string } | null;
  leadId: string;
  /** The lead, then the rest, needs-you first. */
  members: FamilyMember<S>[];
  /** Whose words to use when a row has no request of its own. */
  host: HostKind;
}

/** The chip's session count, alongside the workstream name or on its own. */
export function familyCountText(family: Pick<Family<unknown>, 'workstream' | 'members'>): string {
  const count = family.members.length - (family.workstream ? 0 : 1);
  return `${count} ${count === 1 ? 'session' : 'sessions'}${family.workstream ? '' : ' it started'}`;
}

/** The chip's full words, for its tooltip and accessible name. */
export function familyDescription(family: Pick<Family<unknown>, 'workstream' | 'members'>): string {
  const count = familyCountText(family);
  return family.workstream ? `Workstream ${family.workstream.name} · ${count}` : count;
}

/** Which sessions are the family of `sessionId`, and who leads; null when it has none. */
function familyIds(sessionId: string, state: Pick<FamilyState, 'links' | 'workstreams'>): { workstream: Family<unknown>['workstream']; leadId: string; ids: string[] } | null {
  const w = workstreamOf(state.workstreams, sessionId);
  const lead = w ? leadOf(w) : null;
  if (w && lead !== null && w.sessionIds.length > 1) return { workstream: { id: w.id, name: w.name }, leadId: lead, ids: [lead, ...broughtInIds(lead, state)] };
  const under = broughtInIds(sessionId, state);
  return under.length > 0 ? { workstream: null, leadId: sessionId, ids: [sessionId, ...under] } : null;
}

/** The family of a session: its workstream, or itself and the sessions it delegated to. Null when it has neither. Pure. */
export function familyOf<S extends FamilySession>(sessionId: string, state: FamilyState<S>, lookupOf: (sessionId: string) => Lookup, prefs: AttentionPrefs = DEFAULT_ATTENTION_PREFS): Family<S> | null {
  const found = familyIds(sessionId, state);
  if (!found) return null;
  const byId = new Map(state.sessions.map((s) => [s.id, s]));
  const owners = requestSessionOwners(byId.get(found.leadId) ?? { id: found.leadId }, found.ids.filter((id) => id !== found.leadId), byId);
  const ownRequest = (s: S): BroughtInRequest | null => {
    const owner = owners.get(s.id);
    return owner ? rankRequests(openRequestsOf(owner, s.title, lookupOf(owner), prefs))[0] ?? null : null;
  };
  // The tree's own order (urgent subtrees first), flattened to one level under the lead.
  const rows = workstreamRows({ sessionIds: [found.leadId, ...found.ids.filter((id) => id !== found.leadId)] }, state.links as Link[], found.ids.flatMap((id) => byId.get(id) ?? []));
  const members = rows.map(({ session }) => ({ session, isLead: session.id === found.leadId, request: ownRequest(session) }));
  const needsYou = (m: FamilyMember<S>) => m.request?.needsYou === true || statusOf(m.session) === 'needs-you' || statusOf(m.session) === 'failed';
  const lead = members.filter((m) => m.isLead);
  const rest = members.filter((m) => !m.isLead);
  const ordered = [...lead, ...rest.filter(needsYou), ...rest.filter((m) => !needsYou(m))];
  return { workstream: found.workstream, leadId: found.leadId, members: ordered, host: ordered.find((m) => m.request)?.request?.host ?? DEFAULT_HOST };
}
