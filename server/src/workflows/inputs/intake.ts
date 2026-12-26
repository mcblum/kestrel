import type { FactoryStore } from '../../factories/store.ts';
import { collectedFields, collectedId, collectionRevision } from './collect.ts';
// One computer takes what arrived at a factory (Factories design, sections 7 and 16): an arrival is claimed through the
// scheduled jobs' expectation on Kestrel Connect (connect/link/job-expectations.ts `claimArrival`, the same atomic PUT a
// job's run is claimed by, by factory and key), so one computer takes it, the next takes over when it does not answer
// (each waits `JOB_STAGGER_MS` a place in the pinned workflow's `on`), and the service tells the user when none did.
// With no account, or an arrival pinned to a project kept off Kestrel Connect, it just takes it here.
//
// Taking it is recording it (shared/arrivals.ts) and, when its input pins it (shared/factory-inputs.ts `pinnedRoute`),
// starting the run there; otherwise it waits for the foreman, as `pending`. Nothing is taken twice for one key of one
// factory: the arrivals held (this computer's and the account's) are looked at first, a take under way is not begun
// again, and the service's verdict ("done") covers the rest. Nothing in what arrived chooses where it runs: the input's
// pin, the workflow's `on` and each computer's own "takes factory work" do.
import { Refused } from '@kestrel/agent-contract/core';
import { JOB_STAGGER_MS, type Announced, type ClaimAnswer } from '../../shared/job-step.ts';
import { factoryInputOff, pinnedRoute, type FactoryInput } from '@kestrel/agent-contract/factories';
import type { Answers } from '@kestrel/agent-contract/workflows';
import { arrivalId, arrivalIsMine, type ArrivalRecord, type ArrivalRoute } from '@kestrel/agent-contract/sessions';
import { boundedArrival, type Arrival, type InputSwitches } from '@kestrel/agent-contract/workflows';
import type { Run } from '@kestrel/agent-contract/workflows';
import { workflowPlace, workflowRunsOn, type Workflow } from '@kestrel/agent-contract/workflows';
import type { Persistence } from '../../persistence/types.ts';
import type { Arrivals } from '../arrivals.ts';

/** How long the computer that claimed an arrival has to take it and say so, before the next may. */
export const START_LIMIT_SECONDS = 10 * 60;

/** The claim, as Kestrel Connect holds it (job-expectations.ts), by factory and key; with no link, `unreachable`. */
export interface ArrivalClaims {
  claimArrival(factory: string, key: string, name: string, limitSeconds: number, quiet?: boolean): Promise<ClaimAnswer>;
  reportArrival(factory: string, key: string, name: string, outcome: 'ok' | 'failed', summary: string, quiet?: boolean): Promise<void>;
  /** Announced on first sight, so the service tells when nobody claimed it by `claimBy` (job-expectations.ts). */
  announceArrival?(factory: string, key: string, name: string, claimBy: number): Promise<Announced | 'unreachable'>;
}

/**
 * How long the computers have to take what arrived, from when a computer first saw it: each its place's wait and its
 * take's limit, and half an hour more for the sources' own pace. After it, the service's verdict says nobody took it
 * (workflows/inputs/missed.ts).
 */
export const claimWindowMs = (computers: number): number => Math.max(1, computers) * (JOB_STAGGER_MS + START_LIMIT_SECONDS * 1000) + 30 * 60_000;

/** An arrival this computer saw for a factory it may not have taken: what the "nobody took it" pass looks at. */
export interface WatchedArrival {
  factory: string;
  factoryName: string;
  key: string;
  label: string;
  at: number;
  /** The computers that may take it, in order (the pinned workflow's `on`; none: any that takes factory work). */
  on: readonly string[];
  /** Until when it may be taken: what the service is told when it is announced. */
  until: number;
  /** The service has had no room for it so far, so it will say nothing of it. */
  noRoom?: true;
  /** The service has not answered its announcement yet, so whether it has it is not known. */
  unanswered?: true;
  /** Its time ended with no room, and it is listed as such; it goes on waiting. */
  late?: true;
  /** When its source last had it, for one that waits for room: to the day, so it is not written at every look. */
  offered?: number;
}
/** At most this many the service has are kept; those whose announcement is owed are kept as long as their source has them. */
const ANNOUNCED_MAX = 200;
const WATCHED_FOR_MS = 7 * 86_400_000;
const OFFERED_EVERY_MS = 86_400_000;
/** How often one that found no room in its time is asked for again: it is never given up while its source has it. */
export const LATE_RETRY_MS = 5 * 60_000;
/** Where what waits for room is kept on this computer, so a restart neither begins its time again nor tells of it twice. */
const KEPT_KEY = 'arrivals.waiting';

