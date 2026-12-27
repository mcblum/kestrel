// Autopilot's watcher (docs/designs/pr-autopilot.md): for each session with Autopilot on, it runs the one
// step (shared/autopilot.ts) after any change of the sessions, the PR store or the choices, and every
// LOOK_EVERY_MS as a fallback. A timed wait schedules its own look. It carries out what the step says: a round is a
// message to the session's own agent as a turn (the same message the "needs you" cards' buttons send), a
// merge is the Merge dialog's merge, a stop says why in the session. With Watch ticked, a merge starts a watch
// of the target branch's pipeline, which the PR store keeps current (`watchPipeline`); a failure there is a
// round that opens a new request, and the record waits for it. It reads only the store's held answers.
import { randomUUID } from 'node:crypto';
import type { SessionView } from '@kestrel/agent-contract/core';
import { AUTOPILOT_DISENGAGED, CONTROLS_YOURS, autopilotStep, autopilotText, carriedOver, isAtWork, isWanted, newRecord, offeredRequest, pipelineName, recordFor, type AutopilotAct, type AutopilotChoice, type AutopilotPrefs, type AutopilotRecord } from '@kestrel/agent-contract/reviews';
import type { BasePipeline, PullRequest, PullRequestLookup } from '@kestrel/agent-contract/core';
import { hostTerms, requestNumber } from '@kestrel/agent-contract/core';
import { isIdle, type AttentionPrefs } from '@kestrel/agent-contract/sessions';
import type { Sourced } from '@kestrel/agent-contract/core';
import { Refused } from '@kestrel/agent-contract/core';
import type { Background } from '../background/registry.ts';
import { Runner, type Timers } from '../background/runner.ts';
import { WAITS_MS } from './repair.ts';
import { failureOf } from './step-failure.ts';

/** Fallback when nothing changes. Timed waits also wake the runner at their deadlines. */
export const LOOK_EVERY_MS = 30_000;
/** A look runs this long after a change, so a burst of writes is one look. */
export const AUTOPILOT_LOOK_MS = 300;

export const USER_TOOK_OVER = 'You sent a message, so it is yours again';
/** Said when it is turned on while a review of the session's work is under way: it holds until that is done. */
export const AFTER_REVIEW = 'It waits while the review of this work goes on, and takes over when that is done.';

export type AutopilotSession = Pick<SessionView, 'id' | 'state' | 'note' | 'title'> & Partial<Pick<SessionView, 'stopped' | 'hostId' | 'autopilot' | 'worktreePath' | 'request'>>;

export interface AutopilotDeps {
  sessions(): Promise<readonly AutopilotSession[]>;
  lookup(sessionId: string): Sourced<PullRequestLookup> | undefined;
  /** The store's answer, asked again first when it is missing or due (`PullRequestStore.current`): read when it is turned on. */
  current?(sessionId: string): Promise<Sourced<PullRequestLookup> | undefined>;
  attention(): Promise<AttentionPrefs>;
  prefs(): Promise<AutopilotPrefs>;
  replace?(sessionId: string, record: AutopilotRecord, expected: AutopilotRecord): Promise<boolean>;
  save(sessionId: string, record: AutopilotRecord | null): Promise<void>;
  /** `save` for a pull request workflow, in one step with reading it: false, and nothing saved, once it was cancelled. */
  saveFor?(sessionId: string, record: AutopilotRecord, workflowId: string): Promise<boolean>;
  /** Sends the session a message as a turn (queued behind one that runs). */
  send(sessionId: string, text: string, runId?: string): Promise<unknown>;
  cancelConflictCI?(sessionId: string, pr: PullRequest, runId: string): Promise<number>;
  mayMerge?(sessionId: string, number: number, head: string): Promise<boolean>;
  merge(sessionId: string, pr: PullRequest, runId?: string): Promise<void | false>;
  /** A line in the session's conversation. */
  notice(sessionId: string, text: string, tone: 'info' | 'warning'): void;
  /** Whether a commit is one this session's worktree has (made here); false when a person pushed it. */
  madeHere(session: AutopilotSession, sha: string, branch?: string): Promise<boolean>;
  /** Whether a workflow at work owns this run and repairs its refused merge: the user is not told of it here. */
  repairs?(sessionId: string, record: AutopilotRecord): Promise<boolean>;
  /**
   * Whether a review of the session's own work is under way (agreed, starting, or in its rounds): it holds
   * until that is over (`StepInput.reviewing`). Read from the review's own record each look, never kept here.
   */
  reviewing?(sessionId: string): boolean | Promise<boolean>;
  /** Whether that review cannot go on by itself (its reviewer, or the author's answer, failed or was stopped): Autopilot stops and says so. */
  reviewStuck?(sessionId: string): Promise<boolean>;
  onChange(listener: () => void): () => void;
  /** Have the PR store keep the pipeline on `sha` of `base` current for the session (the same one again changes nothing). */
  watchPipeline?(sessionId: string, base: string, sha: string): Promise<void> | void;
  /** That pipeline as the store holds it, if it has an answer for that commit. */
  pipeline?(sessionId: string, base: string, sha: string): Sourced<BasePipeline> | undefined;
  /** The watch is over: the store stops asking. */
  unwatchPipeline?(sessionId: string): void;
  /** A watch ended quietly (the pipeline passed, or none ran): what waited for it may go ahead (the merge's clean-up). */
  watchEnded?(sessionId: string): void;
  now?: () => number;
  lookMs?: number;
  everyMs?: number;
  log?: (line: string) => void;
  /** The server's background registry (workspace.background); absent in a test of this alone. */
  registry?: Background | null;
  timers?: Timers;
}

