import { createHash } from 'node:crypto';
import type { JobClaims } from '../../jobs/scheduler.ts';
import type { ClaimAnswer } from '../../shared/job-step.ts';
import { holdsKey } from '@kestrel/agent-contract/shared/project-material-record';
import { jobNotice, type JobNoticeCause } from '../../shared/job-notices.ts';
import { catchUpWindow } from '@kestrel/agent-contract/shared/job-schedule';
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
  /**
   * On a finished `ok` verdict: whether the run's own check skipped it (true) or it did its work (false), as its holder
   * reported. Unknown when the service answers null or leaves it out (a service or computer from before it): kept
   * absent here and never read as either.
   */
  skipped?: boolean;
}

interface Link {
  call: ServiceCall;
  key: { idKey: Buffer; adk: Buffer; generation: number };
  device: string;
  name: string;
}

export const expectationId = (key: Buffer, job: string, occurrence: string) => tagOf(key, `job|${job}|${occurrence}`);
/** An arrival's expectation: opaque to the service, the same on every computer of the account. */
export const arrivalExpectationId = (key: Buffer, workflow: string, arrival: string) => tagOf(key, `factory|${workflow}|${arrival}`);
export const noticeId = (id: string, cause: JobNoticeCause, holder: string) =>
  createHash('sha256').update(`job|${id}|${cause}|${holder}`).digest().subarray(0, 16).toString('base64url');

/**
 * A result the service did not take. Said in the log, never thrown: the run's own record keeps its result, and the
 * service's verdict then expires with the run's limit.
 */
function unreported(name: string, error: unknown): void {
  const why = error instanceof Error ? error.message : String(error);
  console.error(`[kestrel] Kestrel Connect did not take the result of "${name}": ${why}`);
}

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
    return this.take(link, id, job.def.name, Math.min(86_400, job.def.timeoutMinutes * 60 + 15), !occ.id.startsWith('t-') && job.def.retryElsewhere === true);
  }

  /**
   * Something that arrived for a workflow's input (workflows/inputs/intake.ts), claimed as a job's run is: one computer
   * starts its run; when it does not report within `limitSeconds`, or reports a failure, the next may take it over,
   * and the user is told by the service. `name` is what the notice calls it.
   */
  async claimArrival(workflow: string, key: string, name: string, limitSeconds: number, quiet = false): Promise<ClaimAnswer> {
    const link = this.link();
    if (!link) return 'unreachable';
    return this.take(link, arrivalExpectationId(link.key.idKey, workflow, key), name, limitSeconds, true, quiet);
  }

  /**
   * An arrival announced on first sight, as a job's next run is (`announceNext`): open now, to be claimed by `claimBy`,
   * with the notice the service sends when nobody did. Every computer that sees it may announce it; one already announced
   * or claimed is refused by the service and left as it is. True when the service has it.
   */
  async announceArrival(workflow: string, key: string, name: string, claimBy: number): Promise<boolean> {
    const link = this.link();
    if (!link) return false;
    const id = arrivalExpectationId(link.key.idKey, workflow, key);
    try {
      await link.call('PUT', `/expectations/${id}`, {
        opens: new Date(this.now()).toISOString(), claimBy: new Date(claimBy).toISOString(),
        generation: link.key.generation, notices: { unclaimed: this.notice(link, id, name, 'unclaimed') },
      });
      return true;
    } catch {
      return false;
    }
  }

  async reportArrival(workflow: string, key: string, name: string, outcome: 'ok' | 'failed', summary: string, quiet = false): Promise<void> {
    const link = this.link();
    if (!link) return;
    const id = arrivalExpectationId(link.key.idKey, workflow, key);
    await link.call('POST', `/expectations/${id}/report`, outcome === 'ok' ? { outcome: 'ok' }
      : { outcome: 'failed', retry: true, ...(quiet ? {} : { generation: link.key.generation, notice: this.notice(link, id, name, 'failed', summary) }) })
      .catch((error: unknown) => unreported(name, error));
  }

  /** The one claim: an atomic PUT on the service, its refusals read as a job's are. */
  private async take(link: Link, id: string, name: string, limit: number, retry: boolean, quiet = false): Promise<ClaimAnswer> {
    try {
      await link.call('PUT', `/expectations/${id}`, { limit, retry, generation: link.key.generation, ...(quiet ? {} : { notices: { expired: this.notice(link, id, name, 'expired') } }) });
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
    const path = `/expectations/${id}/report`;
    if (outcome === 'ok' || outcome === 'skipped') {
      // Every finished run says whether it was skipped. A service from before the field refuses it as a bad request:
      // then the plain report, so the run is still settled there (its verdict then carries no detail).
      await link.call('POST', path, { outcome: 'ok', skipped: outcome === 'skipped' }).catch(async (error) => {
        if (error instanceof ServiceRefusal && error.status === 400 && error.code === 'bad-request') await link.call('POST', path, { outcome: 'ok' });
        else throw error;
      }).catch((error: unknown) => unreported(job.def.name, error));
      return;
    }
    await link.call('POST', path, {
      outcome: 'failed', retry: !occ.id.startsWith('t-') && (outcome === 'preflight' || job.def.retryElsewhere === true),
      // The service takes a failure only with the key generation its notice is sealed under; without it the report was
      // refused and the run read as timed out once its limit passed.
      generation: link.key.generation, notice: this.notice(link, id, job.def.name, 'failed', summary),
    }).catch((error: unknown) => unreported(job.def.name, error));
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

  /** The service's verdict on something that arrived for a workflow (`claimArrival`), as last read. */
  getArrival(workflow: string, arrival: string) {
    return this.key ? this.records.get(arrivalExpectationId(this.key, workflow, arrival)) : undefined;
  }

  private take(row: JobVerdict) {
    const { id, holder, previousHolder, state, opens, claimBy, generation } = row;
    const before = this.records.get(id);
    const previousState = before?.holder === previousHolder && (before.state === 'failed' || before.state === 'expired')
      ? before.state : before?.previousHolder === previousHolder ? before?.previousState : undefined;
    // Only a real boolean on a finished ok verdict counts; null, absent or anything else is unknown.
    const skipped = state === 'ok' && typeof (row as { skipped?: unknown }).skipped === 'boolean' ? row.skipped : undefined;
    this.records.set(id, { id, holder, previousHolder, state, opens, claimBy, generation, previousState, ...(skipped === undefined ? {} : { skipped }) });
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
