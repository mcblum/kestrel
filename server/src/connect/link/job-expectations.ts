import { createHash } from 'node:crypto';
import type { JobClaims } from '../../jobs/scheduler.ts';
import { holdsKey } from '../../shared/project-material-record.ts';
import { jobNotice, type JobNoticeCause } from '../../shared/job-notices.ts';
import { catchUpWindow } from '../../shared/job-schedule.ts';
import { sealRecord, tagOf } from '../account-key.ts';
import type { ServiceCall } from './held-api.ts';
import { BODY_MAX, TITLE_MAX, type PushPayload } from './push.ts';
import { ServiceRefusal } from './service.ts';

export interface JobVerdict {
  id: string;
  holder: string | null;
  previousHolder: string | null;
  state: 'open' | 'held' | 'ok' | 'failed' | 'expired';
  opens: string | null;
  claimBy: string | null;
  generation: number;
  previousState?: 'failed' | 'expired';
}

interface Link {
  call: ServiceCall;
  key: { idKey: Buffer; adk: Buffer; generation: number };
  device: string;
  name: string;
}

export const expectationId = (key: Buffer, job: string, occurrence: string) => tagOf(key, `job|${job}|${occurrence}`);
export const noticeId = (id: string, cause: JobNoticeCause, holder: string) =>
  createHash('sha256').update(`job|${id}|${cause}|${holder}`).digest().subarray(0, 16).toString('base64url');

export class JobExpectations implements JobClaims {
  constructor(readonly link: () => Link | null, private readonly now: () => number) {}

  private notice(link: Link, id: string, name: string, cause: JobNoticeCause, summary = '') {
    const push = noticeId(id, cause, cause === 'unclaimed' ? '' : link.device);
    const payload: PushPayload = {
      v: 1, id: push, kind: 'job', title: name.slice(0, TITLE_MAX),
      body: jobNotice(name.slice(0, TITLE_MAX), cause, link.name, holdsKey(summary) ? '' : summary.slice(0, BODY_MAX)).slice(0, BODY_MAX),
      at: this.now(), desk: { id: link.device, name: link.name }, sessionId: null, requestKey: null, ticketKey: null, card: null,
    };
    return sealRecord(link.key.adk, 'push', push, link.key.generation, payload);
  }

  async claim(occ: Parameters<JobClaims['claim']>[0], job: Parameters<JobClaims['claim']>[1]) {
    const link = this.link();
    if (!link) return 'unreachable' as const;
    const id = expectationId(link.key.idKey, job.id, occ.id);
    try {
      await link.call('PUT', `/expectations/${id}`, {
        limit: Math.min(86_400, job.def.timeoutMinutes * 60 + 15), retry: !occ.id.startsWith('t-') && job.def.retryElsewhere === true,
        generation: link.key.generation, notices: { expired: this.notice(link, id, job.def.name, 'expired') },
      });
      return 'yours' as const;
    } catch (error) {
      if (error instanceof ServiceRefusal) {
        if (['held', 'not-open', 'expectations-limit', 'key-changed'].includes(error.code)) return 'held' as const;
        if (['done', 'already-held', 'claim-window-ended'].includes(error.code)) return 'done' as const;
        if (error.status === 409) return 'held' as const;
      }
      return 'unreachable' as const;
    }
  }

  async report(...[occ, outcome, summary, job]: Parameters<JobClaims['report']>) {
    const link = this.link();
    if (!link || outcome === 'missed' || outcome === 'timed-out') return;
    const id = expectationId(link.key.idKey, job.id, occ.id);
    await link.call('POST', `/expectations/${id}/report`, outcome === 'ok' || outcome === 'skipped' ? { outcome: 'ok' } : {
      outcome: 'failed', retry: !occ.id.startsWith('t-') && (outcome === 'preflight' || job.def.retryElsewhere === true),
      notice: this.notice(link, id, job.def.name, 'failed', summary),
    }).catch(() => {});
  }

  async announceNext(...[occ, job]: Parameters<JobClaims['announceNext']>) {
    const link = this.link();
    if (!link) return false;
    const id = expectationId(link.key.idKey, job.id, occ.id);
    try {
      await link.call('PUT', `/expectations/${id}`, {
        opens: new Date(occ.at).toISOString(), claimBy: new Date(occ.at + catchUpWindow(job.schedule, occ.at)).toISOString(),
        generation: link.key.generation, notices: { unclaimed: this.notice(link, id, job.def.name, 'unclaimed') },
      });
      return true;
    } catch {
      return false;
    }
  }

  async withdraw(...[occ, job]: Parameters<JobClaims['withdraw']>) {
    const link = this.link();
    if (!link) return false;
    try {
      await link.call('DELETE', `/expectations/${expectationId(link.key.idKey, job.id, occ.id)}`);
      return true;
    } catch (error) {
      return error instanceof ServiceRefusal && [404, 409].includes(error.status);
    }
  }
}

export class JobVerdicts {
  private cursor: number | null = null;
  private lastRead = 0;
  private device: string | null = null;
  private key: Buffer | null = null;
  private readonly records = new Map<string, JobVerdict>();

  constructor(private readonly claims: JobExpectations, private readonly now: () => number = Date.now) {}

  private nowAway() { return this.now() - this.lastRead >= 30 * 86_400_000; }

  get(job: string, occurrence: string) {
    return this.key ? this.records.get(expectationId(this.key, job, occurrence)) : undefined;
  }

  private take(row: JobVerdict) {
    const { id, holder, previousHolder, state, opens, claimBy, generation } = row;
    const before = this.records.get(id);
    const previousState = before?.holder === previousHolder && (before.state === 'failed' || before.state === 'expired')
      ? before.state : before?.previousHolder === previousHolder ? before?.previousState : undefined;
    this.records.set(id, { id, holder, previousHolder, state, opens, claimBy, generation, previousState });
  }

  async read(): Promise<void> {
    const link = this.claims.link();
    if (!link) return;
    if (this.device !== link.device || !this.key?.equals(link.key.idKey)) {
      this.records.clear();
      this.cursor = null;
      this.device = link.device;
      this.key = link.key.idKey;
    }
    if (this.cursor === null || this.nowAway()) {
      const snapshot = await link.call('GET', '/expectations') as { expectations: JobVerdict[]; next: number };
      this.records.clear();
      this.lastRead = this.now();
      for (const row of snapshot.expectations) this.take(row);
      this.cursor = snapshot.next;
      return;
    }
    for (;;) {
      const page = await link.call('GET', `/expectations/changes?since=${this.cursor}`) as {
        changes: { id: string; expectation: JobVerdict | null }[]; next: number; more: boolean;
      };
      for (const change of page.changes) {
        if (change.expectation) this.take(change.expectation);
        else this.records.delete(change.id);
      }
      if (!page.more || page.next <= this.cursor) {
        this.cursor = page.next;
        this.lastRead = this.now();
        return;
      }
      this.cursor = page.next;
    }
  }
}