export class Autopilot {
  private readonly every: NodeJS.Timeout;
  /** One look at a time; one asked for during one runs after it. */
  private readonly runner: Runner;
  private readonly off: () => void;
  /** Sessions with it at work at the last look (`isAtWork`), for the PR store's background pace. */
  private on = new Set<string>();
  /** Sessions waiting for their request to be opened: the PR store keeps looking for it. */
  private armed = new Set<string>();
  /** Of those, the ones whose round is opening a request to fix the target branch's pipeline: asked about soon though merged. */
  private fixing = new Set<string>();
  /** Merges asked for, by session and commit: never twice while the store has not seen it merged yet. */
  private readonly merging = new Set<string>();

  constructor(private readonly deps: AutopilotDeps) {
    this.runner = new Runner({
      name: 'autopilot',
      failure: 'the Autopilot look failed',
      pass: () => this.lookOnce(),
      ...(deps.log ? { onError: (error: unknown) => deps.log!(`[kestrel] the Autopilot look failed: ${error instanceof Error ? error.message : String(error)}`) } : {}),
      registry: deps.registry ?? null,
      ...(deps.timers ? { timers: deps.timers } : {}),
    });
    this.off = deps.onChange(() => this.soon());
    this.every = setInterval(() => {
      if (this.anyOn()) void this.look();
    }, deps.everyMs ?? LOOK_EVERY_MS);
    this.every.unref?.();
    // After a restart: find the sessions that had it on.
    this.soon();
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  /** Whether any session has it on: the PR store keeps asking hosts then, with no window open. */
  anyOn(): boolean {
    return this.on.size > 0 || this.armed.size > 0;
  }

  isOn(sessionId: string): boolean {
    return this.on.has(sessionId);
  }

  /** Whether the PR store should keep asking about the session though its request is merged: a round is opening a new one. */
  keepsAsking(sessionId: string): boolean {
    return this.fixing.has(sessionId);
  }

  private async session(sessionId: string): Promise<AutopilotSession> {
    const session = (await this.deps.sessions()).find((s) => s.id === sessionId);
    if (!session) throw new Refused('That session is no longer in Kestrel.');
    if (session.hostId) throw new Refused('A guest works on its host\'s pull request: turn Autopilot on in the host session.');
    return session;
  }

  /**
   * Turn it on for the session's open request, with or without Merge when green. `number` is the request
   * the caller knows of (the card's, a link just made) for when the PR store has not answered yet.
   * Refused with the reason when there is none. The store's copy is brought up to date first when it is
   * stale or missing, and the step runs at once on it (issue 82): what the request already needs is
   * started on now, not on the next change; a session on a turn is acted on when that turn ends.
   */
  async turnOn(sessionId: string, choice: AutopilotChoice, number?: number, expected?: AutopilotRecord, workflowId?: string): Promise<AutopilotRecord> {
    const session = await this.session(sessionId);
    const lookup = (await this.deps.current?.(sessionId).catch(() => undefined)) ?? this.deps.lookup(sessionId);
    const pr = number === undefined ? offeredRequest(lookup) : lookup?.state === 'ready'
      ? lookup.value.pullRequests.find(pr => pr.number === number && (pr.state === 'open' || pr.state === 'draft')) ?? null
      : null;
    const known = number ?? pr?.number;
    if (known === undefined) return this.arm(session.id, choice);
    // A round opening a request to fix the target branch's pipeline goes on with that request (`carriedOver`).
    const was = session.autopilot;
    const attached = pr ?? (lookup?.state === 'ready' ? lookup.value.pullRequests.find((p) => p.number === known) : undefined) ?? { number: known };
    const record = { ...carriedOver(was, recordFor(pr, known, choice, await this.deps.prefs(), this.now()), attached), runId: randomUUID(), ...(workflowId ? { workflowId } : {}) };
    if (expected) {
      if (!await this.saveCurrent(session.id, record, expected)) throw new Refused('Autopilot changed.');
    } else if (workflowId && this.deps.saveFor) {
      // Cancelled during the reads above: what the user has done with Autopilot since is theirs, and stays.
      if (!await this.deps.saveFor(session.id, record, workflowId)) throw new Refused('The pull request workflow was cancelled.');
    } else await this.deps.save(session.id, record);
    this.on.add(session.id);
    this.armed.delete(session.id);
    this.fixing.delete(session.id);
    const fixing = isWanted(was) && was.waiting && was.round && was.fixing ? was.fixing : null;
    const where = requestNumber(hostTerms(lookup?.state === 'ready' ? lookup.value.host : null), known);
    if (fixing) this.deps.notice(session.id, `Autopilot is looking after ${where}, opened to fix ${pipelineName(fixing.base)} after ${fixing.request}.`, 'info');
    else this.deps.notice(session.id, `Autopilot is on: ${autopilotText(record).replace(/^On: |^On, /, '')}.${(await this.deps.reviewing?.(session.id)) ? ` ${AFTER_REVIEW}` : ''} Send a message to take over.`, 'info');
    this.soon();
    return record;
  }

  /** On before the session has an open request: it starts on the first one opened (`look`, or `turnOn` from the link). */
  private async arm(sessionId: string, choice: AutopilotChoice): Promise<AutopilotRecord> {
    const record: AutopilotRecord = { ...newRecord(0, choice, await this.deps.prefs()), waiting: true };
    await this.deps.save(sessionId, record);
    this.armed.add(sessionId);
    this.deps.notice(sessionId, 'Autopilot is on: it starts looking after this session’s pull request once one is opened.', 'info');
    return record;
  }

  /** Whether the session waits for its request to be opened. */
  isArmed(sessionId: string): boolean {
    return this.armed.has(sessionId);
  }

  /** Change Merge when green while it is on or waiting. */
  async setMerge(sessionId: string, merge: boolean): Promise<AutopilotRecord> {
    const session = await this.session(sessionId);
    const record = session.autopilot;
    if (!isWanted(record)) throw new Refused('Autopilot is off for this session.');
    const next = { ...record, merge };
    await this.deps.save(session.id, next);
    this.soon();
    return next;
  }

  /**
   * Change Watch the target branch's pipeline while it is on or waiting. Turned off while it watches one, the
   * watch ends and so does Autopilot: the request it looked after is merged.
   */
  async setWatch(sessionId: string, watch: boolean): Promise<AutopilotRecord | null> {
    const session = await this.session(sessionId);
    const record = session.autopilot;
    if (!isWanted(record)) throw new Refused('Autopilot is off for this session.');
    if (!watch && record.watching) {
      await this.turnOff(session.id, `the watch of ${pipelineName(record.watching.base)} was turned off`);
      return null;
    }
    const next = { ...record, watch };
    await this.deps.save(session.id, next);
    this.soon();
    return next;
  }

  private async saveCurrent(id: string, next: AutopilotRecord, expected: AutopilotRecord): Promise<boolean> {
    if (this.deps.replace) return this.deps.replace(id, next, expected);
    if (next !== expected) await this.deps.save(id, next);
    return true;
  }

  /** Turn it off, retrying only while the same activation is still current. */
  async turnOff(sessionId: string, why = 'Turned off', expectedRun?: string): Promise<void> {
    let owner = expectedRun;
    for (;;) {
      const session = (await this.deps.sessions()).find((s) => s.id === sessionId);
      const pilot = session?.autopilot;
      if (!isWanted(pilot) || (owner !== undefined && pilot.runId !== owner)) return;
      owner = pilot.runId;
      const { round: _round, watching, ...rest } = pilot;
      if (!await this.saveCurrent(sessionId, { ...rest, stopped: { at: this.now(), why, notify: false } }, pilot)) continue;
      if (watching) this.deps.unwatchPipeline?.(sessionId);
      this.on.delete(sessionId);
      this.armed.delete(sessionId);
      this.fixing.delete(sessionId);
      this.deps.notice(sessionId, `Autopilot is off: ${why}.`, 'info');
      return;
    }
  }

  /** The user sent a message in the session: it is theirs again. */
  userSpoke(sessionId: string): Promise<void> {
    return this.on.has(sessionId) ? this.turnOff(sessionId, USER_TOOK_OVER) : Promise.resolve();
  }

  /** Something it holds for changed outside what it listens to (a review of the session's work ended): look soon. */
  nudge(): void {
    this.soon();
  }

  /** Look now (tests), and wait for it. */
  look(): Promise<void> {
    return this.runner.run();
  }

  /** Resolves when no look is running, queued or waiting to settle. */
  settled(): Promise<void> {
    return this.runner.settled();
  }

  stop(): void {
    this.off();
    clearInterval(this.every);
    void this.runner.close();
  }

  private soon(): void {
    this.runner.later(this.deps.lookMs ?? AUTOPILOT_LOOK_MS);
  }

  private async lookOnce(): Promise<void> {
    const sessions = (await this.deps.sessions()).filter((s) => !s.hostId);
    const waiting = sessions.filter((s) => isWanted(s.autopilot) && s.autopilot.waiting);
    this.armed = new Set(waiting.map((s) => s.id));
    this.fixing = new Set(waiting.filter((s) => s.autopilot!.round).map((s) => s.id));
    // A request opened for a session waiting on one: it starts there (and a round opening it goes on with it).
    const started = new Set<string>();
    for (const session of waiting) {
      const pr = offeredRequest(this.deps.lookup(session.id), session.autopilot);
      if (!pr) continue;
      await this.turnOn(session.id, { merge: session.autopilot!.merge, watch: session.autopilot!.watch }, pr.number, session.autopilot).catch(error => { if (!(error instanceof Refused)) throw error; });
      started.add(session.id);
    }
    // Its record was just replaced: it is stepped on the next look, never from the copy read before.
    const atWork = sessions.filter((s) => isAtWork(s.autopilot) && !started.has(s.id));
    this.on = new Set([...atWork.map((s) => s.id), ...started]);
    if (atWork.length === 0) return;
    const attention = await this.deps.attention();
    for (const session of atWork) {
      const record = session.autopilot!;
      const lookup = this.deps.lookup(session.id);
      const w = record.watching;
      // After a restart the store holds no watch: asking again for the same one changes nothing.
      if (w) await this.deps.watchPipeline?.(session.id, w.base, w.sha);
      const pipeline = w ? this.deps.pipeline?.(session.id, w.base, w.sha) : undefined;
      const looked = !w && lookup?.state === 'ready' ? lookup.value.pullRequests.find((p) => p.number === record.number) : undefined;
      const head = looked?.headSha;
      // While a review of its work is under way the author pushes its answers: what is pushed then is not asked about.
      const reviewing = (await this.deps.reviewing?.(session.id)) === true;
      const reviewStuck = reviewing && (await this.deps.reviewStuck?.(session.id)) === true;
      const foreignPush = !reviewing && !record.round && !!head && record.head?.sha !== head ? !(await this.deps.madeHere(session, head, looked?.headBranch)) : false;
      const step = autopilotStep({ record, lookup, attention, idle: isIdle(session), failed: session.state === 'interrupted' || session.stopped === true, foreignPush, reviewing, reviewStuck, ...(pipeline ? { pipeline } : {}), now: this.now() });
      if (!await this.saveCurrent(session.id, step.record, record)) continue;
      // The runner keeps the earliest deadline across sessions. A store change can still
      // bring it forward. A future deadline must not block quiescence or be flushed early.
      if (step.wakeAt !== undefined) this.runner.later(step.wakeAt - this.now(), undefined, { retry: true });
      if (w && !step.record.watching) this.deps.unwatchPipeline?.(session.id);
      await this.act(session, step.act, step.record);
    }
  }

  private async act(session: AutopilotSession, act: AutopilotAct, record: AutopilotRecord): Promise<void> {
    if (act.type === 'none') return;
    if (act.type === 'round') {
      // A round fixing the target branch's pipeline waits for the request it opens: the store keeps asking.
      if (record.waiting) this.fixing.add(session.id);
      // A failed GitHub rollup can still have other jobs running. Cancellation is best effort.
      const pr = act.conflict;
      if (pr?.headSha && (pr.checks === 'running' || pr.checks === 'failing') && record.runId && this.deps.cancelConflictCI) {
        try {
          if ((await this.deps.prefs()).cancelCiOnConflict) {
            const count = await this.deps.cancelConflictCI(session.id, pr, record.runId);
            if (count) this.deps.notice(session.id, 'Autopilot requested CI cancellation for the conflicting commit.', 'info');
          }
        } catch {
          this.deps.notice(session.id, 'Autopilot could not cancel all checks. The conflict fix can still go ahead.', 'warning');
        }
      }
      await this.deps.send(session.id, act.message, record.runId);
      return;
    }
    if (act.type === 'green') return this.deps.notice(session.id, `Autopilot: ${act.line}. Merge it yourself, or tick Merge when green.`, 'info');
    if (act.type === 'stop') {
      this.on.delete(session.id);
      if (act.stop.notify) this.deps.notice(session.id, `${act.stop.why}. ${CONTROLS_YOURS}`, 'warning');
      return;
    }
    if (act.type === 'watch') {
      await this.deps.watchPipeline?.(session.id, act.watching.base, act.watching.sha);
      this.deps.notice(session.id, act.line, 'info');
      return;
    }
    if (act.type === 'end') {
      this.on.delete(session.id);
      this.deps.notice(session.id, act.line, 'info');
      this.deps.watchEnded?.(session.id);
      return;
    }
    if (this.deps.mayMerge && !await this.deps.mayMerge(session.id, act.pr.number, act.pr.headSha ?? '')) return;
    const head = act.pr.headSha ?? '';
    const again = record.mergeAgain?.head === head ? record.mergeAgain : undefined;
    if (again && this.now() < again.at) {
      this.runner.later(again.at - this.now(), undefined, { retry: true });
      return;
    }
    const key = `${session.id}\n${act.pr.headSha ?? act.pr.number}`;
    if (this.merging.has(key)) return;
    this.merging.add(key);
    try {
      if (await this.deps.merge(session.id, act.pr, record.runId) === false) {
        this.merging.delete(key);
        return;
      }
      this.deps.notice(session.id, `Autopilot merged #${act.pr.number}.`, 'info');
    } catch (error) {
      this.merging.delete(key);
      const failure = failureOf(error);
      const tries = again?.tries ?? 0;
      if (failure.kind === 'temporary' && tries < WAITS_MS.length) {
        const at = this.now() + WAITS_MS[tries]!;
        if (!await this.saveCurrent(session.id, { ...record, mergeAgain: { head, tries: tries + 1, at } }, record)) return;
        this.runner.later(at - this.now(), undefined, { retry: true });
        return;
      }
      const why = `${AUTOPILOT_DISENGAGED} It could not merge #${act.pr.number}: ${failure.line}`;
      const { round: _round, watching: _watching, mergeAgain: _mergeAgain, ...rest } = record;
      const repaired = (await this.deps.repairs?.(session.id, record)) === true;
      if (!await this.saveCurrent(session.id, { ...rest, stopped: { at: this.now(), why, notify: !repaired, kind: 'merge', error: failure.line } }, record)) return;
      this.on.delete(session.id);
      if (!repaired) this.deps.notice(session.id, `${why}. ${CONTROLS_YOURS}`, 'warning');
    }
  }
}