/** A factory as the intake reads it. */
export interface IntakeFactory {
  id: string;
  name: string;
  projects: readonly string[];
}

export interface IntakeDeps {
  /** The factory with its inputs, or null when there is none (or it is The Nest). */
  factory(id: string): Promise<{ factory: IntakeFactory; inputs: readonly FactoryInput[] } | null>;
  workflows: {
    workflow(id: string): Promise<{ id: string; def: Workflow }>;
    switches(): Promise<InputSwitches>;
    view(): Promise<{ workflows: readonly { factory: string; builtIn?: boolean; def: Pick<Workflow, 'on'> }[] }>;
  };
  store?: Pick<FactoryStore, 'get' | 'put'>;
  storeLocation?(factory: string): Promise<'local' | 'waiting' | 'account'>;
  arrivals: Pick<Arrivals, 'list' | 'get' | 'change'>;
  runner: { startFromInput(arrival: Arrival, route: { workflow: string; project: string; options?: Answers }, arrivalId: string, source: { name: string; at: number }): Promise<Run> };
  /** This computer: its id on the account (or `local`), whether it has an account, and every name `on` may call it by. */
  machine(): { id: string; account: boolean; names: readonly string[] };
  /** The computers a workflow's `on` names, in words. */
  computerWords?(on: readonly string[]): string;
  /** The service's claims, or null when Kestrel Connect cannot be reached now. */
  claims(): ArrivalClaims | null;
  /** Project ids and repository keys kept off Kestrel Connect. */
  keptOff(): Promise<readonly string[]>;
  /** This computer's own "Takes factory work" (Settings → Factories → Computers; factory-work.ts). */
  takesWork(): boolean | Promise<boolean>;
  /** The runs started for an arrival record (their `input.arrival`), for one whose start was cut short; absent: none known. */
  runsOf?(arrival: string): Promise<readonly string[]>;
  /** This computer's turn among a pinned workflow's computers when load-based routing orders them; null or absent: the workflow's own order. */
  turn?(on: readonly string[]): Promise<number | null>;
  /** This computer's own settings, where the arrivals waiting for room are kept; absent: in memory only. */
  kept?: Pick<Persistence, 'getSetting' | 'putSetting'>;
  now(): number;
}

export type TakeAnswer =
  /** Recorded here; `run` when its input pinned it and the run started, null while it waits for the foreman. */
  | { taken: 'started'; arrival: string; run: string | null }
  | { taken: 'collected'; record: string }
  /**
   * Taken already (here or elsewhere), or the service says another computer did. `recorded`: this computer wrote its
   * arrival record, so it alone may let go of what the arrival came from (a hook's frame).
   */
  | { taken: 'done'; why: string; recorded: boolean }
  /**
   * Not this computer's to take (not in `on`, or it does not take factory work). `until`: its announcement is
   * owed and made again then; with `room`, because the service had no room for it.
   */
  | { taken: 'elsewhere'; why: string; room?: true; until?: number }
  /** Not yet: look again at `until` (its place in `on`, another computer holds it, or, with `room`, the service has no room for it). */
  | { taken: 'wait'; until: number; why: string; room?: true }
  | { taken: 'refused'; why: string };

export class Intake {
  /** Takes under way here, by factory and key. */
  private readonly starting = new Set<string>();
  /** When this computer first saw each arrival: its place in `on` counts from then. */
  private readonly seen = new Map<string, number>();
  private readonly watching = new Map<string, WatchedArrival>();
  /** For one whose time ended with no room: when the service is asked again, however often its source is looked at. */
  private readonly nextAsk = new Map<string, number>();
  private loading: Promise<void> | null = null;
  /** What waits for room is not kept yet as it is now: written once after a look, however many changed (`watched`). */
  private unsaved = false;
  private saving: Promise<void> = Promise.resolve();
  /** The limit is the account's: until then no other announcement is tried after one was refused for it. */
  private fullUntil = 0;

  constructor(private readonly deps: IntakeDeps) {}

