import type { PullRequest, PullRequestLookup } from '@kestrel/agent-contract/shared/details';
import type { HostKind } from '@kestrel/agent-contract/shared/host-terms';
import type { SessionView } from '@kestrel/agent-contract/model';
import { broughtInIds, compareRequests, rankRequests, requestsOf, requestSessionOwners, type BroughtInRequest, type BroughtInState } from '@kestrel/server/brought-in-requests';
import type { AttentionPrefs } from '@kestrel/agent-contract/shared/request-attention';
import type { Sourced } from '@kestrel/agent-contract/shared/sourced';
import { buildTree } from '@kestrel/agent-contract/tree';

export interface SessionRequestNode {
  sessionId: string;
  ownerId?: string;
  title: string;
  host?: HostKind;
  requests: PullRequest[];
  children: SessionRequestNode[];
}

export function sessionRequestTree(
  selected: Pick<SessionView, 'id' | 'title' | 'hostId'>,
  links: BroughtInState['links'],
  sessions: ReadonlyMap<string, Pick<SessionView, 'id' | 'title' | 'hostId'>>,
  lookups: ReadonlyMap<string, Sourced<PullRequestLookup>>,
  workstreams: BroughtInState['workstreams'] = [],
  prefs?: AttentionPrefs,
): SessionRequestNode {
  const ids = broughtInIds(selected.id, { links, workstreams });
  const owners = requestSessionOwners(selected, ids, sessions);
  const forest = buildTree([selected.id, ...ids], links.filter((link) => link.childId !== selected.id));

  const collect = (sessionId: string, children: typeof forest): { node: SessionRequestNode; best?: BroughtInRequest } => {
    const ownerId = owners.get(sessionId);
    const title = sessionId === selected.id ? selected.title : sessions.get(sessionId)?.title ?? sessionId;
    const requests = ownerId ? rankRequests(requestsOf(ownerId, title, lookups.get(ownerId), prefs)) : [];
    const rankedChildren = children
      .map((child) => collect(child.sessionId, child.children))
      .filter((child): child is typeof child & { best: BroughtInRequest } => child.best !== undefined)
      .sort((a, b) => compareRequests(a.best, b.best));
    const best = rankRequests([...requests.slice(0, 1), ...rankedChildren.slice(0, 1).map((child) => child.best)])[0];
    const node: SessionRequestNode = {
      sessionId,
      title,
      ...(ownerId ? { ownerId } : {}),
      ...(requests[0] ? { host: requests[0].host } : {}),
      requests: requests.map(({ pr }) => pr),
      children: rankedChildren.map((child) => child.node),
    };
    return best ? { node, best } : { node };
  };

  // Independent workstream branches appear under the lead, retaining their own delegate links.
  const [root, ...otherRoots] = forest;
  return collect(selected.id, [...(root?.children ?? []), ...otherRoots]).node;
}
