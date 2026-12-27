// Waiting for a proposal's request to be ready and merging it, against a stand-in host and clock.
import { describe, expect, it } from 'vitest';
import type { MergeOffer } from '../pull-requests/merge.ts';
import type { PullRequest } from '@kestrel/agent-contract/core';
import { MergedOtherwise, mergeWhenReady as mergeApproved, requestNumber, type MergeSteps } from './merge.ts';

const pr = (over: Partial<PullRequest>): PullRequest => ({ number: 7, title: 'knowledge: x', state: 'open', checks: 'none', review: 'none', url: 'https://example.test/pull/7', headSha: 'a'.repeat(40), baseBranch: 'main', ...over }) as PullRequest;
const APPROVED = { commit: 'a'.repeat(40), base: 'main' };
const mergeWhenReady = (steps: MergeSteps, waitMs?: number, pollMs?: number) => mergeApproved(steps, APPROVED, waitMs, pollMs);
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
  it('never merges another commit or into another branch than the user approved, even one that changes while it waits', async () => {
    for (const over of [{ headSha: 'b'.repeat(40) }, { baseBranch: 'other' }]) {
      const h = host([pr({ checks: 'running' }), pr({ checks: 'passing', readiness: 'ready', ...over })]);
      await expect(mergeWhenReady(h.steps)).rejects.toThrow(/no longer what you approved/);
      expect(h.merges).toEqual([]);
    }
  });
  it('does not say it was added when someone merged it changed, or when what was merged cannot be read', async () => {
    for (const over of [{ headSha: 'b'.repeat(40) }, { baseBranch: 'other' }, { headSha: undefined }]) {
      const h = host([pr({ checks: 'running' }), pr({ state: 'merged', ...over })]);
      await expect(mergeWhenReady(h.steps)).rejects.toThrow(MergedOtherwise);
    }
  });
  it('reads the request again when the merge fails: merged meanwhile is told by what was merged, else the reason stands', async () => {
    const ready = pr({ checks: 'passing', readiness: 'ready' });
    const refusing = (after: PullRequest) => ({ ...host([ready, after]).steps, merge: async () => { throw new Error('the host said no'); } });
    await expect(mergeWhenReady(refusing(pr({ state: 'merged' })))).resolves.toBeUndefined();
    await expect(mergeWhenReady(refusing(pr({ state: 'merged', headSha: 'b'.repeat(40) })))).rejects.toThrow(MergedOtherwise);
    await expect(mergeWhenReady(refusing(ready))).rejects.toThrow('the host said no');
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
