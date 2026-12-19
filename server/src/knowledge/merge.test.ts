// Waiting for a proposal's request to be ready and merging it, against a stand-in host and clock.
import { describe, expect, it } from 'vitest';
import type { MergeOffer } from '../pull-requests/merge.ts';
import type { PullRequest } from '@kestrel/agent-contract/shared/details';
import { mergeWhenReady, requestNumber, type MergeSteps } from './merge.ts';

const pr = (over: Partial<PullRequest>): PullRequest => ({ number: 7, title: 'knowledge: x', state: 'open', checks: 'none', review: 'none', url: 'https://example.test/pull/7', headSha: 'a'.repeat(40), baseBranch: 'main', ...over }) as PullRequest;
const METHODS = [{ id: 'squash', label: 'Squash and merge' }];

/** A host that answers each read with the next request in `answers` (the last repeats), on a clock that sleeping moves. */
function host(answers: PullRequest[], methods = METHODS) {
  let now = 0;
  let reads = 0;
  const merges: string[] = [];
  const steps: MergeSteps = {
    read: async (): Promise<MergeOffer> => ({ pr: answers[Math.min(reads++, answers.length - 1)]!, methods }),
    merge: async (offer, method) => void merges.push(`${offer.pr.headSha} ${method}`),
    now: () => now,
    sleep: async (ms) => void (now += ms),
  };
  return { steps, merges, reads: () => reads, now: () => now };
}

describe('merging a proposal once the host says it is ready', () => {
  it('waits while checks run and mergeability is not known, then merges with the first allowed method', async () => {
    const h = host([pr({ readiness: 'unknown' }), pr({ checks: 'running' }), pr({ checks: 'passing', readiness: 'ready' })]);
    await mergeWhenReady(h.steps, 60_000, 10_000);
    expect(h.merges).toEqual([`${'a'.repeat(40)} squash`]);
    expect(h.reads()).toBe(3);
  });
  it('is done when someone else merged it meanwhile', async () => {
    const h = host([pr({ state: 'merged' })]);
    await mergeWhenReady(h.steps);
    expect(h.merges).toEqual([]);
  });
  it('leaves it open at once, with the host’s word, when it needs a person', async () => {
    const h = host([pr({ readiness: 'blocked', review: 'review-required' })]);
    await expect(mergeWhenReady(h.steps)).rejects.toThrow('the host says “Review required”. It is open there.');
    const failed = host([pr({ checks: 'failing' })]);
    await expect(mergeWhenReady(failed.steps)).rejects.toThrow(/Checks failed/);
    expect([...h.merges, ...failed.merges]).toEqual([]);
  });
  it('stops waiting at the time limit, and never sleeps past it', async () => {
    const h = host([pr({ checks: 'running' })]);
    await expect(mergeWhenReady(h.steps, 25_000, 10_000)).rejects.toThrow(/had not said it was ready after 0 minutes/);
    expect(h.now()).toBe(25_000);
    expect(h.merges).toEqual([]);
  });
  it('refuses when the host allows no merge method', async () => {
    const h = host([pr({ readiness: 'ready' })], []);
    await expect(mergeWhenReady(h.steps)).rejects.toThrow(/allows no merge method/);
  });
  it('reads the request’s number from GitHub and GitLab addresses', () => {
    expect(requestNumber('https://github.com/acme/knowledge/pull/12')).toBe(12);
    expect(requestNumber('https://gitlab.example.test/acme/knowledge/-/merge_requests/34')).toBe(34);
    expect(requestNumber('https://example.test/acme/knowledge/pull/knowledge/x')).toBeNull();
  });
});