  /**
   * Take an arrival: record it here (and start its pinned run) when this computer is the one to, else say why not.
   * `claimed`: the caller already holds the claim (a schedule's run, claimed by the jobs scheduler).
   */
  async take(given: Arrival, opts: { claimed?: boolean } = {}): Promise<TakeAnswer> {
    const arrival = boundedArrival(given);
    const id = `${arrival.factory}|${arrival.key}`;
    await this.read();
    const answer = await this.taking(id, arrival, opts);
    const watched = this.watching.get(id);
    if (!watched || !owed(watched)) return answer;
    // Taken, or refused for another reason: room is no longer what it lacks.
    if (answer.taken !== 'wait' && answer.taken !== 'elsewhere') {
      this.keep(id, announced(watched));
      return answer;
    }
    // Waiting for its place, or for the service to answer at all.
    if (answer.taken === 'wait' && !answer.room) return answer;
    // It lacks only room, or its announcement does (another computer's to take): kept until its source lets it go, and
    // listed once its time is over.
    const now = this.deps.now();
    const waits = { ...answer, ...(watched.noRoom ? { room: true as const } : {}) };
    if (now < watched.until) return { ...waits, until: Math.min(watched.until, now + JOB_STAGGER_MS) };
    if (watched.noRoom && !watched.late) this.keep(id, { ...watched, late: true });
    if (!this.rests(id)) this.nextAsk.set(id, now + LATE_RETRY_MS);
    return { ...waits, until: this.nextAsk.get(id)! };
  }

  /** Whether the service was asked lately about one whose time ended with its announcement owed. */
  private rests(id: string): boolean {
    return this.deps.now() < (this.nextAsk.get(id) ?? 0);
  }

