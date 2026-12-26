import { createHash } from 'node:crypto';
import type { JobClaims } from '../../jobs/scheduler.ts';
import type { Announced, ClaimAnswer, ClaimRefused } from '../../shared/job-step.ts';
import { holdsKey } from '@kestrel/agent-contract/projects';
import { jobNotice, type JobNoticeCause } from '../../shared/job-notices.ts';
import { catchUpWindow, startedByHand } from '@kestrel/agent-contract/workflows';
import { sealRecord, tagOf } from '../account-key.ts';
import type { ServiceCall } from './held-api.ts';
import { JoinApi } from './join-api.ts';
import { BODY_MAX, TITLE_MAX, type PushPayload } from './push.ts';
import { ServiceBusy, ServiceRefusal } from './service.ts';
import type { JobVerdict } from '@kestrel/factories';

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

/**
 * How far ahead of the service's clock a computer's may be and still have what it says is open now be open there. Sent as
 * this computer's own moment, an arrival opened only once the service got there: its claim was refused until then, and
 * it was counted among the upcoming runs, past a full allowance of active ones.
 */
const CLOCKS_APART_MS = 60_000;

const REASON_MAX = 300;
/** A run this long without a space is no word of a reason: a token, a key or sealed text the service repeated. */
const OPAQUE = /[\w+/=.-]{40,}/g;

/** Why the service refused, fit for the log and for a person: one line, bounded, with nothing opaque in it. */
function reasonOf(refusal: ServiceRefusal): string {
  if (refusal instanceof ServiceBusy) return 'It is busy. Try again in a moment.';
  return refusal.message.replace(OPAQUE, '…').replace(/\s+/g, ' ').trim().slice(0, REASON_MAX);
}

/** What a scheduled job or an arrival reads a refusal as: no room, or as when the service was not reached. */
function settled(answer: ClaimAnswer | ClaimRefused): ClaimAnswer {
  if (typeof answer === 'string') return answer;
  return answer.noRoom ? 'no-room' : 'unreachable';
}

/**
 * The account is at the service's limit. The same code for one limit of everything open or held and for an allowance of
 * each: what was refused is known from what was asked, so no number is read here.
 */
const noRoom = (error: unknown): boolean => error instanceof ServiceRefusal && error.status === 409 && error.code === 'expectations-limit';

/**
 * The service's word that it has what was announced. Any other refusal (a time limit, the sign-in, a fault) says nothing
 * of it, and one for a `claimBy` that had passed when it got there recorded nothing: it is announced again with a new one.
 */
const answered = (error: unknown): boolean => error instanceof ServiceRefusal && error.status === 409 && !['key-changed', 'claim-window-ended'].includes(error.code);

/** What a claim is for, as the log says it: never a name, which may be a private one. */
type Claimed = 'a scheduled job' | 'an arrival' | 'a followup';

export class JobExpectations implements JobClaims {
  /** The last refusal for room named the full allowance: upcoming runs then take no room from those that are due. */
  private split = false;

  constructor(readonly link: () => Link | null, private readonly now: () => number) {}

  splitRoom(): boolean { return this.split; }

