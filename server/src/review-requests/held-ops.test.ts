// A review another device asks of this computer (`reviews.start`, review-requests/held-ops.ts), through a real funnel:
// a request in this computer's own list by its key (a phone's Start review), or a pull request a session elsewhere was
// asked to review by its link (start_review), each started here under the same checks.
import { describe, expect, it, vi } from 'vitest';
import type { Project, Session } from '@kestrel/agent-contract/model';
import { Refused } from '@kestrel/agent-contract/refused';
import type { ReviewRequest } from '@kestrel/agent-contract/shared/review-requests';
import { ready } from '@kestrel/agent-contract/shared/sourced';
import { HeldFunnel } from '@kestrel/held';
import { registerReviewStartOps, type ReviewStartDeps } from './held-ops.ts';
import { ReviewRequestStore } from './store.ts';
import type { RequestHome } from './convert.ts';

const SHOP: Project = { id: 'p1', name: 'Shop', folders: [{ id: 'f1', path: '/work/shop', isGit: true }] };
const request = (n: number, projectId: string | null = 'p1'): ReviewRequest => ({ host: 'github', hostName: 'github.com', repository: 'acme/shop', number: n, title: `Change ${n}`, author: 'sam', url: `https://github.com/acme/shop/pull/${n}`, updatedAt: n, key: `github.com/acme/shop#${n}`, projectId });

function world(opts: { allowed?: boolean; keptOff?: string } = {}) {
  const store = new ReviewRequestStore();
  const existing = new Set<string>(['review-1']);
  const deps = {
    mayStart: vi.fn(async () => {
      if (opts.allowed === false) throw new Refused('This computer takes no starts from other devices.');
      return new Set(existing);
    }),
    store: () => store,
    projects: async () => [SHOP],
    projectKeptOff: (id: string | null) => id === opts.keptOff,
    originOf: async (path: string) => (path === '/work/shop' ? 'git@github.com:acme/shop.git' : null),
    requestToReview: vi.fn(async (home: RequestHome, number: number) => request(number, home.project.id)),
    startReview: vi.fn(async (r: ReviewRequest) => ({ id: r.number === 1 ? 'review-1' : `review-${r.number}` }) as Session),
  } satisfies ReviewStartDeps;
  const held = new HeldFunnel({ port: () => null });
  let connected = true;
  registerReviewStartOps(held, () => (connected ? deps : null));
  return { held, deps, store, off: () => (connected = false) };
}

describe('a review another device asks of this computer', () => {
  it('starts a pull request named by its link in a project here, as asked from elsewhere, never in Bypass', async () => {
    const w = world();
    expect(await w.held.receive('reviews.start', { pullRequest: 'https://github.com/acme/shop/pull/7', autoPermissions: true }, 'laptop')).toEqual({ sessionId: 'review-7', started: true });
    expect(w.deps.requestToReview).toHaveBeenCalledWith(expect.objectContaining({ project: SHOP, repository: 'acme/shop' }), 7, 'https://github.com/acme/shop/pull/7');
    expect(w.deps.startReview).toHaveBeenCalledWith(expect.objectContaining({ number: 7 }), { remote: true, autoPermissions: true });
  });

  it('starts a request of its own list by its key, and says when its review was already under way', async () => {
    const w = world();
    w.store.set('github.com', ready([request(1)]));
    expect(await w.held.receive('reviews.start', { key: request(1).key }, 'phone')).toEqual({ sessionId: 'review-1', started: false });
  });

  it('refuses a repository in no project here, a project kept off Connect, starts switched off, and a start from no device', async () => {
    await expect(world().held.receive('reviews.start', { pullRequest: 'https://github.com/acme/other/pull/2' }, 'laptop')).rejects.toThrow(/acme\/other #2 is not in a project registered in Kestrel/);
    await expect(world({ keptOff: 'p1' }).held.receive('reviews.start', { pullRequest: 'https://github.com/acme/shop/pull/2' }, 'laptop')).rejects.toThrow('That project is kept off Kestrel Connect.');
    const off = world({ allowed: false });
    await expect(off.held.receive('reviews.start', { pullRequest: 'https://github.com/acme/shop/pull/2' }, 'laptop')).rejects.toThrow('takes no starts');
    expect(off.deps.startReview).not.toHaveBeenCalled();
    await expect(world().held.receive('reviews.start', { key: request(1).key })).rejects.toThrow(/its own Start review button/);
    const down = world();
    down.off();
    await expect(down.held.receive('reviews.start', { key: request(1).key }, 'phone')).rejects.toThrow(/Kestrel Connect is not running/);
  });
});