  private async taking(id: string, arrival: Arrival, opts: { claimed?: boolean }): Promise<TakeAnswer> {
    const found = await this.deps.factory(arrival.factory);
    if (!found) return { taken: 'refused', why: 'There is no such factory.' };
    const { factory, inputs } = found;
    const input = inputs.find((i) => i.id === arrival.input);
    if (!input) return { taken: 'refused', why: `${factory.name} has no such input any more.` };
    const off = factoryInputOff(input, await this.deps.workflows.switches());
    if (off) return { taken: 'refused', why: off };
    if (input.collect) return this.collect(id, arrival, factory, input, input.collect, opts.claimed === true);
    const record = arrivalId(factory.id, arrival.key);
    const me = this.deps.machine();
    const already = await this.deps.arrivals.get(record);
    // Recorded here as pinned with no run: its start was cut short (a restart between the record and the run, or
    // between the run and its link). It is finished below, never answered as taken, so its source keeps it until then.
    const unfinished = already && arrivalIsMine(already, me.id) && already.decision === 'pinned' && already.runs.length === 0 ? already : null;
    if (already && !unfinished) return this.forget(id, { taken: 'done', why: 'It was taken already.', recorded: arrivalIsMine(already, me.id) });
    if (this.starting.has(id)) return { taken: 'wait', until: this.deps.now() + JOB_STAGGER_MS, why: 'It is being taken here.' };
    // Where its input sends it, when it pins it; the workflow's computers then take it in their order.
    let route: { workflow: string; project: string; options?: Answers } | null = null;
    let routeWorkflow: { id: string; def: Workflow } | null = null;
    if (input.pin) {
      try {
        routeWorkflow = await this.deps.workflows.workflow(input.pin.workflow);
        route = pinnedRoute(input, arrival.from.repository, routeWorkflow.def, factory.projects);
      } catch (error) {
        return { taken: 'refused', why: `"${input.name}" sends to a workflow that is gone: ${messageOf(error)}` };
      }
    }
    if (unfinished) return route && routeWorkflow ? this.finish(id, unfinished, arrival, route, routeWorkflow.def.name) : this.forget(id, { taken: 'done', why: 'It was taken already.', recorded: true });
    const on = route && routeWorkflow ? routeWorkflow.def.on : [];
    const keptOffHere = route !== null && (await this.deps.keptOff()).includes(route.project);
    if (me.account && !keptOffHere && opts.claimed !== true) await this.watch(id, factory, on, arrival);
    if (!(await this.deps.takesWork())) return { taken: 'elsewhere', why: 'This computer does not take factory work.' };
    // Leave an unclaimed input for a computer whose foreman has a possible route.
    // A factory without workflows can still ask the user or decline, as before.
    if (!route && me.account && !opts.claimed) {
      const own = (await this.deps.workflows.view()).workflows.filter(w => !w.builtIn && w.factory === factory.id);
      if (own.length && !own.some(w => workflowRunsOn(w.def.on, me.id, me.names))) {
        return { taken: 'elsewhere', why: `No workflow of ${factory.name} runs on this computer.` };
      }
    }
    const place = workflowPlace(on, me.id, me.names);
    if (place < 0) return { taken: 'elsewhere', why: `"${routeWorkflow!.def.name}" runs on ${this.deps.computerWords?.(on) ?? on.join(', ')}.` };
    const local = opts.claimed === true || !me.account || keptOffHere;
    const name = `${factory.name}: ${arrival.from.label}`;
    const claims = local ? null : this.deps.claims();
    if (!local) {
      const now = this.deps.now();
      const first = this.seen.get(id) ?? now;
      this.seen.set(id, first);
      const turn = on.length > 1 ? (await this.deps.turn?.(on)) ?? place : place;
      const due = first + turn * JOB_STAGGER_MS;
      if (this.rests(id)) {
        // Only one the service had no room for says so; the other is just not answered yet.
        return this.watching.get(id)?.noRoom ? noRoomYet(now) : { taken: 'wait', until: this.nextAsk.get(id)!, why: 'Kestrel Connect has not answered for it yet.' };
      }
      if (now < due) return { taken: 'wait', until: due, why: `It is for the computers before this one in "${routeWorkflow?.def.name ?? factory.name}" first.` };
      const answer: ClaimAnswer = claims ? await claims.claimArrival(factory.id, arrival.key, name, START_LIMIT_SECONDS) : 'unreachable';
      const watched = this.watching.get(id);
      // Nobody has it, and it never starts without the lock: asked again for as long as its source has it (`take`).
      if (answer === 'no-room') {
        // An announcement still unanswered lacks room too, as is known now: it has its deadline, and is kept.
        if (watched?.unanswered) this.keep(id, refused(watched));
        return noRoomYet(now);
      }
      // No word on who has it, and none that there is room: one that lacked room still does, as far as is known, so its
      // notice and its deadline stand. Without the lock, only what exactly one named computer takes may go on, as a job's
      // run does, and only when the service was not reached. An empty list is every computer of the account that takes
      // factory work, and which those are cannot be known while the service cannot be reached (a list read earlier may be
      // out of date: a computer may have joined since), so it waits.
      if (answer === 'again' || (answer === 'unreachable' && on.length !== 1)) {
        if (watched?.noRoom) return noRoomYet(now);
        return { taken: 'wait', until: now + JOB_STAGGER_MS, why: answer === 'again' ? 'Kestrel Connect could not say yet who takes it.' : 'Kestrel Connect could not be reached, and more than one computer may take it.' };
      }
      if (watched && owed(watched) && answer !== 'unreachable') this.keep(id, announced(watched));
      if (answer === 'done') return this.forget(id, { taken: 'done', why: 'Another computer of the account took it.', recorded: false });
      if (answer === 'held') return { taken: 'wait', until: now + JOB_STAGGER_MS, why: 'Another computer of the account is taking it.' };
    }
    this.starting.add(id);
    try {
      const now = this.deps.now();
      const base: ArrivalRecord = {
        id: record, factory: factory.id, key: arrival.key,
        source: { kind: arrival.from.kind, name: input.name, input: input.id, label: arrival.from.label },
        text: arrival.text, data: arrival.data, repository: arrival.from.repository, at: now, updatedAt: now, machine: me.id,
        decision: route ? 'pinned' : 'pending', by: route ? 'input' : null, reason: null, routes: [], runs: [],
      };
      const stored = await this.deps.arrivals.change(record, (held) => (held ? { write: null, answer: held } : { write: base, answer: null }));
      if (stored) {
        await claims?.reportArrival(factory.id, arrival.key, name, 'ok', '');
        return this.forget(id, { taken: 'done', why: 'It was taken already.', recorded: arrivalIsMine(stored, me.id) });
      }
      let run: string | null = null;
      if (route && routeWorkflow) run = await this.startPinned(base, arrival, route, routeWorkflow.def.name);
      await claims?.reportArrival(factory.id, arrival.key, name, 'ok', '');
      return this.forget(id, { taken: 'started', arrival: record, run });
    } catch (error) {
      const why = messageOf(error);
      await claims?.reportArrival(factory.id, arrival.key, name, 'failed', why);
      return this.forget(id, { taken: 'refused', why });
    } finally {
      this.starting.delete(id);
    }
  }

