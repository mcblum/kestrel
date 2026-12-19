// A factory's pull request input (Factories design, sections 7 and 16), read only from what Kestrel already holds: the
// review requests the hosts list for the user by name (review-requests/store.ts), kept current in the background and
// never asked of gh or glab per view. An input takes a request of a repository its factory covers (or the project it is
// pinned to). Settings → Code reviews' own "start reviews on their own" is not duplicated: where a factory's input takes
// a request, the factory wins, and the review starter says so once on the request (`factoryTakes`, review-requests/auto.ts).
//
// A label or a failed base pipeline is not an input: the pull request store holds neither (its one base pipeline is the
// one Autopilot watches after a merge it looks after, and acts on itself), and no host is polled from here for them. A
// definition naming either is refused with the reason (`PULL_REQUEST_NOT_READ`, shared/workflow-input.ts).
import type { ReviewRequestStore } from '../../review-requests/store.ts';
import { repositoryKey } from '@kestrel/agent-contract/shared/knowledge';
import type { ReviewRequest } from '@kestrel/agent-contract/shared/review-requests';
import type { Arrival, InputSwitches } from '@kestrel/agent-contract/shared/workflow-input';
import type { InputRef, InputSource } from './sources.ts';

/** The repository a request is in, by `repositoryKey`. */
export const requestRepository = (r: Pick<ReviewRequest, 'hostName' | 'repository'>): string | null => repositoryKey(`https://${r.hostName}/${r.repository}`);

export function reviewRequestArrival(ref: InputRef, r: ReviewRequest): Arrival {
  return {
    factory: ref.factory.id,
    input: ref.input.id,
    text: [`${r.title}`, r.url, r.requestedBy ? `Review asked for by ${r.requestedBy}.` : '', r.body ? `\n${r.body}` : ''].filter(Boolean).join('\n'),
    data: { request: r.key, number: r.number, repository: r.repository, author: r.author },
    key: `pr|review|${r.key}`,
    from: { kind: 'pull-request', label: `${r.repository} !${r.number}`, repository: requestRepository(r) },
  };
}

/** The inputs that take a request: switched on, review requests, of a factory covering its repository (or pinned to it). */
const takers = (inputs: readonly InputRef[], r: ReviewRequest): InputRef[] => {
  const repo = requestRepository(r);
  if (!repo) return [];
  return inputs.filter((ref) => ref.input.on && ref.input.spec.kind === 'pull-request' && ref.input.spec.on === 'review-request' && (ref.input.pin?.project ? ref.input.pin.project === repo : ref.factory.projects.includes(repo)));
};

/**
 * The factory that takes a review request, when one does (its input is switched on and the request is of a project it
 * covers): the review starter then leaves it to the factory and says so once. Null when none does.
 */
export function factoryTakes(inputs: readonly InputRef[], switches: InputSwitches, r: ReviewRequest): InputRef | null {
  return switches['pull-request'] ? (takers(inputs, r)[0] ?? null) : null;
}

export const factoryTakesWords = (name: string): string => `The factory "${name}" takes this request, so Code reviews does not start a review of it.`;

export function pullRequestInputSource(store: Pick<ReviewRequestStore, 'view' | 'onChange'>): InputSource {
  return {
    kind: 'pull-request',
    async look(inputs) {
      const out: Arrival[] = [];
      for (const r of store.view().requests) for (const ref of takers(inputs, r)) out.push(reviewRequestArrival(ref, r));
      return out;
    },
    onChange: (kick) => store.onChange(() => kick()),
  };
}
