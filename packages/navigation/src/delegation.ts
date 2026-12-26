// Who started whom, by the recorded delegate links only: what the Overview and the feed gather a piece of work by.
import type { Link } from '@kestrel/agent-contract/core';

export type DelegateLink = Pick<Link, 'parentId' | 'childId' | 'kind'>;

/** The session each delegated session was started by, by the child's id. */
export const delegateParents = (links: readonly DelegateLink[]): ReadonlyMap<string, string> =>
  new Map(links.filter((l) => l.kind === 'delegate').map((l) => [l.childId, l.parentId]));

/** The sessions above one, nearest first. Links that lead back to a session already passed end there. */
export function ancestorsOf(id: string, parents: ReadonlyMap<string, string>): string[] {
  const walked = new Set([id]);
  for (let up = parents.get(id); up !== undefined && !walked.has(up); up = parents.get(up)) walked.add(up);
  return [...walked].slice(1);
}