  private async collect(id: string, arrival: Arrival, factory: IntakeFactory, input: FactoryInput, collection: string, claimed: boolean): Promise<TakeAnswer> {
    if (this.starting.has(id)) return { taken: 'wait', until: this.deps.now() + JOB_STAGGER_MS, why: 'It is being taken here.' };
    const store = this.deps.store;
    if (!store) return { taken: 'refused', why: 'The factory store is unavailable.' };
    if (!(await this.deps.takesWork())) return { taken: 'elsewhere', why: 'This computer does not take factory work.' };
    if (this.starting.has(id)) return { taken: 'wait', until: this.deps.now() + JOB_STAGGER_MS, why: 'It is being taken here.' };
    this.starting.add(id);
    const name = `${factory.name}: ${arrival.from.label}`;
    const revision = collectionRevision(arrival);
    const claimKey = `${arrival.key}|collect|${revision}`;
    let claims: ArrivalClaims | null = null;
    let ownsClaim = false;
    try {
      const me = this.deps.machine();
      const location = await this.deps.storeLocation?.(factory.id);
      if (location === 'account' && arrival.from.repository && (await this.deps.keptOff()).includes(arrival.from.repository)) {
        return { taken: 'refused', why: 'This arrival is about a project kept off Kestrel Connect and its collection is shared with the account.' };
      }
      if (location === 'waiting') return { taken: 'wait', until: this.deps.now() + JOB_STAGGER_MS, why: 'This computer has not read the factory store yet.' };
      const record = collectedId(arrival.key);
      const previous = await store.get(factory.id, collection, record);
      if (previous?.fields.arrivalRevision === revision) {
        return { taken: 'done', why: 'It was collected already.', recorded: previous.fields.arrivalMachine === me.id };
      }
      const updated = arrival.data.ticketUpdatedAt;
      const collectedUpdate = previous?.fields.ticketUpdatedAt;
      if (arrival.from.kind === 'ticket' && typeof updated === 'number' && typeof collectedUpdate === 'number' && updated < collectedUpdate) {
        return { taken: 'done', why: 'A newer version of this ticket was already collected.', recorded: false };
      }
      const fields = collectedFields(arrival, this.deps.now(), me.id, revision);
      if (!claimed && me.account && location !== 'local') {
        claims = this.deps.claims();
        const result = claims ? await claims.claimArrival(factory.id, claimKey, name, START_LIMIT_SECONDS, true) : 'unreachable';
        if (result === 'done') return { taken: 'done', why: 'Another computer took this arrival.', recorded: false };
        if (result === 'no-room') return noRoomYet(this.deps.now());
        if (result !== 'yours') return { taken: 'wait', until: this.deps.now() + JOB_STAGGER_MS, why: 'The collection claim is not available yet.' };
        ownsClaim = true;
      }
      await store.put(factory.id, collection, record, fields, `Input ${input.name}`, undefined, { seen: false });
      if (ownsClaim) await claims?.reportArrival(factory.id, claimKey, name, 'ok', '', true);
      return { taken: 'collected', record };
    } catch (error) {
      const why = messageOf(error);
      if (ownsClaim) await claims?.reportArrival(factory.id, claimKey, name, 'failed', why, true);
      return { taken: 'refused', why };
    } finally {
      this.starting.delete(id);
    }
  }

  /** The pinned run started and the arrival marked so; a run that cannot start marks it failed with the reason. */
  /**
   * An arrival recorded here as pinned whose run was never linked: the run it did start is linked (found by the
   * arrival's id), else it is started now. One at a time per arrival.
   */
  private async finish(id: string, held: ArrivalRecord, arrival: Arrival, route: { workflow: string; project: string; options?: Answers }, workflowName: string): Promise<TakeAnswer> {
    this.starting.add(id);
    try {
      const started = (await this.deps.runsOf?.(held.id)) ?? [];
      if (started.length === 0) return this.forget(id, { taken: 'started', arrival: held.id, run: await this.startPinned(held, arrival, route, workflowName) });
      const routes: ArrivalRoute[] = [{ workflow: route.workflow, workflowName, project: route.project }];
      await this.deps.arrivals.change(held.id, (now) => ({ write: { ...(now ?? held), decision: 'pinned', by: 'input', routes, runs: [...started], updatedAt: this.deps.now() }, answer: undefined }));
      return this.forget(id, { taken: 'started', arrival: held.id, run: started[0]! });
    } catch (error) {
      return this.forget(id, { taken: 'refused', why: messageOf(error) });
    } finally {
      this.starting.delete(id);
    }
  }