  private noRoom(error: unknown): boolean {
    if (!noRoom(error)) return false;
    this.split = (error as ServiceRefusal).allowance !== undefined;
    return true;
  }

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
    return settled(await this.take(link, id, 'a scheduled job', job.def.name, Math.min(86_400, job.def.timeoutMinutes * 60 + 15), !startedByHand(occ.id) && job.def.retryElsewhere === true));
  }

  /**
   * Something that arrived for a workflow's input (workflows/inputs/intake.ts), claimed as a job's run is: one computer
   * starts its run; when it does not report within `limitSeconds`, or reports a failure, the next may take it over,
   * and the user is told by the service. `name` is what the notice calls it.
   */
  async claimArrival(workflow: string, key: string, name: string, limitSeconds: number, quiet = false): Promise<ClaimAnswer> {
    return settled(await this.askArrival(workflow, key, name, limitSeconds, quiet));
  }

  /** `claimArrival`, with the service's reason when it refused the claim itself. */
  async askArrival(workflow: string, key: string, name: string, limitSeconds: number, quiet = false): Promise<ClaimAnswer | ClaimRefused> {
    const link = this.link();
    if (!link) return 'unreachable';
    return this.take(link, arrivalExpectationId(link.key.idKey, workflow, key), workflow === FOLLOWUP_RUN ? 'a followup' : 'an arrival', name, limitSeconds, true, quiet);
  }

  /**
   * An arrival announced on first sight, as a job's next run is (`announceNext`): open now, to be claimed by `claimBy`,
   * with the notice the service sends when nobody did. Every computer that sees it may announce it; one already announced
   * or claimed is refused by the service and left as it is. True when the service has it; `no-room` at the account's limit;
   * `unreachable` when it said nothing of this arrival.
   */
  async announceArrival(workflow: string, key: string, name: string, claimBy: number): Promise<Announced | 'unreachable'> {
    const link = this.link();
    if (!link) return 'unreachable';
    const id = arrivalExpectationId(link.key.idKey, workflow, key);
    try {
      await link.call('PUT', `/expectations/${id}`, {
        opens: new Date(this.now() - CLOCKS_APART_MS).toISOString(), claimBy: new Date(claimBy).toISOString(),
        generation: link.key.generation, notices: { unclaimed: this.notice(link, id, name, 'unclaimed') },
      });
      return true;
    } catch (error) {
      if (this.noRoom(error)) return 'no-room';
      return answered(error) ? false : 'unreachable';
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

  /** The one claim: an atomic PUT on the service, its refusals read as a job's are. Any other refusal is said in the log. */
  private async take(link: Link, id: string, claimed: Claimed, name: string, limit: number, retry: boolean, quiet = false): Promise<ClaimAnswer | ClaimRefused> {
    try {
      await link.call('PUT', `/expectations/${id}`, { limit, retry, generation: link.key.generation, ...(quiet ? {} : { notices: { expired: this.notice(link, id, name, 'expired') } }) });
      return 'yours' as const;
    } catch (error) {
      if (error instanceof ServiceRefusal) {
        // Said before the service looks at who has it, or of one nobody can have yet: neither is a word on its holder.
        if (['not-open', 'key-changed'].includes(error.code)) return 'again' as const;
        if (error.code === 'held') return 'held' as const;
        if (['done', 'already-held', 'claim-window-ended'].includes(error.code)) return 'done' as const;
        const refused = reasonOf(error);
        if (this.noRoom(error)) return { refused, noRoom: true as const };
        if (error.status === 409) return 'held' as const;
        console.error(`[kestrel] Kestrel Connect refused the claim of ${claimed} (${error.status} ${error.code}): ${refused}`);
        return { refused };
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
      outcome: 'failed', retry: !startedByHand(occ.id) && (outcome === 'preflight' || job.def.retryElsewhere === true),
      // The service takes a failure only with the key generation its notice is sealed under; without it the report was
      // refused and the run read as timed out once its limit passed.
      generation: link.key.generation, notice: this.notice(link, id, job.def.name, 'failed', summary),
    }).catch((error: unknown) => unreported(job.def.name, error));
  }

  async announceNext(...[occ, job]: Parameters<JobClaims['announceNext']>): Promise<Announced> {
    const link = this.link();
    if (!link) return false;
    const id = expectationId(link.key.idKey, job.id, occ.id);
    try {
      await link.call('PUT', `/expectations/${id}`, {
        opens: new Date(occ.at).toISOString(), claimBy: new Date(occ.at + catchUpWindow(job.schedule, occ.at)).toISOString(),
        generation: link.key.generation, notices: { unclaimed: this.notice(link, id, job.def.name, 'unclaimed') },
      });
      return true;
    } catch (error) {
      return this.noRoom(error) ? 'no-room' : false;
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

/** What a followup's run is claimed under, where an arrival has its factory: never a factory's id. */
const FOLLOWUP_RUN = 'followup-run';
/** The claim is reported at once; when the service does not take the report, it stands this long. */
const RUN_CLAIM_SECONDS = 86_400;

/**
 * Where the claim on a followup's run stands: the computer that has it, or the key it is claimed under when none does. A
 * claim is settled for good, so one of a computer no longer on the account passes to the key made of the two, the same
 * for every computer: they race for that one as for the first. Read fresh from the service, the devices last, so a
 * computer that claimed after joining is never taken for a removed one. Null while the service cannot be asked, and its
 * reason when it refused to say.
 */
async function runClaim(claims: JobExpectations, followup: string): Promise<{ key: string; holder: string | null } | ClaimRefused | null> {
  const link = claims.link();
  if (!link) return null;
  try {
    const verdicts = new JobVerdicts(claims);
    await verdicts.read();
    const devices = new Set((await new JoinApi(link.call).devices()).map((d) => d.id));
    // Without this computer in it, it is no list to call another computer removed by.
    if (!devices.has(link.device)) return null;
    let key = followup;
    for (;;) {
      const holder = verdicts.getArrival(FOLLOWUP_RUN, key)?.holder ?? null;
      if (!holder || devices.has(holder)) return { key, holder };
      key = JSON.stringify([key, holder]);
    }
  } catch (error) {
    console.error('[kestrel] could not read who runs a followup', error instanceof Error ? error.message : error);
    return error instanceof ServiceRefusal ? { refused: reasonOf(error) } : null;
  }
}

const holderOf = (claim: Awaited<ReturnType<typeof runClaim>>): string | null => (claim && 'holder' in claim ? claim.holder : null);

/** A followup's first run claimed for this computer, and settled at once (followups/claim.ts); `yours` again when it has it already. */
export async function claimFollowupRun(claims: JobExpectations, followup: string): Promise<ClaimAnswer | ClaimRefused> {
  const me = claims.link()?.device;
  const before = await runClaim(claims, followup);
  if (!me || !before) return 'unreachable';
  if ('refused' in before) return before;
  if (before.holder) return before.holder === me ? 'yours' : 'held';
  const answer = await claims.askArrival(FOLLOWUP_RUN, before.key, 'A followup', RUN_CLAIM_SECONDS, true);
  if (answer === 'yours') await claims.reportArrival(FOLLOWUP_RUN, before.key, 'A followup', 'ok', '', true);
  // An answer that was lost may have been a win: the service says whose it is.
  if (answer !== 'yours' && holderOf(await runClaim(claims, followup)) === me) return 'yours';
  return answer === 'again' ? { refused: 'The account key changed. Try again in a moment.' } : answer;
}

/** The computer of the account that has the claim on a followup's run; null when none does, undefined when the service cannot be asked or will not say. */
export async function followupRunHolder(claims: JobExpectations, followup: string): Promise<string | null | undefined> {
  const claim = await runClaim(claims, followup);
  return claim && 'holder' in claim ? claim.holder : undefined;
}

/** The most rows the service answers in one page of `GET /expectations`. */
const PAGE_ROWS = 1000;
/** The service forgets a finished expectation this long after its last write, and says nothing when it does: so must a client. */
const FINISHED_KEPT_MS = 30 * 86_400_000;

interface ExpectationsPage { expectations: JobVerdict[]; next: number; after?: string | null }
interface ChangesPage { changes: { id: string; expectation: JobVerdict | null }[]; next: number; more: boolean }

/** A finished verdict the service has forgotten by now. One without `updatedAt` (a service that does not say) is kept. */
function forgotten(row: JobVerdict, now: number): boolean {
  if (row.state === 'open' || row.state === 'held' || row.updatedAt === undefined) return false;
  const at = Date.parse(row.updatedAt);
  return Number.isFinite(at) && now - at >= FINISHED_KEPT_MS;
}

/** Puts a row the service answered into `records`, with what its predecessor there says of the holder before. */
function takeRow(records: Map<string, JobVerdict>, row: JobVerdict): void {
  const { id, holder, previousHolder, state, opens, claimBy, generation, updatedAt } = row;
  const before = records.get(id);
  const previousState = before?.holder === previousHolder && (before.state === 'failed' || before.state === 'expired')
    ? before.state : before?.previousHolder === previousHolder ? before?.previousState : undefined;
  // Only a real boolean on a finished ok verdict counts; null, absent or anything else is unknown.
  const skipped = state === 'ok' && typeof (row as { skipped?: unknown }).skipped === 'boolean' ? row.skipped : undefined;
  records.set(id, {
    id, holder, previousHolder, state, opens, claimBy, generation, previousState,
    ...(typeof updatedAt === 'string' ? { updatedAt } : {}), ...(skipped === undefined ? {} : { skipped }),
  });
}

/** The account's expectations as last read whole, and followed since. A read that fails leaves what was read before. */
export class JobVerdicts {
  private cursor: number | null = null;
  private lastRead = 0;
  private device: string | null = null;
  private key: Buffer | null = null;
  private records = new Map<string, JobVerdict>();

  constructor(private readonly claims: JobExpectations, private readonly now: () => number = Date.now) {}

  private nowAway() { return this.now() - this.lastRead >= FINISHED_KEPT_MS; }

  private standing(id: string): JobVerdict | undefined {
    const row = this.records.get(id);
    return row && !forgotten(row, this.now()) ? row : undefined;
  }

  get(job: string, occurrence: string) {
    return this.key ? this.standing(expectationId(this.key, job, occurrence)) : undefined;
  }

  /** The service's verdict on something that arrived for a workflow (`claimArrival`), as last read. */
  getArrival(workflow: string, arrival: string) {
    return this.key ? this.standing(arrivalExpectationId(this.key, workflow, arrival)) : undefined;
  }

  /** Every page of what the service has, into `records`; answers the first page's place in the changes. */
  private async readPages(link: Link, records: Map<string, JobVerdict>): Promise<number> {
    const asked = new Set<string>();
    let since: number | null = null;
    for (let after: string | null = null; ;) {
      const page = await link.call('GET', `/expectations?limit=${PAGE_ROWS}${after === null ? '' : `&after=${encodeURIComponent(after)}`}`) as ExpectationsPage;
      for (const row of page.expectations) takeRow(records, row);
      since ??= page.next;
      if (page.after === undefined || page.after === null) return since;
      after = String(page.after);
      if (asked.has(after)) throw new Error('Kestrel Connect\'s list of runs did not advance.');
      asked.add(after);
    }
  }

  /** What changed after `since`, into `records` only once every page of it is here; answers the place reached. */
  private async follow(link: Link, since: number, records: Map<string, JobVerdict>): Promise<number> {
    const changes: ChangesPage['changes'] = [];
    for (let cursor = since; ;) {
      const page = await link.call('GET', `/expectations/changes?since=${cursor}`) as ChangesPage;
      changes.push(...page.changes);
      if (page.more && page.next <= cursor) throw new Error('Kestrel Connect\'s changes to runs did not advance.');
      cursor = page.next;
      if (page.more) continue;
      for (const { id, expectation } of changes) {
        if (expectation) takeRow(records, expectation);
        else records.delete(id);
      }
      return cursor;
    }
  }

  async read(): Promise<void> {
    const link = this.claims.link();
    if (!link) return;
    const at = this.now();
    if (this.device !== link.device || !this.key?.equals(link.key.idKey)) {
      this.records = new Map();
      this.cursor = null;
      this.device = link.device;
      this.key = link.key.idKey;
    }
    if (this.cursor === null || this.nowAway()) {
      // Read aside and swapped in only when all of it is here: the pages, then what was written while they were read.
      const records = new Map<string, JobVerdict>();
      const cursor = await this.follow(link, await this.readPages(link, records), records);
      this.records = records;
      this.cursor = cursor;
    } else {
      this.cursor = await this.follow(link, this.cursor, this.records);
    }
    this.lastRead = at;
    for (const [id, row] of this.records) if (forgotten(row, at)) this.records.delete(id);
  }
}
