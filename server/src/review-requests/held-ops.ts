// A review started on this computer by another device of the account, in the funnel (@kestrel/held): `reviews.start` is
// asked of the computer that takes the review (`by: AT`). Two ways in, one start: a phone's or desk's Start review on a
// request in this computer's own list (`key`), and a session elsewhere asked to review a pull request in a project only
// this computer holds (`start_review`, by its link). Both under this computer's switch for starts from other devices,
// never in Bypass, never in a project kept off Kestrel Connect.
import type { Project, Session } from '@kestrel/agent-contract/model';
import { Refused } from '@kestrel/agent-contract/refused';
import type { ConnectOpArgs } from '@kestrel/agent-contract/shared/connect-ops';
import type { ReviewRequest } from '@kestrel/agent-contract/shared/review-requests';
import type { HeldFunnel } from '@kestrel/held';
import { NOT_A_REQUEST, noProjectFor, parseRequestRef, requestHome, type RequestHome } from './convert.ts';
import { startRequestedReview } from './start-requested.ts';
import type { StartReviewOptions } from './start.ts';
import type { ReviewRequestStore } from './store.ts';

export interface ReviewStartDeps {
  /** Throws when this computer takes no starts from other devices now; else the sessions it has before the start. */
  mayStart(): Promise<Set<string>>;
  /** This computer's review list; null where review requests are not available. */
  store(): ReviewRequestStore | null;
  projects(): Promise<readonly Project[]>;
  projectKeptOff(projectId: string | null): boolean;
  originOf(path: string): Promise<string | null>;
  requestToReview(home: RequestHome, number: number, url: string | undefined): Promise<ReviewRequest>;
  startReview(request: ReviewRequest, opts: StartReviewOptions): Promise<Session>;
}

/** What a start answers: the review session, and whether this start made it (false: it was already under way). */
export interface ReviewStartAnswer {
  sessionId: string;
  started: boolean;
}

export function registerReviewStartOps(held: HeldFunnel, deps: () => ReviewStartDeps | null): void {
  held.handle('reviews.start', async (args, from) => {
    const d = deps();
    if (!d) throw new Refused('Kestrel Connect is not running on this computer, so it takes no reviews from another device.');
    if (!from) throw new Refused('A review on this computer is started with its own Start review button; this one names another computer.');
    return startAsked(d, args);
  });
}

/** The start itself, `key` or `pullRequest`. Exported for its tests. */
export async function startAsked(d: ReviewStartDeps, args: ConnectOpArgs['reviews.start']): Promise<ReviewStartAnswer> {
  const before = await d.mayStart();
  const opts: StartReviewOptions = { remote: true, autoPermissions: args.autoPermissions };
  const start = (request: ReviewRequest): Promise<Session> => {
    if (d.projectKeptOff(request.projectId)) throw new Refused('That project is kept off Kestrel Connect.');
    return d.startReview(request, opts);
  };
  const session = args.key ? await startRequestedReview(storeOf(d), (request) => start(request), args.key, opts) : await start(await requestOf(d, args.pullRequest ?? ''));
  return { sessionId: session.id, started: !before.has(session.id) };
}

function storeOf(d: ReviewStartDeps): ReviewRequestStore {
  const store = d.store();
  if (!store) throw new Refused('Review requests are not available on this computer.');
  return store;
}

/** A request named by its link, in a project of this computer, as the host has it now. A bare number names no project here. */
async function requestOf(d: ReviewStartDeps, link: string): Promise<ReviewRequest> {
  const ref = parseRequestRef(link);
  if (!ref?.repository) throw new Refused(NOT_A_REQUEST);
  const home = await requestHome(ref, await d.projects(), null, d.originOf);
  if (!home) throw new Refused(noProjectFor(`${ref.repository} #${ref.number}`));
  return d.requestToReview(home, ref.number, ref.url);
}