  private async startPinned(base: ArrivalRecord, arrival: Arrival, route: { workflow: string; project: string; options?: Answers }, workflowName: string): Promise<string | null> {
    const routes: ArrivalRoute[] = [{ workflow: route.workflow, workflowName, project: route.project }];
    try {
      const run = await this.deps.runner.startFromInput(arrival, route, base.id, { name: base.source.name, at: base.at });
      await this.deps.arrivals.change(base.id, (held) => ({ write: { ...(held ?? base), decision: 'pinned', by: 'input', routes, runs: [run.id], updatedAt: this.deps.now() }, answer: undefined }));
      return run.id;
    } catch (error) {
      await this.deps.arrivals.change(base.id, (held) => ({ write: { ...(held ?? base), decision: 'failed', by: 'input', routes, reason: messageOf(error).slice(0, 1000), updatedAt: this.deps.now() }, answer: undefined }));
      return null;
    }
  }

  /**
   * An arrival no computer of the account could take (a schedule whose computers are gone): kept in the factory's history
   * as one that could not start, with why. Its caller tells the user.
   */
  async couldNotStart(given: Arrival, why: string): Promise<void> {
    const arrival = boundedArrival(given);
    const found = await this.deps.factory(arrival.factory);
    const input = found?.inputs.find((i) => i.id === arrival.input);
    if (!found || !input) return;
    const now = this.deps.now();
    const record = arrivalId(found.factory.id, arrival.key);
    await this.deps.arrivals.change(record, (held) => ({
      write: held ? null : {
        id: record, factory: found.factory.id, key: arrival.key,
        source: { kind: arrival.from.kind, name: input.name, input: input.id, label: arrival.from.label },
        text: arrival.text, data: arrival.data, repository: arrival.from.repository, at: now, updatedAt: now, machine: this.deps.machine().id,
        decision: 'failed', by: 'input', reason: why.slice(0, 1000), routes: [], runs: [],
      },
      answer: undefined,
    }));
  }

  /**
   * What this computer saw arrive and announced, newest last; those older than a frame is kept are let go, counted for
   * one that waits for room from when its source last had it. One another computer took meanwhile waits no longer: its
   * source may have let it go, so it is not offered here again.
   */
  async watched(): Promise<WatchedArrival[]> {
    await this.read();
    for (const [id, w] of [...this.watching]) if (owed(w) && await this.deps.arrivals.get(arrivalId(w.factory, w.key))) this.keep(id, announced(w));
    const since = this.deps.now() - WATCHED_FOR_MS;
    for (const [id, w] of this.watching) if ((w.offered ?? w.at) < since) this.keep(id, null);
    await this.save();
    return [...this.watching.values()];
  }

  /** What waited for room when this computer stopped, read once before anything else is. */
  private read(): Promise<void> {
    this.loading ??= this.load().catch((error: unknown) => {
      this.loading = null;
      throw error;
    });
    return this.loading;
  }

  private async load(): Promise<void> {
    const now = this.deps.now();
    for (const [id, w] of waitingOf(await this.deps.kept?.getSetting(KEPT_KEY) ?? null)) {
      // Its time ended with this computer off, so nobody was told: a little more of it, for a window to be there.
      this.watching.set(id, w.late ? w : { ...w, until: Math.max(w.until, now + LATE_RETRY_MS) });
    }
  }

  /** One arrival watched as it is now (null: let go). */
  private keep(id: string, next: WatchedArrival | null): void {
    if (this.watching.get(id)?.noRoom || next?.noRoom) this.unsaved = true;
    if (next) this.watching.set(id, next);
    else this.watching.delete(id);
    if (!next || !owed(next)) this.nextAsk.delete(id);
  }

  /** What waits for room, kept for the next start when it changed; one that could not be written is written next time. */
  private save(): Promise<void> {
    const { kept } = this.deps;
    if (!kept) return Promise.resolve();
    const write = this.saving.then(async () => {
      if (!this.unsaved) return;
      this.unsaved = false;
      try {
        await kept.putSetting(KEPT_KEY, JSON.stringify([...this.watching].filter(([, w]) => w.noRoom)));
      } catch (error) {
        this.unsaved = true;
        throw error;
      }
    });
    this.saving = write.catch(() => undefined);
    return write;
  }

  /** Announced once, on first sight, so the service tells when no computer took it in time; tried again until it answered that it has it. */
  private async watch(id: string, factory: IntakeFactory, on: readonly string[], arrival: Arrival): Promise<void> {
    const now = this.deps.now();
    const known = this.watching.get(id);
    if (known && !owed(known)) return;
    if (known && now - (known.offered ?? known.at) >= OFFERED_EVERY_MS) this.keep(id, { ...known, offered: now });
    if (known && ((known.noRoom && now < this.fullUntil) || this.rests(id))) return;
    const watched = this.watching.get(id) ?? { factory: factory.id, factoryName: factory.name, key: arrival.key, label: arrival.from.label, at: now, on, until: now + claimWindowMs(on.length) };
    // Watched before the service is asked, so another look meanwhile does not ask too.
    if (!known) this.keep(id, { ...watched, unanswered: true });
    // Past its time it is announced as if it had just arrived: the time before had no computer able to take it.
    const until = now < watched.until ? watched.until : now + claimWindowMs(on.length);
    if (now < this.fullUntil) return this.keep(id, refused(watched));
    const answer = await this.announce(factory, arrival, until);
    if (answer === 'unreachable') return;
    if (answer === 'no-room') {
      // Only the service's own refusal holds the others back: what arrives meanwhile must not put its next asking off.
      this.fullUntil = now + JOB_STAGGER_MS;
      return this.keep(id, refused(watched));
    }
    this.keep(id, { ...announced(watched), until });
    this.letGoOldest();
  }

  private async announce(factory: IntakeFactory, arrival: Arrival, until: number): Promise<Announced | 'unreachable'> {
    const claims = this.deps.claims();
    if (!claims) return 'unreachable';
    return await claims.announceArrival?.(factory.id, arrival.key, `${factory.name}: ${arrival.from.label}`, until) ?? true;
  }

  /** Those the service has are bounded, the oldest let go first; one whose announcement is owed never makes way for another. */
  private letGoOldest(): void {
    const has = [...this.watching].filter(([, w]) => !owed(w));
    for (const [id] of has.slice(0, Math.max(0, has.length - ANNOUNCED_MAX))) this.keep(id, null);
  }

  private forget(id: string, answer: TakeAnswer): TakeAnswer {
    this.seen.delete(id);
    return answer;
  }
}

/** Whether the service still has to be told of it: it had no room for it, or has not answered. */
const owed = (w: WatchedArrival): boolean => w.noRoom === true || w.unanswered === true;

/** One the service had no room for. */
const refused = ({ unanswered: _unanswered, ...watched }: WatchedArrival): WatchedArrival => ({ ...watched, noRoom: true });

/** One the service has, or that needs it no more. */
const announced = ({ noRoom: _was, unanswered: _unanswered, late: _late, offered: _offered, ...watched }: WatchedArrival): WatchedArrival => watched;

const noRoomYet = (now: number): TakeAnswer => ({ taken: 'wait', until: now + JOB_STAGGER_MS, room: true, why: 'Kestrel Connect has no room for another run on your account now.' });

/** What was kept of the arrivals waiting for room; nothing where it cannot be read, which only begins their time again. */
function waitingOf(stored: string | null): [string, WatchedArrival][] {
  try {
    const kept: unknown = JSON.parse(stored ?? '[]');
    return Array.isArray(kept) ? kept.filter((entry): entry is [string, WatchedArrival] => Array.isArray(entry) && typeof entry[0] === 'string' && isWaiting(entry[1])) : [];
  } catch {
    return [];
  }
}
function isWaiting(value: unknown): value is WatchedArrival {
  const w = value as Partial<WatchedArrival> | null;
  return typeof w === 'object' && w !== null && w.noRoom === true && [w.factory, w.factoryName, w.key, w.label].every((s) => typeof s === 'string')
    && typeof w.at === 'number' && typeof w.until === 'number' && Array.isArray(w.on);
}

const messageOf = (error: unknown): string => (error instanceof Refused || error instanceof Error ? error.message : String(error));
